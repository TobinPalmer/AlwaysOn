//! Monitors (CoreGraphics), screen capture (ScreenCaptureKit), cursor warp and built-in panel
//! brightness (DisplayServices).
//!
//! Monitor rects are reported in **points** (global CoreGraphics coordinates) because that's
//! what input injection (enigo / CGEvent) uses; captured frames are at the display's native
//! pixel resolution (capped at 3840 px wide). Screen capture needs the Screen Recording
//! permission (System Settings → Privacy & Security → Screen & System Audio Recording).

use super::windows::display_rects;
use crate::platform::{Frame, Monitor, ScreenCapturer};
use ao_core::{ApiError, ApiResult};
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::{NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass};
use objc2_core_foundation::{CFRetained, CGPoint};
use objc2_core_graphics::{CGDisplayCopyDisplayMode, CGDisplayIsBuiltin, CGDisplayMode, CGMainDisplayID, CGPreflightScreenCaptureAccess, CGRequestScreenCaptureAccess, CGWarpMouseCursorPosition};
use objc2_core_media::{CMSampleBuffer, CMTime};
use objc2_core_video::{kCVPixelFormatType_32BGRA, CVPixelBuffer, CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow, CVPixelBufferGetHeight, CVPixelBufferGetWidth, CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress};
use objc2_foundation::{NSArray, NSError};
use objc2_screen_capture_kit::{SCContentFilter, SCDisplay, SCShareableContent, SCStream, SCStreamConfiguration, SCStreamOutput, SCStreamOutputType};
use parking_lot::{Condvar, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

/// Wrapper to move thread-safe CF/ObjC objects across threads.
struct SendBox<T>(T);
unsafe impl<T> Send for SendBox<T> {}

/// Active displays, main display first.
fn displays() -> Vec<(u32, objc2_core_foundation::CGRect)> {
    let main = CGMainDisplayID();
    let mut d = display_rects();
    d.sort_by_key(|(id, _)| *id != main);
    d
}

pub fn monitors() -> ApiResult<Vec<Monitor>> {
    let d = displays();
    if d.is_empty() {
        return Err(ApiError::unsupported("no displays (headless session?)"));
    }
    let mut ext = 0;
    Ok(d.iter()
        .enumerate()
        .map(|(index, (id, r))| {
            let name = if CGDisplayIsBuiltin(*id) {
                "Built-in Display".to_string()
            } else {
                ext += 1;
                format!("Display {ext}")
            };
            Monitor { index, name, x: r.origin.x.round() as i32, y: r.origin.y.round() as i32, width: r.size.width.round() as u32, height: r.size.height.round() as u32, primary: index == 0 }
        })
        .collect())
}

pub fn set_cursor_pos(x: i32, y: i32) -> ApiResult<()> {
    let r = CGWarpMouseCursorPosition(CGPoint::new(x as f64, y as f64));
    if r != objc2_core_graphics::CGError::Success {
        return Err(ApiError::internal(format!("CGWarpMouseCursorPosition failed ({})", r.0)));
    }
    Ok(())
}

// ------------------------------------------------------------------------------- capture

#[derive(Default)]
struct Slot {
    latest: Mutex<(u64, Option<SendBox<CFRetained<CVPixelBuffer>>>)>,
    cv: Condvar,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "AOScreenStreamOutput"]
    #[ivars = Arc<Slot>]
    struct ScreenOutput;

    unsafe impl NSObjectProtocol for ScreenOutput {}

    unsafe impl SCStreamOutput for ScreenOutput {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn did_output(&self, _stream: &SCStream, sb: &CMSampleBuffer, kind: SCStreamOutputType) {
            if kind != SCStreamOutputType::Screen {
                return;
            }
            // Idle / blank frames carry no image buffer: keep showing the previous one.
            let Some(pb) = (unsafe { sb.image_buffer() }) else { return };
            let slot = self.ivars();
            let mut g = slot.latest.lock();
            g.0 += 1;
            g.1 = Some(SendBox(pb));
            slot.cv.notify_all();
        }
    }
);

impl ScreenOutput {
    fn new(slot: Arc<Slot>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(slot);
        unsafe { msg_send![super(this), init] }
    }
}

struct MacCapturer {
    monitor: Monitor,
    stream: Retained<SCStream>,
    _output: Retained<ScreenOutput>,
    _queue: DispatchRetained<DispatchQueue>,
    slot: Arc<Slot>,
    seen: u64,
}

// SCStream / the output object are thread-safe; the capturer is only used by one thread at a time.
unsafe impl Send for MacCapturer {}

fn err_text(e: *mut NSError) -> Option<String> {
    let e = unsafe { e.as_ref() }?;
    Some(format!("{} (code {})", e.localizedDescription(), e.code()))
}

