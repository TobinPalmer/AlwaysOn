//! `/files/preview` posters via common CLI tools: `pdftoppm`/`pdfinfo` (poppler-utils), `ffmpeg`/
//! `ffprobe`, `heif-convert` (libheif). Missing tools → `Ok(None)` (the route answers 415).

use std::path::Path;
use std::time::Duration;

use ao_core::cmd;
use ao_core::ApiError;

use crate::files::{parse_pdfinfo_pages, parse_seconds, Poster, PosterKind, TempDir};

const T: Duration = Duration::from_secs(20);

fn load(p: &Path) -> Option<image::DynamicImage> {
    image::open(p).ok()
}

pub async fn file_poster(path: &Path, kind: PosterKind, size: u32) -> Result<Option<Poster>, ApiError> {
    let Some(src) = path.to_str() else { return Ok(None) };
    let tmp = TempDir::new()?;
    let out = tmp.0.join("p.jpg");
    let out_s = out.to_string_lossy().to_string();
    let px = size.to_string();
    Ok(match kind {
        PosterKind::Pdf if cmd::which("pdftoppm") => {
            let prefix = tmp.0.join("p").to_string_lossy().to_string();
            cmd::run("pdftoppm", &["-f", "1", "-l", "1", "-singlefile", "-jpeg", "-scale-to", &px, src, &prefix], T).await;
            let page_count = if cmd::which("pdfinfo") { parse_pdfinfo_pages(&cmd::run("pdfinfo", &[src], T).await.stdout) } else { None };
            load(&out).map(|img| Poster { img, page_count, duration_s: None })
        }
        PosterKind::Video if cmd::which("ffmpeg") => {
            let scale = format!("scale='min({size},iw)':-2");
            // 1 s in skips black first frames; very short clips fall back to the first frame.
            for ss in ["1", "0"] {
                let _ = std::fs::remove_file(&out);
                cmd::run("ffmpeg", &["-nostdin", "-hide_banner", "-loglevel", "error", "-ss", ss, "-i", src, "-frames:v", "1", "-vf", &scale, "-y", &out_s], T).await;
                if out.exists() {
                    break;
                }
            }
            let duration_s = if cmd::which("ffprobe") {
                parse_seconds(&cmd::run("ffprobe", &["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src], T).await.stdout)
            } else {
                None
            };
            load(&out).map(|img| Poster { img, page_count: None, duration_s })
        }
        PosterKind::Photo if cmd::which("heif-convert") => {
            cmd::run("heif-convert", &["-q", "85", src, &out_s], T).await;
            load(&out).map(|img| Poster { img, page_count: None, duration_s: None })
        }
        _ => None,
    })
}
