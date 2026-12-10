//! App icons on Windows: `SHDefExtractIconW` (any size, scaled from the best image in the exe)
//! → `GetIconInfo` + `GetDIBits` (32-bit BGRA; AND-mask applied for icons without alpha) → PNG.
use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::null_mut;

use windows_sys::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP, HDC,
};
use windows_sys::Win32::UI::Shell::SHDefExtractIconW;
use windows_sys::Win32::UI::WindowsAndMessaging::{DestroyIcon, GetIconInfo, HICON, ICONINFO};

use super::wide;

/// The exe's main icon as a `size`×`size` PNG; `None` if it has no icon (or can't be read).
pub fn exe_icon_png(path: &str, size: u32) -> Option<Vec<u8>> {
    let p = wide(path);
    let mut large: HICON = null_mut();
    let hr = unsafe { SHDefExtractIconW(p.as_ptr(), 0, 0, &mut large, null_mut(), size & 0xFFFF) };
    if hr != 0 || large.is_null() {
        return None;
    }
    let px = unsafe { hicon_rgba(large) };
    unsafe { DestroyIcon(large) };
    let (w, h, rgba) = px?;
    let img = image::RgbaImage::from_raw(w, h, rgba)?;
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

unsafe fn dib(dc: HDC, bmp: HBITMAP, w: i32, h: i32) -> Option<Vec<u8>> {
    if bmp.is_null() {
        return None;
    }
    let mut bi: BITMAPINFO = zeroed();
    bi.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    bi.bmiHeader.biWidth = w;
    bi.bmiHeader.biHeight = -h; // top-down
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    bi.bmiHeader.biCompression = BI_RGB;
    let mut buf = vec![0u8; (w * h * 4) as usize];
    let n = GetDIBits(dc, bmp, 0, h as u32, buf.as_mut_ptr().cast(), &mut bi, DIB_RGB_COLORS);
    (n != 0).then_some(buf)
}

/// HICON → (w, h, RGBA). Monochrome icons (no colour bitmap) are skipped.
unsafe fn hicon_rgba(icon: HICON) -> Option<(u32, u32, Vec<u8>)> {
    let mut ii: ICONINFO = zeroed();
    if GetIconInfo(icon, &mut ii) == 0 {
        return None;
    }
    let (color, mask) = (ii.hbmColor, ii.hbmMask);
    let res = (|| {
        if color.is_null() {
            return None;
        }
        let mut bm: BITMAP = zeroed();
        if GetObjectW(color, size_of::<BITMAP>() as i32, (&mut bm as *mut BITMAP).cast::<c_void>()) == 0 {
            return None;
        }
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        if w <= 0 || h <= 0 || w > 512 || h > 512 {
            return None;
        }
        let dc = GetDC(null_mut());
        let px = dib(dc, color, w, h);
        let no_alpha = px.as_ref().is_some_and(|p| p.chunks_exact(4).all(|c| c[3] == 0));
        let m = if no_alpha { dib(dc, mask, w, h) } else { None };
        ReleaseDC(null_mut(), dc);
        let mut px = px?;
        if no_alpha {
            match m {
                // AND mask: black (0) = opaque, white = transparent.
                Some(m) => px.chunks_exact_mut(4).zip(m.chunks_exact(4)).for_each(|(p, k)| p[3] = if k[0] == 0 { 255 } else { 0 }),
                None => px.chunks_exact_mut(4).for_each(|p| p[3] = 255),
            }
        }
        px.chunks_exact_mut(4).for_each(|p| p.swap(0, 2)); // BGRA → RGBA
        Some((w as u32, h as u32, px))
    })();
    if !color.is_null() {
        DeleteObject(color);
    }
    if !mask.is_null() {
        DeleteObject(mask);
    }
    res
}
