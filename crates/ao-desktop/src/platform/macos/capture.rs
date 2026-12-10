//! Camera and microphone capture through AVFoundation (`AVCaptureSession`).
//!
//! Using AVFoundation (not a lower-level API) keeps macOS's own privacy indicators in charge:
//! the green camera dot / camera LED and the orange microphone dot are lit by the system for
//! as long as a session runs and can't be suppressed. Sessions are only created while a viewer
//! is connected and are stopped on drop.

use crate::platform::{CameraDevice, CameraFormat, CameraSource};
use crate::util::encode_jpeg;
use ao_core::{ApiError, ApiResult};
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_av_foundation::{
    AVAuthorizationStatus, AVCaptureAudioDataOutput, AVCaptureAudioDataOutputSampleBufferDelegate, AVCaptureConnection, AVCaptureDevice, AVCaptureDeviceDiscoverySession, AVCaptureDeviceFormat,
    AVCaptureDeviceInput, AVCaptureDevicePosition, AVCaptureOutput, AVCaptureSession, AVCaptureVideoDataOutput, AVCaptureVideoDataOutputSampleBufferDelegate, AVMediaType, AVMediaTypeAudio,
    AVMediaTypeVideo,
};
use objc2_core_foundation::CFString;
use objc2_core_media::{CMAudioFormatDescriptionGetStreamBasicDescription, CMSampleBuffer, CMTime, CMVideoFormatDescriptionGetDimensions};
use objc2_core_video::{
    kCVPixelBufferPixelFormatTypeKey, kCVPixelFormatType_32BGRA, CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth, CVPixelBufferLockBaseAddress,
    CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSOperatingSystemVersion, NSProcessInfo, NSString};
use parking_lot::{Condvar, Mutex};
use std::ptr::NonNull;
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

fn any(n: &NSNumber) -> &AnyObject {
    n
}

fn video() -> &'static AVMediaType {
    unsafe { AVMediaTypeVideo }.expect("AVMediaTypeVideo")
}

fn audio() -> &'static AVMediaType {
    unsafe { AVMediaTypeAudio }.expect("AVMediaTypeAudio")
}

/// Wait for (or ask for) camera / microphone access. The first request shows the system prompt.
fn ensure_access(media: &AVMediaType, what: &str, pane: &str) -> ApiResult<()> {
    let status = unsafe { AVCaptureDevice::authorizationStatusForMediaType(media) };
    let denied = || ApiError::internal(format!("{what} access denied: allow AlwaysOn in System Settings → Privacy & Security → {pane}"));
    match status {
        AVAuthorizationStatus::Authorized => Ok(()),
        AVAuthorizationStatus::NotDetermined => {
            let (tx, rx) = mpsc::channel::<bool>();
            let block = RcBlock::new(move |granted: Bool| {
                let _ = tx.send(granted.as_bool());
            });
            unsafe { AVCaptureDevice::requestAccessForMediaType_completionHandler(media, &block) };
            match rx.recv_timeout(Duration::from_secs(60)) {
                Ok(true) => Ok(()),
                Ok(false) => Err(denied()),
                Err(_) => Err(ApiError::internal(format!("{what} permission prompt wasn't answered"))),
            }
        }
        _ => Err(denied()),
    }
}

fn at_least(major: isize) -> bool {
    NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion { majorVersion: major, minorVersion: 0, patchVersion: 0 })
}

/// Video devices: built-in, USB/UVC and (macOS 14+) Continuity Camera / Desk View.
/// Device-type constants are passed as their string values so older systems still load.
fn video_devices() -> Vec<Retained<AVCaptureDevice>> {
    let names: &[&str] = if at_least(14) {
        &["AVCaptureDeviceTypeBuiltInWideAngleCamera", "AVCaptureDeviceTypeExternal", "AVCaptureDeviceTypeContinuityCamera", "AVCaptureDeviceTypeDeskViewCamera"]
    } else {
        &["AVCaptureDeviceTypeBuiltInWideAngleCamera", "AVCaptureDeviceTypeExternalUnknown"]
    };
    let types: Vec<Retained<NSString>> = names.iter().map(|s| NSString::from_str(s)).collect();
    let refs: Vec<&NSString> = types.iter().map(|s| &**s).collect();
    let arr = NSArray::from_slice(&refs);
    unsafe {
        let ds = AVCaptureDeviceDiscoverySession::discoverySessionWithDeviceTypes_mediaType_position(&arr, Some(video()), AVCaptureDevicePosition::Unspecified);
        ds.devices().iter().collect()
    }
}

