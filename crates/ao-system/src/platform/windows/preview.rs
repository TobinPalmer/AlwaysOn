//! `/files/preview` posters from the Windows Shell thumbnail cache (`IShellItemImageFactory` with
//! `SIIGBF_THUMBNAILONLY`): HEIC (HEIF extension), RAW (Raw Image Extension), video frames (built-in)
//! and PDFs (needs a PDF thumbnail handler such as Acrobat/PowerToys; otherwise 415). Page count and
//! duration come from the Shell property system (`System.Document.PageCount`, `System.Media.Duration`).

use std::path::Path;

use ao_core::ApiError;
use windows::core::{Interface, HSTRING};
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    HBITMAP,
};
use windows::Win32::Storage::EnhancedStorage::{PKEY_Document_PageCount, PKEY_Media_Duration};
use windows::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};
use windows::Win32::UI::Shell::{IShellItem2, IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_THUMBNAILONLY};

use crate::files::{Poster, PosterKind};

/// Balances a successful `CoInitializeEx` (STA, the same mode the `trash` crate uses on these
/// blocking-pool threads, so later trash calls on this thread don't hit RPC_E_CHANGED_MODE).
struct ComScope(bool);
impl Drop for ComScope {
    fn drop(&mut self) {
        if self.0 {
            unsafe { CoUninitialize() };
        }
    }
}

/// HBITMAP (32-bit, possibly premultiplied alpha) → RGB composited over white.
unsafe fn bitmap_rgb(hbmp: HBITMAP) -> Option<image::DynamicImage> {
    unsafe {
        let mut bm = BITMAP::default();
        if GetObjectW(hbmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) == 0 || bm.bmWidth <= 0 || bm.bmHeight <= 0 {
            return None;
        }
        let (w, h) = (bm.bmWidth, bm.bmHeight);
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let dc = CreateCompatibleDC(None);
        let lines = GetDIBits(dc, hbmp, 0, h as u32, Some(buf.as_mut_ptr() as *mut _), &mut bmi, DIB_RGB_COLORS);
        let _ = DeleteDC(dc);
        if lines == 0 {
            return None;
        }
        let opaque = buf.chunks_exact(4).all(|p| p[3] == 0);
        let mut rgb = Vec::with_capacity((w * h * 3) as usize);
        for p in buf.chunks_exact(4) {
            let a = if opaque { 255 } else { p[3] as u32 };
            // premultiplied over white: c + (255 - a)
            for c in [p[2], p[1], p[0]] {
                rgb.push((c as u32 + (255 - a)).min(255) as u8);
            }
        }
        image::RgbImage::from_raw(w as u32, h as u32, rgb).map(image::DynamicImage::ImageRgb8)
    }
}

fn shell_poster(path: &Path, size: u32) -> Option<Poster> {
    unsafe {
        let _com = ComScope(CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_ok());
        let name = HSTRING::from(path);
        let item: IShellItem2 = SHCreateItemFromParsingName(&name, None).ok()?;
        let factory: IShellItemImageFactory = item.cast().ok()?;
        let s = size.clamp(64, 1600) as i32;
        let hbmp = factory.GetImage(SIZE { cx: s, cy: s }, SIIGBF_THUMBNAILONLY | SIIGBF_BIGGERSIZEOK).ok()?;
        let img = bitmap_rgb(hbmp);
        let _ = DeleteObject(hbmp.into());
        let page_count = item.GetUInt32(&PKEY_Document_PageCount).ok().filter(|n| *n > 0);
        // 100 ns units
        let duration_s = item.GetUInt64(&PKEY_Media_Duration).ok().filter(|d| *d > 0).map(|d| d as f64 / 1e7);
        Some(Poster { img: img?, page_count, duration_s })
    }
}

pub async fn file_poster(path: &Path, _kind: PosterKind, size: u32) -> Result<Option<Poster>, ApiError> {
    let p = path.to_path_buf();
    crate::util::blocking(move || Ok(shell_poster(&p, size))).await
}
