//! `/files/preview` posters via Quick Look (`qlmanage -t`, renders HEIC/RAW, PDFs and videos with the
//! system generators) plus Spotlight metadata (`mdls`) for page count / duration.
//! UNVERIFIED on real hardware (see docs/PORTING-MACOS.md).

use std::path::Path;
use std::time::Duration;

use ao_core::cmd;
use ao_core::ApiError;

use crate::files::{parse_seconds, Poster, PosterKind, TempDir};

const T: Duration = Duration::from_secs(20);

async fn mdls(attr: &str, src: &str) -> Option<f64> {
    parse_seconds(&cmd::run("mdls", &["-raw", "-name", attr, src], Duration::from_secs(5)).await.stdout)
}

pub async fn file_poster(path: &Path, kind: PosterKind, size: u32) -> Result<Option<Poster>, ApiError> {
    let Some(src) = path.to_str() else { return Ok(None) };
    let tmp = TempDir::new()?;
    let dir = tmp.0.to_string_lossy().to_string();
    cmd::run("qlmanage", &["-t", "-s", &size.to_string(), "-o", &dir, src], T).await;
    // Quick Look writes `<file name>.png` into the output folder.
    let name = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let Ok(img) = image::open(tmp.0.join(format!("{name}.png"))) else { return Ok(None) };
    let page_count = if kind == PosterKind::Pdf { mdls("kMDItemNumberOfPages", src).await.map(|n| n as u32) } else { None };
    let duration_s = if kind == PosterKind::Video { mdls("kMDItemDurationSeconds", src).await } else { None };
    Ok(Some(Poster { img, page_count, duration_s }))
}
