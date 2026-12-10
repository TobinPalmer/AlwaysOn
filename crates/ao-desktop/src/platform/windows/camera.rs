//! Webcam capture through Media Foundation's Source Reader.
//!
//! Using the real OS capture stack means the camera LED and the Windows privacy indicator are
//! on for exactly as long as an [`MfCamera`] exists. Prefers native MJPEG (frames are passed
//! through untouched – nearly free); otherwise asks MF's video processor for RGB32 and encodes.

use super::{com, take_pwstr, WinRes};
use crate::platform::{CameraDevice, CameraFormat, CameraSource};
use ao_core::{ApiError, ApiResult};
use std::sync::OnceLock;
use windows::core::{Interface, GUID, PWSTR};
use windows::Win32::Media::MediaFoundation::*;

const MF_VERSION: u32 = 0x0002_0070;
const STREAM: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;

fn mf_startup() -> ApiResult<()> {
    static OK: OnceLock<bool> = OnceLock::new();
    let ok = *OK.get_or_init(|| {
        com();
        unsafe { MFStartup(MF_VERSION, MFSTARTUP_FULL).is_ok() }
    });
    if ok {
        Ok(())
    } else {
        Err(ApiError::unsupported("Media Foundation unavailable"))
    }
}

struct Dev {
    act: IMFActivate,
    name: String,
    id: String,
}

unsafe fn get_string(a: &IMFActivate, key: &GUID) -> String {
    let mut p = PWSTR::null();
    let mut len = 0u32;
    if a.GetAllocatedString(key, &mut p, &mut len).is_ok() {
        take_pwstr(p)
    } else {
        String::new()
    }
}

fn enumerate() -> ApiResult<Vec<Dev>> {
    mf_startup()?;
    com();
    unsafe {
        let mut attrs: Option<IMFAttributes> = None;
        MFCreateAttributes(&mut attrs, 1).ae()?;
        let attrs = attrs.ok_or_else(|| ApiError::internal("MFCreateAttributes"))?;
        attrs.SetGUID(&MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE, &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_GUID).ae()?;
        let mut pp: *mut Option<IMFActivate> = std::ptr::null_mut();
        let mut n = 0u32;
        MFEnumDeviceSources(&attrs, &mut pp, &mut n).ae()?;
        let mut out = Vec::new();
        if !pp.is_null() {
            let slice = std::slice::from_raw_parts_mut(pp, n as usize);
            for slot in slice.iter_mut() {
                if let Some(act) = slot.take() {
                    let name = get_string(&act, &MF_DEVSOURCE_ATTRIBUTE_FRIENDLY_NAME);
                    let id = get_string(&act, &MF_DEVSOURCE_ATTRIBUTE_SOURCE_TYPE_VIDCAP_SYMBOLIC_LINK);
                    out.push(Dev { act, name, id });
                }
            }
            windows::Win32::System::Com::CoTaskMemFree(Some(pp as *const _));
        }
        Ok(out)
    }
}

pub fn camera_devices() -> ApiResult<Vec<CameraDevice>> {
    Ok(enumerate()?.into_iter().enumerate().map(|(index, d)| CameraDevice { index, id: d.id, name: d.name }).collect())
}

#[derive(Clone)]
struct NativeType {
    mt: IMFMediaType,
    sub: GUID,
    w: u32,
    h: u32,
    fps: f32,
}

unsafe fn native_types(reader: &IMFSourceReader) -> Vec<NativeType> {
    let mut v = Vec::new();
    for i in 0..512 {
        let Ok(mt) = reader.GetNativeMediaType(STREAM, i) else { break };
        let sub = mt.GetGUID(&MF_MT_SUBTYPE).unwrap_or_default();
        let size = mt.GetUINT64(&MF_MT_FRAME_SIZE).unwrap_or(0);
        let rate = mt.GetUINT64(&MF_MT_FRAME_RATE).unwrap_or(0);
        let (num, den) = ((rate >> 32) as u32, (rate & 0xffff_ffff) as u32);
        let fps = if den > 0 { num as f32 / den as f32 } else { 0.0 };
        v.push(NativeType { mt, sub, w: (size >> 32) as u32, h: (size & 0xffff_ffff) as u32, fps });
    }
    v
}

