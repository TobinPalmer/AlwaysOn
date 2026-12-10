//! Shell icons: any parsing name (`C:\...\app.exe`, `shell:AppsFolder\<AUMID>`) → PNG.

use super::{com, wide, WinRes};
use ao_core::{ApiError, ApiResult};
use windows::core::PCWSTR;
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, DeleteDC, DeleteObject, GetDIBits, GetObjectW, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS,
};
use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY};

pub fn icon_png(parsing_name: &str, size: i32) -> ApiResult<Vec<u8>> {
    com();
    let w = wide(parsing_name);
    let size = size.clamp(16, 256);
    unsafe {
        let f: IShellItemImageFactory = SHCreateItemFromParsingName(PCWSTR(w.as_ptr()), None).ae()?;
        let hbmp = f.GetImage(SIZE { cx: size, cy: size }, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK).ae()?;
        let mut bm = BITMAP::default();
        let ok = GetObjectW(hbmp.into(), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _));
        if ok == 0 || bm.bmWidth <= 0 || bm.bmHeight <= 0 {
            let _ = DeleteObject(hbmp.into());
            return Err(ApiError::internal("icon bitmap"));
        }
        let (bw, bh) = (bm.bmWidth, bm.bmHeight);
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: bw,
                biHeight: -bh,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = vec![0u8; (bw * bh * 4) as usize];
        let dc = CreateCompatibleDC(None);
        let lines = GetDIBits(dc, hbmp, 0, bh as u32, Some(buf.as_mut_ptr() as *mut _), &mut bmi, DIB_RGB_COLORS);
        let _ = DeleteDC(dc);
        let _ = DeleteObject(hbmp.into());
        if lines == 0 {
            return Err(ApiError::internal("GetDIBits"));
        }
        // BGRA (premultiplied) → straight RGBA.
        let premul = !buf.chunks_exact(4).any(|p| p[0] > p[3] || p[1] > p[3] || p[2] > p[3]);
        let all_zero_alpha = buf.chunks_exact(4).all(|p| p[3] == 0);
        for p in buf.chunks_exact_mut(4) {
            let (b, g, r, mut a) = (p[0] as u32, p[1] as u32, p[2] as u32, p[3] as u32);
            if all_zero_alpha {
                a = 255;
            }
            let un = |c: u32| if premul && a > 0 && a < 255 { (c * 255 / a).min(255) } else { c };
            p[0] = un(r) as u8;
            p[1] = un(g) as u8;
            p[2] = un(b) as u8;
            p[3] = a as u8;
        }
        crate::util::encode_png_rgba(&buf, bw as u32, bh as u32)
    }
}