pub fn camera_devices() -> ApiResult<Vec<CameraDevice>> {
    autoreleasepool(|_| {
        Ok(video_devices()
            .iter()
            .enumerate()
            .map(|(index, d)| unsafe { CameraDevice { index, id: d.uniqueID().to_string(), name: d.localizedName().to_string() } })
            .collect())
    })
}

// ------------------------------------------------------------------------------- camera

#[derive(Default)]
struct CamSlot {
    frame: Mutex<(u64, Vec<u8>, u32, u32)>,
    cv: Condvar,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AOCameraSampleDelegate"]
    #[ivars = Arc<CamSlot>]
    struct CamDelegate;

    unsafe impl NSObjectProtocol for CamDelegate {}

    unsafe impl AVCaptureVideoDataOutputSampleBufferDelegate for CamDelegate {
        #[unsafe(method(captureOutput:didOutputSampleBuffer:fromConnection:))]
        fn did_output(&self, _output: &AVCaptureOutput, sb: &CMSampleBuffer, _conn: &AVCaptureConnection) {
            let Some(pb) = (unsafe { sb.image_buffer() }) else { return };
            unsafe {
                if CVPixelBufferLockBaseAddress(&pb, CVPixelBufferLockFlags::ReadOnly) != 0 {
                    return;
                }
                let (w, h, stride) = (CVPixelBufferGetWidth(&pb), CVPixelBufferGetHeight(&pb), CVPixelBufferGetBytesPerRow(&pb));
                let base = CVPixelBufferGetBaseAddress(&pb) as *const u8;
                if !base.is_null() && stride >= w * 4 && h > 0 {
                    let src = std::slice::from_raw_parts(base, stride * h);
                    let mut packed = Vec::with_capacity(w * h * 4);
                    for row in src.chunks(stride).take(h) {
                        packed.extend_from_slice(&row[..w * 4]);
                    }
                    let slot = self.ivars();
                    let mut g = slot.frame.lock();
                    *g = (g.0 + 1, packed, w as u32, h as u32);
                    slot.cv.notify_all();
                }
                CVPixelBufferUnlockBaseAddress(&pb, CVPixelBufferLockFlags::ReadOnly);
            }
        }
    }
);

impl CamDelegate {
    fn new(slot: Arc<CamSlot>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(slot);
        unsafe { msg_send![super(this), init] }
    }
}

struct MacCamera {
    session: Retained<AVCaptureSession>,
    output: Retained<AVCaptureVideoDataOutput>,
    _delegate: Retained<CamDelegate>,
    _queue: DispatchRetained<DispatchQueue>,
    slot: Arc<CamSlot>,
    seen: u64,
    fmt: CameraFormat,
}

// AVCaptureSession is thread-safe for start/stop; frames arrive through the Mutex slot.
unsafe impl Send for MacCamera {}

fn pick_device(device: Option<&str>) -> ApiResult<Retained<AVCaptureDevice>> {
    let devs = video_devices();
    if devs.is_empty() {
        return Err(ApiError::unsupported("no camera"));
    }
    let Some(q) = device.map(str::trim).filter(|q| !q.is_empty()) else {
        return Ok(devs[0].clone());
    };
    if let Ok(i) = q.parse::<usize>() {
        return devs.get(i).cloned().ok_or_else(|| ApiError::NotFound(format!("camera {i} not found")));
    }
    let ql = q.to_lowercase();
    unsafe {
        devs.iter()
            .find(|d| d.uniqueID().to_string() == q)
            .or_else(|| devs.iter().find(|d| d.localizedName().to_string().to_lowercase().contains(&ql)))
            .cloned()
            .ok_or_else(|| ApiError::NotFound(format!("no camera matching '{q}'")))
    }
}

