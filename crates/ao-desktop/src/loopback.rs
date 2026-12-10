//! PC sound (WS `/stream/audio?rate=&channels=`): what the PC is playing, captured via
//! loopback (Windows: WASAPI loopback on the default output; Linux: `parec` on the default
//! sink's monitor; macOS: unsupported). Same framing as `/stream/mic`: an info JSON
//! (`source: "loopback"`), then 40 ms s16le interleaved binary chunks, plus
//! `{type:"silent", silent}` when nothing has been playing for a second (and back).
//! One shared capture: the first listener picks the output format, later ones get the
//! actual format in the info message. Cap `screen_audio`.

use crate::platform::{self, LoopbackError, LoopbackSink};
use crate::sound::Resampler;
use crate::stream::{broadcast_stream, pump, CaptureCtx, Msg, Shared};
use crate::util::{caller_name, fmt_duration};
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
use std::time::{Duration, Instant};

static LOOP: Shared = Shared::new(64);

const CHUNK_MS: u32 = 40;
/// Peak below this (≈ -80 dBFS) counts as silence.
const SILENT_PEAK: f32 = 1e-4;

#[derive(Deserialize, Default)]
struct AudioQuery {
    client: Option<String>,
    rate: Option<u32>,
    channels: Option<u16>,
}

/// Requested output rate → one we produce (default 24 kHz).
fn pick_rate(r: Option<u32>) -> u32 {
    r.filter(|r| matches!(r, 16_000 | 24_000 | 44_100 | 48_000)).unwrap_or(24_000)
}

fn pick_channels(c: Option<u16>) -> u16 {
    if c == Some(1) {
        1
    } else {
        2
    }
}

/// Interleaved f32 at the device format → channel map/downmix → low-pass (when
/// downsampling) → per-channel resample → 40 ms s16le interleaved chunks.
struct Conv {
    in_ch: usize,
    out_ch: usize,
    alpha: Option<f32>,
    lp: Vec<[f32; 2]>,
    rs: Vec<Resampler>,
    planes: Vec<Vec<f32>>,
    res: Vec<Vec<f32>>,
    out: Vec<u8>,
    chunk_bytes: usize,
    /// Peak |sample| seen since the last `take_peak`.
    peak: f32,
}

impl Conv {
    fn new(in_rate: u32, in_ch: usize, out_rate: u32, out_ch: usize) -> Self {
        let in_ch = in_ch.max(1);
        let out_ch = out_ch.clamp(1, 2);
        let alpha = (out_rate < in_rate).then(|| {
            let fc = out_rate as f32 * 0.45;
            1.0 - (-2.0 * std::f32::consts::PI * fc / in_rate as f32).exp()
        });
        let chunk_bytes = (out_rate * CHUNK_MS / 1000) as usize * out_ch * 2;
        Self {
            in_ch,
            out_ch,
            alpha,
            lp: vec![[0.0; 2]; out_ch],
            rs: (0..out_ch).map(|_| Resampler::new(in_rate, out_rate)).collect(),
            planes: vec![Vec::new(); out_ch],
            res: vec![Vec::new(); out_ch],
            out: Vec::with_capacity(chunk_bytes),
            chunk_bytes,
            peak: 0.0,
        }
    }

    /// One device frame → (left, right).
    fn stereo(&self, f: &[f32]) -> (f32, f32) {
        match self.in_ch {
            1 => (f[0], f[0]),
            2 => (f[0], f[1]),
            n => {
                // FL FR C [LFE] [SL SR …]: fold the centre and surrounds in, drop LFE.
                const K: f32 = std::f32::consts::FRAC_1_SQRT_2;
                let (mut l, mut r, mut g) = (f[0], f[1], 1.0 + K);
                l += f[2] * K;
                r += f[2] * K;
                if n >= 6 {
                    l += f[4] * K;
                    r += f[5] * K;
                    g += K;
                }
                (l / g, r / g)
            }
        }
    }

