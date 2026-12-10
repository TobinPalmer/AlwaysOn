//! PC sound: WASAPI loopback capture of the default render endpoint (via cpal, which sets
//! `AUDCLNT_STREAMFLAGS_LOOPBACK` when an input stream is built on an output device).
//! The stream is event-driven: no callbacks arrive while nothing is playing.

use crate::platform::{LoopbackError, LoopbackFormat, LoopbackSink};
use ao_core::{ApiError, ApiResult};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SampleFormat, SizedSample};

fn e<E: std::fmt::Display>(x: E) -> ApiError {
    ApiError::internal(format!("loopback: {x}"))
}

pub fn loopback_supported() -> bool {
    cpal::default_host().default_output_device().is_some()
}

fn build<T>(dev: &cpal::Device, cfg: cpal::StreamConfig, mut sink: LoopbackSink, mut on_err: LoopbackError) -> Result<cpal::Stream, cpal::Error>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let mut buf: Vec<f32> = Vec::new();
    dev.build_input_stream::<T, _, _>(
        cfg,
        move |data: &[T], _| {
            buf.clear();
            buf.extend(data.iter().map(|x| f32::from_sample(*x)));
            sink(&buf);
        },
        move |err| on_err(err.to_string()),
        None,
    )
}

/// Open loopback capture. The returned handle owns the cpal stream (not `Send`: keep it on
/// the opening thread and drop it there to stop).
pub fn loopback_open(sink: LoopbackSink, on_err: LoopbackError) -> ApiResult<(Box<dyn std::any::Any>, LoopbackFormat)> {
    let host = cpal::default_host();
    let dev = host.default_output_device().ok_or_else(|| ApiError::unsupported("no audio output device"))?;
    let device = dev.description().map(|x| x.name().to_string()).unwrap_or_else(|_| "default output".into());
    let sc = dev.default_output_config().map_err(e)?;
    let fmt = LoopbackFormat { rate: sc.sample_rate(), channels: sc.channels().max(1), device };
    let cfg = sc.config();
    let stream = match sc.sample_format() {
        SampleFormat::F32 => build::<f32>(&dev, cfg, sink, on_err),
        SampleFormat::I16 => build::<i16>(&dev, cfg, sink, on_err),
        SampleFormat::I32 => build::<i32>(&dev, cfg, sink, on_err),
        SampleFormat::U16 => build::<u16>(&dev, cfg, sink, on_err),
        SampleFormat::U8 => build::<u8>(&dev, cfg, sink, on_err),
        SampleFormat::I8 => build::<i8>(&dev, cfg, sink, on_err),
        SampleFormat::F64 => build::<f64>(&dev, cfg, sink, on_err),
        f => return Err(ApiError::unsupported(format!("loopback sample format {f:?}"))),
    }
    .map_err(e)?;
    stream.play().map_err(e)?;
    Ok((Box::new(stream), fmt))
}