/// Format closest to the requested size (ties → higher frame rate), plus its max fps.
fn pick_format(dev: &AVCaptureDevice, w: u32, h: u32, fps: u32) -> Option<(Retained<AVCaptureDeviceFormat>, u32, u32, f64)> {
    let want = (w.max(1) as i64) * (h.max(1) as i64);
    let mut best: Option<(i64, Retained<AVCaptureDeviceFormat>, u32, u32, f64)> = None;
    for f in unsafe { dev.formats() }.iter() {
        let dims = unsafe { CMVideoFormatDescriptionGetDimensions(&f.formatDescription()) };
        let (fw, fh) = (dims.width.max(0) as u32, dims.height.max(0) as u32);
        if fw == 0 || fh == 0 {
            continue;
        }
        let max_fps = unsafe { f.videoSupportedFrameRateRanges() }.iter().map(|r| unsafe { r.maxFrameRate() }).fold(0.0, f64::max);
        let mut score = (fw as i64 * fh as i64 - want).abs();
        if max_fps + 0.5 < fps as f64 {
            score += want / 2; // can't reach the requested rate
        }
        if best.as_ref().map(|b| score < b.0 || (score == b.0 && max_fps > b.4)).unwrap_or(true) {
            best = Some((score, f.clone(), fw, fh, max_fps));
        }
    }
    best.map(|(_, f, w, h, m)| (f, w, h, m))
}

pub fn camera_open(device: Option<&str>, w: u32, h: u32, fps: u32) -> ApiResult<Box<dyn CameraSource>> {
    ensure_access(video(), "Camera", "Camera")?;
    autoreleasepool(|_| unsafe {
        let dev = pick_device(device)?;
        let name = dev.localizedName().to_string();
        let session = AVCaptureSession::new();
        let input = AVCaptureDeviceInput::deviceInputWithDevice_error(&dev).map_err(|e| ApiError::internal(format!("camera: {}", e.localizedDescription())))?;
        if !session.canAddInput(&input) {
            return Err(ApiError::Conflict("camera is busy".into()));
        }
        session.addInput(&input);

        let output = AVCaptureVideoDataOutput::new();
        let key: &NSString = &*(kCVPixelBufferPixelFormatTypeKey as *const CFString as *const NSString);
        let bgra = NSNumber::new_u32(kCVPixelFormatType_32BGRA);
        output.setVideoSettings(Some(&NSDictionary::from_slices(&[key], &[any(&bgra)])));
        output.setAlwaysDiscardsLateVideoFrames(true);
        let slot = Arc::new(CamSlot::default());
        let delegate = CamDelegate::new(slot.clone());
        let queue = DispatchQueue::new("com.alwayson.camera", None);
        output.setSampleBufferDelegate_queue(Some(ProtocolObject::from_ref(&*delegate)), Some(&queue));
        if !session.canAddOutput(&output) {
            return Err(ApiError::internal("camera: can't attach video output"));
        }
        session.addOutput(&output);

        let fps = fps.clamp(1, 60);
        let (mut fw, mut fh, mut ffps) = (w, h, fps as f32);
        let locked = dev.lockForConfiguration().is_ok();
        if locked {
            if let Some((f, pw, ph, max_fps)) = pick_format(&dev, w, h, fps) {
                dev.setActiveFormat(&f);
                let rate = (fps as f64).min(max_fps.max(1.0)).round().max(1.0) as i32;
                dev.setActiveVideoMinFrameDuration(CMTime::new(1, rate));
                (fw, fh, ffps) = (pw, ph, rate as f32);
            }
        }
        // Start while still holding the configuration lock so the session keeps our format.
        session.startRunning();
        if locked {
            dev.unlockForConfiguration();
        }
        Ok(Box::new(MacCamera {
            session,
            output,
            _delegate: delegate,
            _queue: queue,
            slot,
            seen: 0,
            fmt: CameraFormat { width: fw, height: fh, fps: ffps, mode: "raw", device: name },
        }) as Box<dyn CameraSource>)
    })
}