fn pick(types: &[NativeType], w: u32, h: u32, fps: u32, only: Option<GUID>) -> Option<NativeType> {
    let (tw, th, tf) = (w.max(160) as f32, h.max(120) as f32, fps.clamp(1, 60) as f32);
    types
        .iter()
        .filter(|t| only.map(|g| t.sub == g).unwrap_or(true) && t.w > 0 && t.h > 0)
        .min_by(|a, b| {
            let s = |t: &NativeType| {
                let mut s = ((t.w as f32 - tw).abs() / tw) + ((t.h as f32 - th).abs() / th);
                if t.fps + 0.5 < tf.min(30.0) {
                    s += 1.0 + (tf - t.fps) / tf;
                }
                // Mildly prefer not to exceed the requested size (bandwidth).
                if t.w as f32 > tw * 1.1 {
                    s += 0.25;
                }
                s
            };
            s(a).partial_cmp(&s(b)).unwrap_or(std::cmp::Ordering::Equal)
        })
        .cloned()
}

enum Mode {
    Mjpeg,
    Rgb32 { w: u32, h: u32 },
}

pub struct MfCamera {
    source: IMFMediaSource,
    reader: Option<IMFSourceReader>,
    mode: Mode,
    fmt: CameraFormat,
}

// MF objects are free-threaded (MTA); the camera is used by one thread at a time.
unsafe impl Send for MfCamera {}

impl Drop for MfCamera {
    fn drop(&mut self) {
        // Release the reader first, then shut the source down → device closed, LED off.
        self.reader.take();
        unsafe {
            let _ = self.source.Shutdown();
        }
    }
}

pub fn camera_open(device: Option<&str>, w: u32, h: u32, fps: u32) -> ApiResult<Box<dyn CameraSource>> {
    let devs = enumerate()?;
    if devs.is_empty() {
        return Err(ApiError::NotFound("no camera found".into()));
    }
    let idx = match device.filter(|d| !d.is_empty()) {
        Some(d) => {
            if let Ok(i) = d.parse::<usize>() {
                if i < devs.len() {
                    i
                } else {
                    return Err(ApiError::NotFound(format!("camera {d}")));
                }
            } else {
                let dl = d.to_lowercase();
                devs.iter()
                    .position(|x| x.id == d || x.name.to_lowercase().contains(&dl))
                    .ok_or_else(|| ApiError::NotFound(format!("camera {d}")))?
            }
        }
        // Skip IR (Windows Hello) sensors by default.
        None => devs.iter().position(|x| !x.name.to_lowercase().contains(" ir")).unwrap_or(0),
    };
    let dev = &devs[idx];
    unsafe {
        let source: IMFMediaSource = dev.act.ActivateObject().map_err(|e| {
            ApiError::Conflict(format!("camera unavailable (in use or blocked by privacy settings): {}", e.message()))
        })?;
        let open = || -> ApiResult<MfCamera> {
            let mut attrs: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attrs, 2).ae()?;
            let attrs = attrs.ok_or_else(|| ApiError::internal("MFCreateAttributes"))?;
            attrs.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1).ae()?;
            attrs.SetUINT32(&MF_LOW_LATENCY, 1).ae()?;
            let reader = MFCreateSourceReaderFromMediaSource(&source, &attrs).ae()?;
            let _ = reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false);
            reader.SetStreamSelection(STREAM, true).ae()?;
            let types = native_types(&reader);
            let (mode, chosen) = if let Some(t) = pick(&types, w, h, fps, Some(MFVideoFormat_MJPG)) {
                reader.SetCurrentMediaType(STREAM, None, &t.mt).ae()?;
                (Mode::Mjpeg, t)
            } else {
                let t = pick(&types, w, h, fps, None).ok_or_else(|| ApiError::internal("camera reports no formats"))?;
                reader.SetCurrentMediaType(STREAM, None, &t.mt).ae()?;
                let out = MFCreateMediaType().ae()?;
                out.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).ae()?;
                out.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32).ae()?;
                out.SetUINT64(&MF_MT_FRAME_SIZE, ((t.w as u64) << 32) | t.h as u64).ae()?;
                if let Ok(r) = t.mt.GetUINT64(&MF_MT_FRAME_RATE) {
                    let _ = out.SetUINT64(&MF_MT_FRAME_RATE, r);
                }
                let _ = out.SetUINT32(&MF_MT_DEFAULT_STRIDE, t.w * 4);
                reader.SetCurrentMediaType(STREAM, None, &out).ae()?;
                (Mode::Rgb32 { w: t.w, h: t.h }, t)
            };
            let fmt = CameraFormat {
                width: chosen.w,
                height: chosen.h,
                fps: chosen.fps,
                mode: if matches!(mode, Mode::Mjpeg) { "mjpeg" } else { "raw" },
                device: dev.name.clone(),
            };
            Ok(MfCamera { source: source.clone(), reader: Some(reader), mode, fmt })
        };
        match open() {
            Ok(c) => Ok(Box::new(c)),
            Err(e) => {
                let _ = source.Shutdown();
                Err(e)
            }
        }
    }
}

