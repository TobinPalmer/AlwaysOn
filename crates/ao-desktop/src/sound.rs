//! Microphone streaming (WS `/stream/mic`: s16le 16 kHz mono, 40 ms binary frames) and
//! talkback (WS `/stream/talk`: phone → PC speakers, same format). cpal (WASAPI on Windows).
//! Mic follows the camera privacy rules: opened only while someone listens, toast + timeline,
//! topic `mic` {active, viewers, since_ms, talkback}.

use crate::stream::{broadcast_stream, pump, Incoming, Msg, Shared};
use crate::util::{caller_name, fmt_duration, ViewerGuard};
use ao_core::{ApiError, ApiResult, Ctx, ModRouter};
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Query, RawQuery, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use futures::StreamExt;
use serde::Deserialize;
use serde_json::json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

pub const RATE: u32 = 16_000;
/// 40 ms @ 16 kHz.
pub const CHUNK: usize = 640;

static MIC: Shared = Shared::new(32);
static TALK_BUSY: AtomicBool = AtomicBool::new(false);

fn supported() -> bool {
    cfg!(any(windows, target_os = "macos"))
}

/// Streaming linear-interpolation resampler (mono f32).
pub struct Resampler {
    step: f64,
    pos: f64,
    prev: f32,
}

impl Resampler {
    pub fn new(from: u32, to: u32) -> Self {
        Self { step: from as f64 / to.max(1) as f64, pos: 0.0, prev: 0.0 }
    }

    pub fn process(&mut self, input: &[f32], out: &mut Vec<f32>) {
        let n = input.len();
        if n == 0 {
            return;
        }
        // Virtual sequence: index -1 = previous block's last sample, 0..n = input.
        while self.pos < (n - 1) as f64 {
            let i = self.pos.floor();
            let frac = (self.pos - i) as f32;
            let i = i as isize;
            let a = if i < 0 { self.prev } else { input[i as usize] };
            let b = input[(i + 1) as usize];
            out.push(a + (b - a) * frac);
            self.pos += self.step;
        }
        self.pos -= n as f64;
        self.prev = input[n - 1];
    }
}

#[derive(Deserialize, Default)]
struct SoundQuery {
    client: Option<String>,
}

// ------------------------------------------------------------------------------------ mic

async fn ws_mic(State(ctx): State<Ctx>, ws: WebSocketUpgrade, headers: HeaderMap, RawQuery(raw): RawQuery, Query(q): Query<SoundQuery>) -> ApiResult<Response> {
    if !supported() {
        return Err(ApiError::unsupported("microphone streaming"));
    }
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    Ok(ws.on_upgrade(move |socket| async move {
        let viewer = ViewerGuard::new(&ctx, "mic", "view", &who);
        ctx.notify_desktop("Microphone in use", &format!("Listened to remotely from {who}"));
        let (c2, w2) = (ctx.clone(), who.clone());
        let (joined, guard) = MIC.join("mic", move |cc| imp::mic_capture(c2, w2, cc));
        let pre = joined.info.map(Msg::Info);
        let out = futures::stream::iter(pre).chain(broadcast_stream(joined.rx));
        pump(socket, Box::pin(out), |_| true).await;
        guard.release();
        drop(viewer);
    }))
}

// ------------------------------------------------------------------------------------ talkback

struct TalkReset;
impl Drop for TalkReset {
    fn drop(&mut self) {
        TALK_BUSY.store(false, Ordering::SeqCst);
    }
}

async fn ws_talk(State(ctx): State<Ctx>, ws: WebSocketUpgrade, headers: HeaderMap, RawQuery(raw): RawQuery, Query(q): Query<SoundQuery>) -> ApiResult<Response> {
    if !supported() {
        return Err(ApiError::unsupported("talkback"));
    }
    if TALK_BUSY.swap(true, Ordering::SeqCst) {
        return Err(ApiError::Conflict("another device is already talking".into()));
    }
    let reset = TalkReset;
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let player = match tokio::task::spawn_blocking(imp::Player::start).await {
        Ok(Ok(p)) => p,
        Ok(Err(e)) => return Err(e),
        Err(e) => return Err(ApiError::internal(e.to_string())),
    };
    Ok(ws.on_upgrade(move |socket| async move {
        let _reset = reset;
        let talker = ViewerGuard::new(&ctx, "mic", "talk", &who);
        ctx.timeline().info("mic", format!("Talkback started from {who} → {}", player.device));
        let started = Instant::now();
        let info = json!({ "type": "info", "format": "s16le", "sample_rate": RATE, "channels": 1, "device": player.device, "device_rate": player.rate });
        let out = futures::stream::iter([Msg::Info(info)]).chain(futures::stream::pending());
        let mut rs = Resampler::new(RATE, player.rate);
        let mut buf = Vec::with_capacity(4096);
        let jitter = player.jitter.clone();
        pump(socket, Box::pin(out), move |m| {
            if let Incoming::Binary(b) = m {
                let samples: Vec<f32> = b.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
                buf.clear();
                rs.process(&samples, &mut buf);
                jitter.push(&buf);
            }
            true
        })
        .await;
        drop(player); // stops the output stream
        drop(talker);
        ctx.timeline().info("mic", format!("Talkback ended ({who}, {})", fmt_duration(started.elapsed())));
    }))
}