    fn feed(&mut self, data: &[f32], mut emit: impl FnMut(Vec<u8>)) {
        for p in &mut self.planes {
            p.clear();
        }
        for f in data.chunks_exact(self.in_ch) {
            let (l, r) = self.stereo(f);
            self.peak = self.peak.max(l.abs()).max(r.abs());
            let vals = [l, r];
            let mono = [(l + r) * 0.5];
            let v: &[f32] = if self.out_ch == 2 { &vals } else { &mono };
            for (c, &s) in v.iter().enumerate() {
                let s = match self.alpha {
                    Some(a) => {
                        let lp = &mut self.lp[c];
                        lp[0] += a * (s - lp[0]);
                        lp[1] += a * (lp[0] - lp[1]);
                        lp[1]
                    }
                    None => s,
                };
                self.planes[c].push(s);
            }
        }
        for c in 0..self.out_ch {
            self.res[c].clear();
            self.rs[c].process(&self.planes[c], &mut self.res[c]);
        }
        let n = self.res.iter().map(Vec::len).min().unwrap_or(0);
        for i in 0..n {
            for c in 0..self.out_ch {
                let v = (self.res[c][i].clamp(-1.0, 1.0) * 32767.0) as i16;
                self.out.extend_from_slice(&v.to_le_bytes());
            }
            if self.out.len() >= self.chunk_bytes {
                emit(std::mem::replace(&mut self.out, Vec::with_capacity(self.chunk_bytes)));
            }
        }
    }

    fn take_peak(&mut self) -> f32 {
        std::mem::take(&mut self.peak)
    }
}