static ASKED: AtomicBool = AtomicBool::new(false);

fn ensure_permission() -> ApiResult<()> {
    if CGPreflightScreenCaptureAccess() {
        return Ok(());
    }
    // Shows the system prompt once per process (and registers the app in System Settings).
    if !ASKED.swap(true, Ordering::SeqCst) && CGRequestScreenCaptureAccess() {
        return Ok(());
    }
    Err(ApiError::internal("Screen Recording permission is required: allow AlwaysOn in System Settings → Privacy & Security → Screen & System Audio Recording, then restart the agent"))
}

fn sc_display(id: u32) -> ApiResult<Retained<SCDisplay>> {
    let (tx, rx) = mpsc::channel::<Result<SendBox<Retained<SCDisplay>>, String>>();
    let block = RcBlock::new(move |content: *mut SCShareableContent, err: *mut NSError| {
        let r = match unsafe { content.as_ref() } {
            Some(c) => unsafe { c.displays() }.iter().find(|d| unsafe { d.displayID() } == id).map(SendBox).ok_or_else(|| "display not shareable".to_string()),
            None => Err(err_text(err).unwrap_or_else(|| "no shareable content".into())),
        };
        let _ = tx.send(r);
    });
    unsafe { SCShareableContent::getShareableContentWithCompletionHandler(&block) };
    match rx.recv_timeout(Duration::from_secs(5)) {
        Ok(Ok(d)) => Ok(d.0),
        Ok(Err(e)) => Err(ApiError::internal(format!("screen capture unavailable: {e}"))),
        Err(_) => Err(ApiError::internal("screen capture: timed out listing displays")),
    }
}

fn native_size(id: u32, fallback: (u32, u32)) -> (usize, usize) {
    let (mut w, mut h) = CGDisplayCopyDisplayMode(id)
        .map(|m| (CGDisplayMode::pixel_width(Some(&m)), CGDisplayMode::pixel_height(Some(&m))))
        .filter(|(w, h)| *w > 0 && *h > 0)
        .unwrap_or((fallback.0 as usize, fallback.1 as usize));
    if w > 3840 {
        h = h * 3840 / w;
        w = 3840;
    }
    (w & !1, h & !1)
}

pub fn screen_capturer(monitor: usize) -> ApiResult<Box<dyn ScreenCapturer>> {
    let mons = monitors()?;
    let m = mons.get(monitor).cloned().ok_or_else(|| ApiError::NotFound(format!("monitor {monitor} not found")))?;
    let id = displays()[monitor].0;
    ensure_permission()?;
    let display = sc_display(id)?;
    let (w, h) = native_size(id, (m.width, m.height));

    unsafe {
        let filter = SCContentFilter::initWithDisplay_excludingWindows(SCContentFilter::alloc(), &display, &NSArray::new());
        let cfg = SCStreamConfiguration::new();
        cfg.setWidth(w);
        cfg.setHeight(h);
        cfg.setPixelFormat(kCVPixelFormatType_32BGRA);
        cfg.setMinimumFrameInterval(CMTime::new(1, 30));
        cfg.setShowsCursor(true);
        cfg.setQueueDepth(5);
        cfg.setCapturesAudio(false);

        let slot = Arc::new(Slot::default());
        let output = ScreenOutput::new(slot.clone());
        let queue = DispatchQueue::new("com.alwayson.screen", None);
        let stream = SCStream::initWithFilter_configuration_delegate(SCStream::alloc(), &filter, &cfg, None);
        stream
            .addStreamOutput_type_sampleHandlerQueue_error(ProtocolObject::from_ref(&*output), SCStreamOutputType::Screen, Some(&queue))
            .map_err(|e| ApiError::internal(format!("screen capture: {}", e.localizedDescription())))?;

        let (tx, rx) = mpsc::channel::<Option<String>>();
        let done = RcBlock::new(move |err: *mut NSError| {
            let _ = tx.send(err_text(err));
        });
        stream.startCaptureWithCompletionHandler(Some(&done));
        match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(None) => {}
            Ok(Some(e)) => return Err(ApiError::internal(format!("screen capture failed to start: {e}"))),
            Err(_) => return Err(ApiError::internal("screen capture: start timed out")),
        }
        Ok(Box::new(MacCapturer { monitor: m, stream, _output: output, _queue: queue, slot, seen: 0 }))
    }
}

impl ScreenCapturer for MacCapturer {
    fn capture(&mut self) -> ApiResult<Frame> {
        let deadline = Instant::now() + Duration::from_secs(3);
        let pb = {
            let mut g = self.slot.latest.lock();
            while g.1.is_none() {
                if self.slot.cv.wait_until(&mut g, deadline).timed_out() {
                    return Err(ApiError::internal("screen capture: no frame (is the display asleep?)"));
                }
            }
            self.seen = g.0;
            g.1.as_ref().map(|b| b.0.clone()).expect("checked")
        };
        copy_frame(&pb)
    }