/// Jitter buffer at the output device rate: playback starts once ~150 ms is queued, re-buffers
/// on underrun, and drops old audio if latency exceeds ~1 s.
#[derive(Default)]
pub struct Jitter {
    q: parking_lot::Mutex<(std::collections::VecDeque<f32>, bool)>,
    rate: u32,
}

impl Jitter {
    pub fn new(rate: u32) -> Self {
        Self { q: Default::default(), rate }
    }

    pub fn push(&self, s: &[f32]) {
        let mut g = self.q.lock();
        g.0.extend(s.iter().copied());
        let max = self.rate as usize;
        if g.0.len() > max {
            let keep = self.rate as usize / 5;
            let drop_n = g.0.len() - keep;
            g.0.drain(..drop_n);
        }
    }

    /// Fill `out` with mono samples (silence when buffering).
    pub fn pull(&self, out: &mut [f32]) {
        let mut g = self.q.lock();
        if !g.1 && g.0.len() >= (self.rate as usize * 15) / 100 {
            g.1 = true;
        }
        for o in out.iter_mut() {
            *o = if g.1 {
                match g.0.pop_front() {
                    Some(v) => v,
                    None => {
                        g.1 = false;
                        0.0
                    }
                }
            } else {
                0.0
            };
        }
    }
}

#[cfg(any(windows, target_os = "macos"))]
mod imp {
    use super::*;
    use crate::stream::CaptureCtx;
    use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
    use cpal::{FromSample, Sample, SampleFormat, SizedSample};
    use std::sync::Arc;
    use std::time::Duration;

    fn e<E: std::fmt::Display>(x: E) -> ApiError {
        ApiError::internal(format!("audio: {x}"))
    }

    fn device_name(d: &cpal::Device) -> String {
        d.description().map(|x| x.name().to_string()).unwrap_or_else(|_| "default device".into())
    }

    /// Downmix → low-pass → resample → 40 ms s16le chunks.
    struct MicConv {
        channels: usize,
        lp: [f32; 2],
        alpha: f32,
        rs: Resampler,
        mono: Vec<f32>,
        res: Vec<f32>,
        out: Vec<u8>,
        tx: tokio::sync::broadcast::Sender<Msg>,
    }

    impl MicConv {
        fn feed<T: Sample>(&mut self, data: &[T])
        where
            f32: FromSample<T>,
        {
            self.mono.clear();
            for frame in data.chunks(self.channels) {
                let s: f32 = frame.iter().map(|x| f32::from_sample(*x)).sum::<f32>() / frame.len() as f32;
                // two cascaded one-pole low-passes (~7 kHz) to limit aliasing when downsampling
                self.lp[0] += self.alpha * (s - self.lp[0]);
                self.lp[1] += self.alpha * (self.lp[0] - self.lp[1]);
                self.mono.push(self.lp[1]);
            }
            self.res.clear();
            self.rs.process(&self.mono, &mut self.res);
            for v in &self.res {
                let i = (v.clamp(-1.0, 1.0) * 32767.0) as i16;
                self.out.extend_from_slice(&i.to_le_bytes());
                if self.out.len() >= CHUNK * 2 {
                    let chunk = std::mem::replace(&mut self.out, Vec::with_capacity(CHUNK * 2));
                    let _ = self.tx.send(Msg::Frame(chunk.into()));
                }
            }
        }
    }

    fn build_input<T>(dev: &cpal::Device, cfg: cpal::StreamConfig, mut conv: MicConv, err_tx: std::sync::mpsc::Sender<String>) -> Result<cpal::Stream, cpal::Error>
    where
        T: SizedSample,
        f32: FromSample<T>,
    {
        dev.build_input_stream::<T, _, _>(
            cfg,
            move |data: &[T], _| conv.feed(data),
            move |err| {
                let _ = err_tx.send(err.to_string());
            },
            None,
        )
    }

