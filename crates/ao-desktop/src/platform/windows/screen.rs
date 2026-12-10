//! Monitor enumeration + GDI screen capture into a DIB section (incl. cursor overlay).
//! GDI BitBlt from the DWM-composed desktop is ~5-15 ms for 2.5K and works from an elevated
//! process in the interactive session. (Secure desktop / lock screen can't be captured.)

use super::{thread_dpi_aware, WinRes};
use crate::platform::{Frame, Monitor, ScreenCapturer};
use ao_core::{ApiError, ApiResult};
use windows::core::BOOL;
use windows::Win32::Foundation::{LPARAM, RECT};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GdiFlush, GetDC,
    GetMonitorInfoW, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
    HGDIOBJ, HMONITOR, MONITORINFO, MONITORINFOEXW, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DrawIconEx, GetCursorInfo, GetIconInfo, SetCursorPos, CURSORINFO, CURSOR_SHOWING, DI_NORMAL, HICON, ICONINFO,
    MONITORINFOF_PRIMARY,
};

unsafe extern "system" fn enum_proc(h: HMONITOR, _dc: HDC, _r: *mut RECT, data: LPARAM) -> BOOL {
    let v = &mut *(data.0 as *mut Vec<HMONITOR>);
    v.push(h);
    BOOL(1)
}

pub fn monitors() -> ApiResult<Vec<Monitor>> {
    thread_dpi_aware();
    let mut hs: Vec<HMONITOR> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(enum_proc), LPARAM(&mut hs as *mut _ as isize));
    }
    let mut out = Vec::new();
    for h in hs {
        let mut mi = MONITORINFOEXW::default();
        mi.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if unsafe { GetMonitorInfoW(h, &mut mi as *mut MONITORINFOEXW as *mut MONITORINFO) }.as_bool() {
            let r = mi.monitorInfo.rcMonitor;
            let name = String::from_utf16_lossy(&mi.szDevice).trim_end_matches('\0').trim_start_matches("\\\\.\\").to_string();
            out.push(Monitor {
                index: 0,
                name,
                x: r.left,
                y: r.top,
                width: (r.right - r.left).max(0) as u32,
                height: (r.bottom - r.top).max(0) as u32,
                primary: mi.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
            });
        }
    }
    // Stable order: primary first, then left→right.
    out.sort_by_key(|m| (!m.primary, m.x, m.y));
    for (i, m) in out.iter_mut().enumerate() {
        m.index = i;
    }
    if out.is_empty() {
        return Err(ApiError::internal("no monitors"));
    }
    Ok(out)
}

pub fn set_cursor_pos(x: i32, y: i32) -> ApiResult<()> {
    thread_dpi_aware();
    unsafe { SetCursorPos(x, y).ae() }
}

struct Gdi {
    screen: HDC,
    mem: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    w: u32,
    h: u32,
}

impl Gdi {
    fn new(w: u32, h: u32) -> ApiResult<Self> {
        unsafe {
            let screen = GetDC(None);
            if screen.is_invalid() {
                return Err(ApiError::internal("GetDC failed"));
            }
            let mem = CreateCompatibleDC(Some(screen));
            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: w as i32,
                    biHeight: -(h as i32), // top-down
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let bmp = match CreateDIBSection(Some(mem), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) {
                Ok(b) => b,
                Err(e) => {
                    let _ = DeleteDC(mem);
                    ReleaseDC(None, screen);
                    return Err(ApiError::internal(format!("CreateDIBSection: {e}")));
                }
            };
            let old = SelectObject(mem, bmp.into());
            Ok(Self { screen, mem, bmp, old, bits: bits as *mut u8, w, h })
        }
    }
}

impl Drop for Gdi {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.mem, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.mem);
            ReleaseDC(None, self.screen);
        }
    }
}

pub struct GdiCapturer {
    index: usize,
    mon: Monitor,
    gdi: Option<Gdi>,
    frames: u32,
}

// GDI handles are process-wide; the capturer is only ever used by one thread at a time.
unsafe impl Send for GdiCapturer {}

pub fn screen_capturer(monitor: usize) -> ApiResult<Box<dyn ScreenCapturer>> {
    let mons = monitors()?;
    let mon = mons.get(monitor).cloned().ok_or_else(|| ApiError::NotFound(format!("monitor {monitor}")))?;
    Ok(Box::new(GdiCapturer { index: monitor, mon, gdi: None, frames: 0 }))
}

impl ScreenCapturer for GdiCapturer {
    fn monitor(&self) -> &Monitor {
        &self.mon
    }

    fn capture(&mut self) -> ApiResult<Frame> {
        thread_dpi_aware();
        // Pick up resolution / layout changes every ~100 frames.
        self.frames = self.frames.wrapping_add(1);
        if self.frames % 100 == 0 {
            if let Ok(m) = monitors() {
                if let Some(n) = m.get(self.index).or_else(|| m.first()) {
                    if n.width != self.mon.width || n.height != self.mon.height || n.x != self.mon.x || n.y != self.mon.y {
                        self.mon = n.clone();
                        self.gdi = None;
                    }
                }
            }
        }
        let (w, h) = (self.mon.width, self.mon.height);
        if self.gdi.as_ref().map(|g| g.w != w || g.h != h).unwrap_or(true) {
            self.gdi = Some(Gdi::new(w, h)?);
        }
        let g = self.gdi.as_ref().unwrap();
        unsafe {
            BitBlt(g.mem, 0, 0, w as i32, h as i32, Some(g.screen), self.mon.x, self.mon.y, SRCCOPY)
                .map_err(|e| ApiError::internal(format!("BitBlt failed (locked / secure desktop?): {e}")))?;
            draw_cursor(g.mem, self.mon.x, self.mon.y);
            let _ = GdiFlush();
            let len = w as usize * h as usize * 4;
            let mut bgra = std::slice::from_raw_parts(g.bits, len).to_vec();
            // GDI leaves alpha = 0; make it opaque for encoders that care.
            for px in bgra.chunks_exact_mut(4) {
                px[3] = 255;
            }
            Ok(Frame { width: w, height: h, stride: w as usize * 4, bgra })
        }
    }
}

unsafe fn draw_cursor(dc: HDC, ox: i32, oy: i32) {
    let mut ci = CURSORINFO { cbSize: std::mem::size_of::<CURSORINFO>() as u32, ..Default::default() };
    if GetCursorInfo(&mut ci).is_err() || ci.flags != CURSOR_SHOWING || ci.hCursor.is_invalid() {
        return;
    }
    let icon = HICON(ci.hCursor.0);
    let mut ii = ICONINFO::default();
    let (mut hx, mut hy) = (0i32, 0i32);
    if GetIconInfo(icon, &mut ii).is_ok() {
        hx = ii.xHotspot as i32;
        hy = ii.yHotspot as i32;
        if !ii.hbmMask.is_invalid() {
            let _ = DeleteObject(ii.hbmMask.into());
        }
        if !ii.hbmColor.is_invalid() {
            let _ = DeleteObject(ii.hbmColor.into());
        }
    }
    let _ = DrawIconEx(dc, ci.ptScreenPos.x - ox - hx, ci.ptScreenPos.y - oy - hy, icon, 0, 0, 0, None, DI_NORMAL);
}