impl CameraSource for MacCamera {
    fn read(&mut self) -> ApiResult<Vec<u8>> {
        let deadline = Instant::now() + if self.seen == 0 { Duration::from_secs(5) } else { Duration::from_secs(2) };
        let (data, w, h) = {
            let mut g = self.slot.frame.lock();
            while g.0 <= self.seen {
                if self.slot.cv.wait_until(&mut g, deadline).timed_out() {
                    return Err(ApiError::internal("camera stopped delivering frames"));
                }
            }
            self.seen = g.0;
            (std::mem::take(&mut g.1), g.2, g.3)
        };
        if self.fmt.width != w || self.fmt.height != h {
            self.fmt.width = w;
            self.fmt.height = h;
        }
        encode_jpeg(&data, w, h, 80)
    }

    fn format(&self) -> CameraFormat {
        self.fmt.clone()
    }
}

impl Drop for MacCamera {
    fn drop(&mut self) {
        unsafe {
            self.session.stopRunning(); // releases the device → green dot / LED off
            self.output.setSampleBufferDelegate_queue(None, None);
        }
    }
}

// ------------------------------------------------------------------------------ microphone

/// `(samples, channels, sample_rate)` – interleaved f32.
pub type MicCallback = Box<dyn FnMut(&[f32], usize, u32) + Send>;

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AOMicSampleDelegate"]
    #[ivars = Mutex<MicCallback>]
    struct MicDelegate;

    unsafe impl NSObjectProtocol for MicDelegate {}

    unsafe impl AVCaptureAudioDataOutputSampleBufferDelegate for MicDelegate {
        #[unsafe(method(captureOutput:didOutputSampleBuffer:fromConnection:))]
        fn did_output(&self, _output: &AVCaptureOutput, sb: &CMSampleBuffer, _conn: &AVCaptureConnection) {
            if let Some((samples, ch, rate)) = unsafe { decode_audio(sb) } {
                (self.ivars().lock())(&samples, ch, rate);
            }
        }
    }
);

const FLAG_FLOAT: u32 = 1;
const FLAG_NON_INTERLEAVED: u32 = 1 << 5;

unsafe fn decode_audio(sb: &CMSampleBuffer) -> Option<(Vec<f32>, usize, u32)> {
    let fd = sb.format_description()?;
    let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(&fd).as_ref()?;
    let bb = sb.data_buffer()?;
    let len = bb.data_length();
    if len == 0 {
        return None;
    }
    let mut raw = vec![0u8; len];
    if bb.copy_data_bytes(0, len, NonNull::new(raw.as_mut_ptr().cast())?) != 0 {
        return None;
    }
    let mut ch = asbd.mChannelsPerFrame.max(1) as usize;
    let float = asbd.mFormatFlags & FLAG_FLOAT != 0;
    let mut samples: Vec<f32> = match (float, asbd.mBitsPerChannel) {
        (true, 32) => raw.as_chunks::<4>().0.iter().map(|b| f32::from_le_bytes(*b)).collect(),
        (false, 16) => raw.as_chunks::<2>().0.iter().map(|b| i16::from_le_bytes(*b) as f32 / 32768.0).collect(),
        (false, 32) => raw.as_chunks::<4>().0.iter().map(|b| i32::from_le_bytes(*b) as f32 / 2147483648.0).collect(),
        _ => return None,
    };
    if asbd.mFormatFlags & FLAG_NON_INTERLEAVED != 0 && ch > 1 {
        // Planar: keep the first channel's plane.
        samples.truncate(samples.len() / ch);
        ch = 1;
    }
    Some((samples, ch, asbd.mSampleRate.round().max(1.0) as u32))
}