impl CameraSource for MfCamera {
    fn format(&self) -> CameraFormat {
        self.fmt.clone()
    }

    fn read(&mut self) -> ApiResult<Vec<u8>> {
        let reader = self.reader.as_ref().ok_or_else(|| ApiError::internal("camera closed"))?;
        for _ in 0..200 {
            let mut flags = 0u32;
            let mut sample: Option<IMFSample> = None;
            unsafe {
                reader.ReadSample(STREAM, 0, None, Some(&mut flags), None, Some(&mut sample)).ae()?;
            }
            if flags & (MF_SOURCE_READERF_ERROR.0 as u32 | MF_SOURCE_READERF_ENDOFSTREAM.0 as u32) != 0 {
                return Err(ApiError::internal("camera stream ended"));
            }
            let Some(sample) = sample else { continue };
            unsafe {
                let buf = sample.ConvertToContiguousBuffer().ae()?;
                match self.mode {
                    Mode::Mjpeg => {
                        let mut p: *mut u8 = std::ptr::null_mut();
                        let mut len = 0u32;
                        buf.Lock(&mut p, None, Some(&mut len)).ae()?;
                        let v = std::slice::from_raw_parts(p, len as usize).to_vec();
                        let _ = buf.Unlock();
                        return Ok(v);
                    }
                    Mode::Rgb32 { w, h } => {
                        let row = w as usize * 4;
                        let mut packed = vec![0u8; row * h as usize];
                        if let Ok(b2) = buf.cast::<IMF2DBuffer>() {
                            let mut p: *mut u8 = std::ptr::null_mut();
                            let mut pitch = 0i32;
                            b2.Lock2D(&mut p, &mut pitch).ae()?;
                            for y in 0..h as usize {
                                let src = p.offset(y as isize * pitch as isize);
                                std::ptr::copy_nonoverlapping(src, packed.as_mut_ptr().add(y * row), row);
                            }
                            let _ = b2.Unlock2D();
                        } else {
                            let mut p: *mut u8 = std::ptr::null_mut();
                            let mut len = 0u32;
                            buf.Lock(&mut p, None, Some(&mut len)).ae()?;
                            let n = (len as usize).min(packed.len());
                            std::ptr::copy_nonoverlapping(p, packed.as_mut_ptr(), n);
                            let _ = buf.Unlock();
                        }
                        return crate::util::encode_jpeg(&packed, w, h, 75);
                    }
                }
            }
        }
        Err(ApiError::internal("camera produced no frames"))
    }
}