fn capture(ctx: Ctx, rate: u32, channels: u16, c: CaptureCtx) {
    let (tx, rx) = std::sync::mpsc::sync_channel::<Vec<f32>>(64);
    let (etx, erx) = std::sync::mpsc::channel::<String>();
    let sink: LoopbackSink = Box::new(move |d: &[f32]| {
        let _ = tx.try_send(d.to_vec());
    });
    let on_err: LoopbackError = Box::new(move |e: String| {
        let _ = etx.send(e);
    });
    let (handle, fmt) = match platform::loopback_open(sink, on_err) {
        Ok(x) => x,
        Err(err) => {
            ctx.timeline().error("screen", format!("PC sound capture failed: {err}"));
            let _ = c.tx.send(Msg::Error(err.to_string()));
            return;
        }
    };
    let started = Instant::now();
    let mut conv = Conv::new(fmt.rate, fmt.channels as usize, rate, channels as usize);
    c.set_info(json!({
        "type": "info", "format": "s16le", "sample_rate": rate, "channels": channels, "chunk_ms": CHUNK_MS,
        "device": fmt.device, "device_rate": fmt.rate, "source": "loopback",
    }));
    let (mut last_loud, mut silent, mut silent_sent) = (Instant::now(), false, Instant::now());
    while !c.stopped() {
        match rx.recv_timeout(Duration::from_millis(50)) {
            Ok(buf) => {
                conv.feed(&buf, |chunk| {
                    let _ = c.tx.send(Msg::Frame(chunk.into()));
                });
                if conv.take_peak() > SILENT_PEAK {
                    last_loud = Instant::now();
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
        if let Ok(err) = erx.try_recv() {
            ctx.timeline().error("screen", format!("PC sound capture error: {err}"));
            let _ = c.tx.send(Msg::Error(err));
            break;
        }
        // WASAPI loopback delivers nothing while nothing plays, so silence = no loud data for 1 s.
        let now_silent = last_loud.elapsed() > Duration::from_secs(1);
        if now_silent != silent || (silent && silent_sent.elapsed() > Duration::from_secs(5)) {
            silent = now_silent;
            silent_sent = Instant::now();
            let _ = c.tx.send(Msg::Info(json!({ "type": "silent", "silent": silent })));
        }
    }
    drop(handle);
    ctx.timeline().info("screen", format!("PC sound sharing stopped (on for {})", fmt_duration(started.elapsed())));
}

async fn ws_audio(State(ctx): State<Ctx>, ws: WebSocketUpgrade, headers: HeaderMap, RawQuery(raw): RawQuery, Query(q): Query<AudioQuery>) -> ApiResult<Response> {
    if !tokio::task::spawn_blocking(platform::loopback_supported).await.unwrap_or(false) {
        return Err(ApiError::unsupported("PC sound streaming"));
    }
    let who = caller_name(&ctx, &headers, raw.as_deref(), q.client.as_deref());
    let (rate, channels) = (pick_rate(q.rate), pick_channels(q.channels));
    Ok(ws.on_upgrade(move |socket| async move {
        ctx.timeline().warn("screen", format!("PC sound shared with {who}"));
        let c2 = ctx.clone();
        let (joined, guard) = LOOP.join("loopback", move |cc| capture(c2, rate, channels, cc));
        let pre = joined.info.map(Msg::Info);
        let out = futures::stream::iter(pre).chain(broadcast_stream(joined.rx));
        pump(socket, Box::pin(out), |_| true).await;
        guard.release();
    }))
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("screen_audio", false);
    let c = ctx.clone();
    tokio::task::spawn_blocking(move || c.set_cap("screen_audio", platform::loopback_supported()));
}

pub fn routes() -> ModRouter {
    Router::new().route("/stream/audio", get(ws_audio))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(conv: &mut Conv, data: &[f32]) -> Vec<Vec<u8>> {
        let mut chunks = Vec::new();
        conv.feed(data, |c| chunks.push(c));
        chunks
    }

    fn i16s(b: &[u8]) -> Vec<i16> {
        b.as_chunks::<2>().0.iter().map(|c| i16::from_le_bytes(*c)).collect()
    }

    #[test]
    fn query_defaults() {
        assert_eq!(pick_rate(None), 24_000);
        assert_eq!(pick_rate(Some(12_345)), 24_000);
        assert_eq!(pick_rate(Some(48_000)), 48_000);
        assert_eq!(pick_channels(None), 2);
        assert_eq!(pick_channels(Some(1)), 1);
        assert_eq!(pick_channels(Some(6)), 2);
    }

    #[test]
    fn stereo_passthrough_chunks_40ms() {
        // 48 kHz stereo → 48 kHz stereo: 1920 frames per 40 ms chunk = 7680 bytes.
        let mut c = Conv::new(48_000, 2, 48_000, 2);
        let mut data = Vec::new();
        for _ in 0..2000 {
            data.extend([0.5f32, -0.5]);
        }
        let chunks = run(&mut c, &data);
        assert_eq!(chunks.len(), 1);
        assert_eq!(chunks[0].len(), 7680);
        let s = i16s(&chunks[0]);
        // Skip the first frame (resampler starts from a zero "previous" sample).
        assert_eq!(s[2], 16383);
        assert_eq!(s[3], -16383);
        assert!(c.take_peak() >= 0.5);
        assert_eq!(c.take_peak(), 0.0);
    }

    #[test]
    fn downmix_to_mono_and_downsample() {
        // 48 kHz stereo (L=0.4, R=0.2) → 24 kHz mono ≈ 0.3 once the low-pass settles.
        let mut c = Conv::new(48_000, 2, 24_000, 1);
        let mut data = Vec::new();
        for _ in 0..4800 {
            data.extend([0.4f32, 0.2]);
        }
        let chunks = run(&mut c, &data);
        // 100 ms in → 2 full 40 ms chunks of 960 mono samples.
        assert_eq!(chunks.len(), 2);
        assert!(chunks.iter().all(|b| b.len() == 1920));
        let last = *i16s(&chunks[1]).last().unwrap();
        assert!((last as f32 / 32767.0 - 0.3).abs() < 0.01, "{last}");
    }

    #[test]
    fn surround_folds_centre() {
        let c = Conv::new(48_000, 6, 48_000, 2);
        let (l, r) = c.stereo(&[0.0, 0.0, 1.0, 1.0, 0.0, 0.0]);
        // centre at -3 dB into both sides, normalised by 1 + 2·√½ (5.1 has surrounds too)
        assert!((l - std::f32::consts::FRAC_1_SQRT_2 / (1.0 + std::f32::consts::SQRT_2)).abs() < 1e-6, "{l}");
        assert!((l - r).abs() < 1e-6);
        let m = Conv::new(48_000, 1, 48_000, 2);
        assert_eq!(m.stereo(&[0.25]), (0.25, 0.25));
    }
}
