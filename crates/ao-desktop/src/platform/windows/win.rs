//! Top-level window list + window actions.

use super::WinRes;
use crate::platform::{WindowAction, WindowInfo, WindowRect};
use ao_core::{ApiError, ApiResult};
use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, VK_MENU,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, FlashWindowEx, GetForegroundWindow, GetWindow, GetWindowLongPtrW, GetWindowPlacement, GetWindowTextLengthW, GetWindowTextW,
    GetWindowThreadProcessId, IsIconic, IsWindow, IsWindowVisible, IsZoomed, PostMessageW, SetForegroundWindow,
    SetWindowPlacement, ShowWindow, BringWindowToTop, GWL_EXSTYLE, GW_OWNER, SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE,
    SW_SHOWMAXIMIZED, SW_SHOWNORMAL, WINDOWPLACEMENT, FLASHWINFO, FLASHW_ALL, WM_CLOSE, WS_EX_TOOLWINDOW,
};

unsafe extern "system" fn enum_proc(hwnd: HWND, data: LPARAM) -> BOOL {
    let v = &mut *(data.0 as *mut Vec<HWND>);
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL(1);
    }
    if GetWindow(hwnd, GW_OWNER).map(|o| !o.is_invalid()).unwrap_or(false) {
        return BOOL(1);
    }
    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
    if ex & WS_EX_TOOLWINDOW.0 != 0 {
        return BOOL(1);
    }
    let mut cloaked: u32 = 0;
    if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, 4).is_ok() && cloaked != 0 {
        return BOOL(1);
    }
    if GetWindowTextLengthW(hwnd) == 0 {
        return BOOL(1);
    }
    v.push(hwnd);
    BOOL(1)
}

pub fn exe_for_pid(pid: u32) -> Option<String> {
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = vec![0u16; 1024];
        let mut len = buf.len() as u32;
        let r = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, PWSTR(buf.as_mut_ptr()), &mut len);
        let _ = CloseHandle(h);
        r.ok()?;
        Some(String::from_utf16_lossy(&buf[..len as usize]))
    }
}

fn title(hwnd: HWND) -> String {
    unsafe {
        let n = GetWindowTextLengthW(hwnd);
        if n <= 0 {
            return String::new();
        }
        let mut buf = vec![0u16; n as usize + 1];
        let got = GetWindowTextW(hwnd, &mut buf);
        String::from_utf16_lossy(&buf[..got.max(0) as usize])
    }
}

pub fn list_windows() -> ApiResult<Vec<WindowInfo>> {
    let mut hs: Vec<HWND> = Vec::new();
    unsafe { EnumWindows(Some(enum_proc), LPARAM(&mut hs as *mut _ as isize)).ae()? };
    let fg = unsafe { GetForegroundWindow() };
    let mut out = Vec::new();
    for h in hs {
        let t = title(h);
        if t.is_empty() || t == "Program Manager" {
            continue;
        }
        let mut pid = 0u32;
        unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
        let exe = exe_for_pid(pid).unwrap_or_default();
        let app = std::path::Path::new(&exe).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        out.push(WindowInfo {
            id: h.0 as isize as i64,
            title: t,
            app,
            exe,
            pid,
            focused: h == fg,
            minimized: unsafe { IsIconic(h).as_bool() },
            maximized: unsafe { IsZoomed(h).as_bool() },
            icon_url: format!("/api/v1/windows/icon?pid={pid}"),
        });
    }
    Ok(out)
}

fn alt_tap() {
    // Windows only lets the foreground process steal focus; a synthetic Alt tap lifts the lock.
    let key = |flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: VK_MENU, dwFlags: flags, ..Default::default() } },
    };
    let inputs = [key(Default::default()), key(KEYEVENTF_KEYUP)];
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
}

pub fn window_action(id: i64, a: WindowAction) -> ApiResult<()> {
    let h = HWND(id as isize as *mut core::ffi::c_void);
    unsafe {
        if !IsWindow(Some(h)).as_bool() {
            return Err(ApiError::NotFound(format!("window {id}")));
        }
        match a {
            WindowAction::Focus => {
                if IsIconic(h).as_bool() {
                    let _ = ShowWindow(h, SW_RESTORE);
                }
                alt_tap();
                let _ = BringWindowToTop(h);
                if !SetForegroundWindow(h).as_bool() {
                    return Err(ApiError::Conflict("Windows refused to focus that window".into()));
                }
            }
            WindowAction::Close => PostMessageW(Some(h), WM_CLOSE, WPARAM(0), LPARAM(0)).ae()?,
            WindowAction::Minimize => {
                let _ = ShowWindow(h, SW_MINIMIZE);
            }
            WindowAction::Maximize => {
                let _ = ShowWindow(h, SW_MAXIMIZE);
            }
            WindowAction::Restore => {
                let _ = ShowWindow(h, SW_RESTORE);
            }
        }
    }
    Ok(())
}

fn hwnd(id: i64) -> ApiResult<HWND> {
    let h = HWND(id as isize as *mut core::ffi::c_void);
    if unsafe { !IsWindow(Some(h)).as_bool() } {
        return Err(ApiError::NotFound(format!("window {id}")));
    }
    Ok(h)
}

fn placement(h: HWND) -> ApiResult<WINDOWPLACEMENT> {
    // Physical pixels, like `monitors()`.
    super::thread_dpi_aware();
    let mut wp = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    unsafe { GetWindowPlacement(h, &mut wp).ae()? };
    Ok(wp)
}

/// Restored rect (workspace coordinates, as `SetWindowPlacement` expects) + maximized flag.
pub fn window_rect(id: i64) -> ApiResult<WindowRect> {
    let wp = placement(hwnd(id)?)?;
    let r = wp.rcNormalPosition;
    Ok(WindowRect { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, maximized: wp.showCmd == SW_SHOWMAXIMIZED.0 as u32 })
}

pub fn set_window_rect(id: i64, r: &WindowRect) -> ApiResult<()> {
    if r.width < 50 || r.height < 50 {
        return Err(ApiError::bad("window rectangle too small"));
    }
    let h = hwnd(id)?;
    let mut wp = placement(h)?;
    wp.rcNormalPosition = RECT { left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height };
    wp.showCmd = if r.maximized { SW_SHOWMAXIMIZED.0 as u32 } else { SW_SHOWNORMAL.0 as u32 };
    unsafe { SetWindowPlacement(h, &wp).ae() }
}

/// Flash the caption + taskbar button of every visible top-level window (Find my PC) ~10 times.
/// Returns how many windows were asked to flash.
pub fn flash_windows() -> ApiResult<usize> {
    let mut hs: Vec<HWND> = Vec::new();
    unsafe { EnumWindows(Some(enum_proc), LPARAM(&mut hs as *mut _ as isize)).ae()? };
    for &h in &hs {
        let fi = FLASHWINFO { cbSize: std::mem::size_of::<FLASHWINFO>() as u32, hwnd: h, dwFlags: FLASHW_ALL, uCount: 10, dwTimeout: 0 };
        // Return value is the previous flash state, not success.
        let _ = unsafe { FlashWindowEx(&fi) };
    }
    Ok(hs.len())
}