    fn monitor(&self) -> &Monitor {
        &self.monitor
    }
}

fn copy_frame(pb: &CVPixelBuffer) -> ApiResult<Frame> {
    unsafe {
        if CVPixelBufferLockBaseAddress(pb, CVPixelBufferLockFlags::ReadOnly) != 0 {
            return Err(ApiError::internal("screen capture: can't lock frame"));
        }
        let w = CVPixelBufferGetWidth(pb);
        let h = CVPixelBufferGetHeight(pb);
        let stride = CVPixelBufferGetBytesPerRow(pb);
        let base = CVPixelBufferGetBaseAddress(pb) as *const u8;
        let r = if base.is_null() || stride < w * 4 {
            Err(ApiError::internal("screen capture: empty frame"))
        } else {
            let len = stride * (h - 1) + w * 4;
            let bgra = std::slice::from_raw_parts(base, len).to_vec();
            Ok(Frame { width: w as u32, height: h as u32, stride, bgra })
        };
        CVPixelBufferUnlockBaseAddress(pb, CVPixelBufferLockFlags::ReadOnly);
        r
    }
}

impl Drop for MacCapturer {
    fn drop(&mut self) {
        let (tx, rx) = mpsc::channel::<()>();
        let done = RcBlock::new(move |_err: *mut NSError| {
            let _ = tx.send(());
        });
        unsafe { self.stream.stopCaptureWithCompletionHandler(Some(&done)) };
        let _ = rx.recv_timeout(Duration::from_secs(2));
        self.slot.latest.lock().1 = None;
    }
}

// ---------------------------------------------------------------------------- brightness

type GetBrightness = unsafe extern "C" fn(u32, *mut f32) -> i32;
type SetBrightness = unsafe extern "C" fn(u32, f32) -> i32;

/// DisplayServices (private framework used by the brightness keys / Control Center).
fn display_services() -> Option<(GetBrightness, SetBrightness)> {
    static FNS: std::sync::OnceLock<Option<(usize, usize)>> = std::sync::OnceLock::new();
    let (g, s) = (*FNS.get_or_init(|| unsafe {
        let h = libc::dlopen(c"/System/Library/PrivateFrameworks/DisplayServices.framework/DisplayServices".as_ptr(), libc::RTLD_LAZY);
        if h.is_null() {
            return None;
        }
        let g = libc::dlsym(h, c"DisplayServicesGetBrightness".as_ptr());
        let s = libc::dlsym(h, c"DisplayServicesSetBrightness".as_ptr());
        (!g.is_null() && !s.is_null()).then_some((g as usize, s as usize))
    }))?;
    unsafe { Some((std::mem::transmute::<usize, GetBrightness>(g), std::mem::transmute::<usize, SetBrightness>(s))) }
}

fn builtin_display() -> ApiResult<u32> {
    displays().into_iter().map(|(id, _)| id).find(|&id| CGDisplayIsBuiltin(id)).ok_or_else(|| ApiError::unsupported("no built-in display (external monitors need DDC/CI)"))
}

/// Built-in panel brightness 0..1.
pub fn display_brightness() -> ApiResult<f32> {
    let id = builtin_display()?;
    let (get, _) = display_services().ok_or_else(|| ApiError::unsupported("DisplayServices unavailable"))?;
    let mut v = 0f32;
    if unsafe { get(id, &mut v) } != 0 {
        return Err(ApiError::unsupported("brightness not readable"));
    }
    Ok(v.clamp(0.0, 1.0))
}

pub fn set_display_brightness(v: f32) -> ApiResult<f32> {
    let id = builtin_display()?;
    let (_, set) = display_services().ok_or_else(|| ApiError::unsupported("DisplayServices unavailable"))?;
    let v = v.clamp(0.0, 1.0);
    if unsafe { set(id, v) } != 0 {
        return Err(ApiError::internal("brightness change rejected"));
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_monitors() {
        let m = monitors().unwrap();
        assert!(!m.is_empty());
        assert!(m[0].primary && m[0].x == 0 && m[0].y == 0);
    }

    #[test]
    #[ignore = "live: needs Screen Recording permission"]
    fn live_capture() {
        let mut c = screen_capturer(0).unwrap();
        let f = c.capture().unwrap();
        println!("{}x{} stride {}", f.width, f.height, f.stride);
        assert!(f.width > 0 && f.bgra.len() >= f.stride * (f.height as usize - 1));
    }

    #[test]
    #[ignore = "live: reads the panel"]
    fn live_brightness() {
        println!("{:?}", display_brightness());
    }
}