    #[cfg(not(target_os = "macos"))]
    pub fn mic_capture(ctx: Ctx, who: String, c: CaptureCtx) {
        let host = cpal::default_host();
        let r = (|| -> ApiResult<(cpal::Stream, String, u32, std::sync::mpsc::Receiver<String>)> {
            let dev = host.default_input_device().ok_or_else(|| ApiError::unsupported("no microphone"))?;
            let name = device_name(&dev);
            let sc = dev.default_input_config().map_err(e)?;
            let rate = sc.sample_rate();
            let channels = sc.channels().max(1) as usize;
            let fc = 7000.0f32.min(rate as f32 * 0.45);
            let conv = MicConv {
                channels,
                lp: [0.0; 2],
                alpha: 1.0 - (-2.0 * std::f32::consts::PI * fc / rate as f32).exp(),
                rs: Resampler::new(rate, RATE),
                mono: Vec::new(),
                res: Vec::new(),
                out: Vec::with_capacity(CHUNK * 2),
                tx: c.tx.clone(),
            };
            let (etx, erx) = std::sync::mpsc::channel();
            let cfg = sc.config();
            let stream = match sc.sample_format() {
                SampleFormat::F32 => build_input::<f32>(&dev, cfg, conv, etx),
                SampleFormat::I16 => build_input::<i16>(&dev, cfg, conv, etx),
                SampleFormat::I32 => build_input::<i32>(&dev, cfg, conv, etx),
                SampleFormat::U16 => build_input::<u16>(&dev, cfg, conv, etx),
                SampleFormat::U8 => build_input::<u8>(&dev, cfg, conv, etx),
                SampleFormat::I8 => build_input::<i8>(&dev, cfg, conv, etx),
                SampleFormat::F64 => build_input::<f64>(&dev, cfg, conv, etx),
                f => return Err(ApiError::unsupported(format!("mic sample format {f:?}"))),
            }
            .map_err(e)?;
            stream.play().map_err(e)?;
            Ok((stream, name, rate, erx))
        })();
        let (stream, name, rate, erx) = match r {
            Ok(x) => x,
            Err(err) => {
                ctx.timeline().error("mic", format!("Microphone failed to open: {err}"));
                let _ = c.tx.send(Msg::Error(err.to_string()));
                return;
            }
        };
        let started = Instant::now();
        ctx.timeline().warn("mic", format!("Microphone turned on ({name}) for {who}"));
        c.set_info(json!({ "type": "info", "format": "s16le", "sample_rate": RATE, "channels": 1, "chunk_ms": 40, "device": name, "device_rate": rate }));
        while !c.stopped() {
            if let Ok(err) = erx.try_recv() {
                ctx.timeline().error("mic", format!("Microphone error: {err}"));
                let _ = c.tx.send(Msg::Error(err));
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        drop(stream);
        ctx.timeline().info("mic", format!("Microphone turned off (on for {})", fmt_duration(started.elapsed())));
    }

    /// macOS: AVFoundation capture session (system mic indicator), same conversion pipeline.
    #[cfg(target_os = "macos")]
    pub fn mic_capture(ctx: Ctx, who: String, c: CaptureCtx) {
        let tx = c.tx.clone();
        let make = move |rate: u32, channels: usize| {
            let fc = 7000.0f32.min(rate as f32 * 0.45);
            MicConv {
                channels,
                lp: [0.0; 2],
                alpha: 1.0 - (-2.0 * std::f32::consts::PI * fc / rate as f32).exp(),
                rs: Resampler::new(rate, RATE),
                mono: Vec::new(),
                res: Vec::new(),
                out: Vec::with_capacity(CHUNK * 2),
                tx: tx.clone(),
            }
        };
        let mut conv = make(crate::platform::MIC_RATE, 1);
        let mut cur_rate = crate::platform::MIC_RATE;
        let cb: crate::platform::MicCallback = Box::new(move |data: &[f32], ch: usize, rate: u32| {
            if rate != cur_rate {
                conv = make(rate, ch);
                cur_rate = rate;
            }
            conv.channels = ch.max(1);
            conv.feed(data);
        });
        let mic = match crate::platform::mic_open(cb) {
            Ok(m) => m,
            Err(err) => {
                ctx.timeline().error("mic", format!("Microphone failed to open: {err}"));
                let _ = c.tx.send(Msg::Error(err.to_string()));
                return;
            }
        };
        let started = Instant::now();
        ctx.timeline().warn("mic", format!("Microphone turned on ({}) for {who}", mic.name));
        c.set_info(json!({ "type": "info", "format": "s16le", "sample_rate": RATE, "channels": 1, "chunk_ms": 40, "device": mic.name, "device_rate": mic.rate }));
        while !c.stopped() {
            std::thread::sleep(Duration::from_millis(50));
        }
        drop(mic);
        ctx.timeline().info("mic", format!("Microphone turned off (on for {})", fmt_duration(started.elapsed())));
    }

    /// Output side of talkback. The cpal stream lives on its own thread (it isn't `Send`).
    pub struct Player {
        pub device: String,
        pub rate: u32,
        pub jitter: Arc<Jitter>,
        stop: Arc<AtomicBool>,
    }

    impl Drop for Player {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
        }
    }

    fn build_output<T>(dev: &cpal::Device, cfg: cpal::StreamConfig, jitter: Arc<Jitter>) -> Result<cpal::Stream, cpal::Error>
    where
        T: SizedSample + FromSample<f32>,
    {
        let ch = cfg.channels.max(1) as usize;
        let mut mono: Vec<f32> = Vec::new();
        dev.build_output_stream::<T, _, _>(
            cfg,
            move |data: &mut [T], _| {
                let frames = data.len() / ch;
                mono.resize(frames, 0.0);
                jitter.pull(&mut mono);
                for (i, frame) in data.chunks_mut(ch).enumerate() {
                    let v = T::from_sample(mono.get(i).copied().unwrap_or(0.0));
                    for s in frame.iter_mut() {
                        *s = v;
                    }
                }
            },
            |err| tracing::warn!("talkback output: {err}"),
            None,
        )
    }

    impl Player {
        /// Blocking: opens the default output device and starts playback (silence until data).
        pub fn start() -> ApiResult<Player> {
            let stop = Arc::new(AtomicBool::new(false));
            let (tx, rx) = std::sync::mpsc::channel::<ApiResult<(String, u32, Arc<Jitter>)>>();
            let s2 = stop.clone();
            std::thread::Builder::new()
                .name("ao-talk".into())
                .spawn(move || {
                    let host = cpal::default_host();
                    let r = (|| -> ApiResult<(cpal::Stream, String, u32, Arc<Jitter>)> {
                        let dev = host.default_output_device().ok_or_else(|| ApiError::unsupported("no speakers"))?;
                        let name = device_name(&dev);
                        let sc = dev.default_output_config().map_err(e)?;
                        let rate = sc.sample_rate();
                        let jitter = Arc::new(Jitter::new(rate));
                        let cfg = sc.config();
                        let j = jitter.clone();
                        let stream = match sc.sample_format() {
                            SampleFormat::F32 => build_output::<f32>(&dev, cfg, j),
                            SampleFormat::I16 => build_output::<i16>(&dev, cfg, j),
                            SampleFormat::I32 => build_output::<i32>(&dev, cfg, j),
                            SampleFormat::U16 => build_output::<u16>(&dev, cfg, j),
                            SampleFormat::U8 => build_output::<u8>(&dev, cfg, j),
                            SampleFormat::I8 => build_output::<i8>(&dev, cfg, j),
                            SampleFormat::F64 => build_output::<f64>(&dev, cfg, j),
                            f => return Err(ApiError::unsupported(format!("speaker sample format {f:?}"))),
                        }
                        .map_err(e)?;
                        stream.play().map_err(e)?;
                        Ok((stream, name, rate, jitter))
                    })();
                    match r {
                        Ok((stream, name, rate, jitter)) => {
                            let _ = tx.send(Ok((name, rate, jitter)));
                            while !s2.load(Ordering::Relaxed) {
                                std::thread::sleep(Duration::from_millis(50));
                            }
                            drop(stream);
                        }
                        Err(err) => {
                            let _ = tx.send(Err(err));
                        }
                    }
                })
                .map_err(e)?;
            let (device, rate, jitter) = rx.recv_timeout(Duration::from_secs(5)).map_err(|_| ApiError::internal("speaker open timed out"))??;
            Ok(Player { device, rate, jitter, stop })
        }
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
mod imp {
    use super::*;
    use crate::stream::CaptureCtx;
    use std::sync::Arc;

    pub fn mic_capture(_ctx: Ctx, _who: String, c: CaptureCtx) {
        let _ = c.tx.send(Msg::Error("microphone streaming is unsupported on this platform".into()));
    }

    pub struct Player {
        pub device: String,
        pub rate: u32,
        pub jitter: Arc<Jitter>,
    }

    impl Player {
        pub fn start() -> ApiResult<Player> {
            Err(ApiError::unsupported("talkback"))
        }
    }
}

pub fn start(ctx: &Ctx) {
    // cpal default devices are cheap to query; do it off the runtime.
    ctx.set_cap("mic", false);
    ctx.set_cap("talkback", false);
    if supported() {
        let c = ctx.clone();
        tokio::task::spawn_blocking(move || {
            let (mic, spk) = imp_caps();
            c.set_cap("mic", mic);
            c.set_cap("talkback", spk);
        });
    }
}

#[cfg(any(windows, target_os = "macos"))]
fn imp_caps() -> (bool, bool) {
    use cpal::traits::HostTrait;
    let h = cpal::default_host();
    (h.default_input_device().is_some(), h.default_output_device().is_some())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn imp_caps() -> (bool, bool) {
    (false, false)
}

pub fn routes() -> ModRouter {
    Router::new().route("/stream/mic", get(ws_mic)).route("/stream/talk", get(ws_talk))
}