/// A running microphone capture; dropping it stops the session (orange dot off).
pub struct MicHandle {
    pub name: String,
    pub rate: u32,
    session: Retained<AVCaptureSession>,
    output: Retained<AVCaptureAudioDataOutput>,
    _delegate: Retained<MicDelegate>,
    _queue: DispatchRetained<DispatchQueue>,
}

unsafe impl Send for MicHandle {}

impl Drop for MicHandle {
    fn drop(&mut self) {
        unsafe {
            self.session.stopRunning();
            self.output.setSampleBufferDelegate_queue(None, None);
        }
    }
}

pub const MIC_RATE: u32 = 48_000;

/// Open the default microphone: mono f32 at [`MIC_RATE`] (CoreAudio converts).
pub fn mic_open(cb: MicCallback) -> ApiResult<MicHandle> {
    ensure_access(audio(), "Microphone", "Microphone")?;
    autoreleasepool(|_| unsafe {
        let dev = AVCaptureDevice::defaultDeviceWithMediaType(audio()).ok_or_else(|| ApiError::unsupported("no microphone"))?;
        let name = dev.localizedName().to_string();
        let session = AVCaptureSession::new();
        let input = AVCaptureDeviceInput::deviceInputWithDevice_error(&dev).map_err(|e| ApiError::internal(format!("microphone: {}", e.localizedDescription())))?;
        if !session.canAddInput(&input) {
            return Err(ApiError::Conflict("microphone is busy".into()));
        }
        session.addInput(&input);

        let output = AVCaptureAudioDataOutput::new();
        let keys = ["AVFormatIDKey", "AVSampleRateKey", "AVNumberOfChannelsKey", "AVLinearPCMBitDepthKey", "AVLinearPCMIsFloatKey", "AVLinearPCMIsNonInterleaved", "AVLinearPCMIsBigEndianKey"].map(NSString::from_str);
        let vals = [
            NSNumber::new_u32(u32::from_be_bytes(*b"lpcm")),
            NSNumber::new_f64(MIC_RATE as f64),
            NSNumber::new_u32(1),
            NSNumber::new_u32(32),
            NSNumber::new_bool(true),
            NSNumber::new_bool(false),
            NSNumber::new_bool(false),
        ];
        let krefs: Vec<&NSString> = keys.iter().map(|k| &**k).collect();
        let vrefs: Vec<&AnyObject> = vals.iter().map(|v| any(v)).collect();
        output.setAudioSettings(Some(&NSDictionary::from_slices(&krefs, &vrefs)));
        let delegate = {
            let this = MicDelegate::alloc().set_ivars(Mutex::new(cb));
            let d: Retained<MicDelegate> = msg_send![super(this), init];
            d
        };
        let queue = DispatchQueue::new("com.alwayson.mic", None);
        output.setSampleBufferDelegate_queue(Some(ProtocolObject::from_ref(&*delegate)), Some(&queue));
        if !session.canAddOutput(&output) {
            return Err(ApiError::internal("microphone: can't attach audio output"));
        }
        session.addOutput(&output);
        session.startRunning();
        Ok(MicHandle { name, rate: MIC_RATE, session, output, _delegate: delegate, _queue: queue })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_cameras() {
        // Listing devices needs no permission.
        let d = camera_devices().unwrap();
        println!("{d:?}");
    }

    #[test]
    #[ignore = "live: opens the camera (green dot)"]
    fn live_camera() {
        let mut c = camera_open(None, 1280, 720, 30).unwrap();
        let jpg = c.read().unwrap();
        println!("{:?} {} bytes", c.format(), jpg.len());
        assert_eq!(&jpg[..2], &[0xff, 0xd8]);
    }

    #[test]
    #[ignore = "live: opens the microphone (orange dot)"]
    fn live_mic() {
        let (tx, rx) = mpsc::channel();
        let h = mic_open(Box::new(move |s, ch, rate| {
            let _ = tx.send((s.len(), ch, rate));
        }))
        .unwrap();
        let got = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        println!("{} {:?}", h.name, got);
        assert_eq!(got.1, 1);
    }
}
