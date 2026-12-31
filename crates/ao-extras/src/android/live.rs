//! The emulator's authenticated local gRPC API, proxied over the paired phone's
//! WebSocket. Only the fields we use from SDK lib/emulator_controller.proto.
use super::{find_instance, instance_activity, matches_avd, store, Instance};
use ao_core::{ApiError, ApiResult, Ctx};
use axum::extract::{
    ws::{Message, WebSocket, WebSocketUpgrade},
    Path, State,
};
use axum::response::{IntoResponse, Response};
use futures::{SinkExt, StreamExt};
use jpeg_encoder::{ColorType, Encoder, SamplingFactor};
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tokio::sync::Semaphore;
use tonic::{
    client::Grpc,
    metadata::{Ascii, MetadataValue},
    transport::{Channel, Endpoint},
    Request,
};
use tonic_prost::ProstCodec;

#[derive(Clone, prost::Message)]
struct Format {
    #[prost(int32, tag = "1")]
    format: i32,
    #[prost(uint32, tag = "3")]
    width: u32,
    #[prost(uint32, tag = "4")]
    height: u32,
}
#[derive(Clone, prost::Message)]
struct Frame {
    #[prost(message, optional, tag = "1")]
    format: Option<Format>,
    #[prost(bytes = "bytes", tag = "4")]
    rgb: prost::bytes::Bytes,
}
#[derive(Clone, prost::Message)]
struct Touch {
    #[prost(int32, tag = "1")]
    x: i32,
    #[prost(int32, tag = "2")]
    y: i32,
    #[prost(int32, tag = "3")]
    id: i32,
    #[prost(int32, tag = "4")]
    pressure: i32,
}
#[derive(Clone, prost::Message)]
struct TouchEvent {
    #[prost(message, repeated, tag = "1")]
    touches: Vec<Touch>,
}

#[derive(Clone)]
struct Controller {
    rpc: Grpc<Channel>,
    auth: MetadataValue<Ascii>,
}

fn discovery() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        Some(dirs::cache_dir()?.join("TemporaryItems/avd/running"))
    } else {
        Some(dirs::runtime_dir()?.join("avd/running"))
    }
}

fn credentials(avd: &str, port: u16) -> Option<(u16, MetadataValue<Ascii>)> {
    let entries = std::fs::read_dir(discovery()?).ok()?;
    entries.flatten().find_map(|entry| {
        if !entry.file_type().ok()?.is_file() || entry.path().extension()? != "ini" {
            return None;
        }
        let config = std::fs::read_to_string(entry.path()).ok()?;
        let get = |key: &str| config.lines().find_map(|line| line.strip_prefix(key));
        if get("avd.name=")? != avd || get("port.serial=")?.parse::<u16>().ok()? != port {
            return None;
        }
        let rpc = get("grpc.port=")?.parse().ok()?;
        let token = get("grpc.token=")?.trim();
        if token.is_empty() {
            return None;
        }
        let mut auth = MetadataValue::try_from(format!("Bearer {token}")).ok()?;
        auth.set_sensitive(true);
        Some((rpc, auth))
    })
}

impl Controller {
    async fn connect(avd: &str, port: u16) -> ApiResult<Self> {
        let (rpc, auth) = credentials(avd, port)
            .ok_or_else(|| ApiError::bad("Restart this emulator to enable live control"))?;
        let channel = Endpoint::from_shared(format!("http://127.0.0.1:{rpc}"))
            .map_err(ApiError::internal)?
            .initial_connection_window_size(16 * 1024 * 1024)
            .initial_stream_window_size(12 * 1024 * 1024)
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(3))
            .connect()
            .await
            .map_err(ApiError::internal)?;
        Ok(Self {
            rpc: Grpc::new(channel).max_decoding_message_size(32 * 1024 * 1024),
            auth,
        })
    }

    async fn call<I, O>(&mut self, method: &'static str, body: I) -> ApiResult<O>
    where
        I: prost::Message + Send + 'static,
        O: prost::Message + Default + Send + 'static,
    {
        self.rpc.ready().await.map_err(ApiError::internal)?;
        let mut request = Request::new(body);
        request
            .metadata_mut()
            .insert("authorization", self.auth.clone());
        let path = axum::http::uri::PathAndQuery::from_static(method);
        self.rpc
            .unary(request, path, ProstCodec::default())
            .await
            .map(|r| r.into_inner())
            .map_err(ApiError::internal)
    }

    async fn capture(&mut self, width: u32) -> ApiResult<Frame> {
        self.call(
            "/android.emulation.control.EmulatorController/getScreenshot",
            Format {
                format: 2,
                width,
                height: if width == 0 { 0 } else { 1920 },
            },
        )
        .await
    }

    async fn touch(&mut self, touches: Vec<Touch>) -> ApiResult<()> {
        self.call(
            "/android.emulation.control.EmulatorController/sendTouch",
            TouchEvent { touches },
        )
        .await
    }
}

impl Frame {
    fn size(&self) -> ApiResult<(u16, u16)> {
        let f = self
            .format
            .as_ref()
            .ok_or_else(|| ApiError::bad("Missing frame size"))?;
        if f.width == 0
            || f.height == 0
            || f.width > 8192
            || f.height > 8192
            || (f.width * f.height * 3) as usize != self.rgb.len()
        {
            return Err(ApiError::bad("Invalid RGB frame"));
        }
        Ok((f.width as u16, f.height as u16))
    }
    fn encode(&self, still: bool) -> ApiResult<Vec<u8>> {
        let (width, height) = self.size()?;
        let mut data = Vec::with_capacity(128 * 1024);
        let mut encoder = Encoder::new(&mut data, if still { 98 } else { 84 });
        if still {
            encoder.set_sampling_factor(SamplingFactor::R_4_4_4);
        }
        encoder
            .encode(&self.rgb, width, height, ColorType::Rgb)
            .map_err(ApiError::internal)?;
        Ok(data)
    }
}

#[derive(Deserialize)]
struct Point {
    id: u8,
    x: f64,
    y: f64,
}

// Every message contains all active fingers. Generate explicit lifts for absent
// contacts, including cancellation, lost pointer capture and socket teardown.
#[derive(Default)]
struct Fingers(BTreeMap<u8, Touch>);
impl Fingers {
    fn update(&mut self, points: Vec<Point>, size: (u16, u16)) -> ApiResult<Vec<Touch>> {
        let mut next = BTreeMap::new();
        for p in points {
            if p.id >= 10
                || next.contains_key(&p.id)
                || !(0.0..=1.0).contains(&p.x)
                || !(0.0..=1.0).contains(&p.y)
            {
                return Err(ApiError::bad("Invalid touch"));
            }
            next.insert(
                p.id,
                Touch {
                    x: (p.x * f64::from(size.0 - 1)).round() as i32,
                    y: (p.y * f64::from(size.1 - 1)).round() as i32,
                    id: i32::from(p.id),
                    pressure: 512,
                },
            );
        }
        let mut touches = Vec::new();
        for (&id, old) in &self.0 {
            if !next.contains_key(&id) {
                touches.push(Touch {
                    pressure: 0,
                    ..old.clone()
                });
            }
        }
        touches.extend(next.values().cloned());
        self.0 = next;
        Ok(touches)
    }
}

enum ClientMessage {
    KeepAlive,
    Ack,
    Contacts(Vec<Point>),
}

fn parse_message(text: &str) -> ApiResult<ClientMessage> {
    match text {
        "keepalive" => Ok(ClientMessage::KeepAlive),
        "ack" => Ok(ClientMessage::Ack),
        _ => Ok(ClientMessage::Contacts(serde_json::from_str(text)?)),
    }
}

async fn run(socket: WebSocket, instance: Instance, mut control: Controller) -> ApiResult<()> {
    let (mut tx, mut rx) = socket.split();
    let mut camera = control.clone();
    let mut fingers = Fingers::default();
    let size = camera.capture(0).await?.size()?;
    // Allow the network to overlap decoding without building up stale frames.
    let slots = Semaphore::new(2);
    let video = async {
        let mut previous = None;
        let mut changed = Instant::now();
        let mut sharp = false;
        let mut tick = tokio::time::interval(Duration::from_millis(50));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            let permit = tokio::time::timeout(Duration::from_secs(12), slots.acquire())
                .await
                .map_err(ApiError::internal)?
                .map_err(ApiError::internal)?;
            tick.tick().await;
            instance_activity(&instance.id);
            let mut frame = camera.capture(u32::from(size.0.min(720))).await?;
            let (width, height) = frame.size()?;
            if (width > height) != (size.0 > size.1) {
                return Err(ApiError::bad("Display size changed"));
            }
            if previous.as_ref() == Some(&frame.rgb) {
                if sharp || changed.elapsed() < Duration::from_millis(250) {
                    continue;
                }
                frame = camera.capture(0).await?;
                sharp = true;
            } else {
                changed = Instant::now();
                sharp = false;
                previous = Some(frame.rgb.clone());
            }
            let jpeg = tokio::task::spawn_blocking(move || frame.encode(sharp))
                .await
                .map_err(ApiError::internal)??;
            permit.forget();
            tx.send(Message::Binary(jpeg.into()))
                .await
                .map_err(ApiError::internal)?;
        }
    };
    let input = async {
        while let Ok(Some(Ok(message))) =
            tokio::time::timeout(Duration::from_secs(30), rx.next()).await
        {
            match message {
                Message::Text(t) => match parse_message(&t)? {
                    ClientMessage::KeepAlive => {}
                    ClientMessage::Ack => {
                        if slots.available_permits() < 2 {
                            slots.add_permits(1);
                        }
                    }
                    ClientMessage::Contacts(points) => {
                        let touches = fingers.update(points, size)?;
                        if !touches.is_empty() {
                            super::idle::input(&instance)?;
                            control.touch(touches).await?;
                        }
                    }
                },
                Message::Close(_) => break,
                _ => {}
            }
        }
        Ok(())
    };
    let result = tokio::select! { r = video => r, r = input => r };
    if !fingers.0.is_empty() {
        let _ = control.touch(fingers.update(vec![], size)?).await;
    }
    result
}

pub(super) async fn stream(
    State(ctx): State<Ctx>,
    Path(id): Path<String>,
    ws: WebSocketUpgrade,
) -> ApiResult<Response> {
    let instance = find_instance(&store(&ctx), &id)?;
    let device = instance.clone();
    if !tokio::task::spawn_blocking(move || matches_avd(&device))
        .await
        .map_err(ApiError::internal)?
    {
        return Err(ApiError::Conflict("Device disconnected".into()));
    }
    let control = Controller::connect(&instance.avd, instance.port).await?;
    Ok(ws
        .max_message_size(2048)
        .on_upgrade(move |socket| async move {
            if let Err(e) = run(socket, instance, control).await {
                tracing::debug!("Android session ended: {e}");
            }
        })
        .into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn point(id: u8, x: f64) -> Point {
        Point { id, x, y: 1.0 }
    }

    #[test]
    fn acknowledgements_and_keepalives_are_not_touch_messages() {
        assert!(matches!(parse_message("ack"), Ok(ClientMessage::Ack)));
        assert!(matches!(
            parse_message("keepalive"),
            Ok(ClientMessage::KeepAlive)
        ));
        assert!(matches!(parse_message("[]"), Ok(ClientMessage::Contacts(p)) if p.is_empty()));
        assert!(parse_message("unrecognized").is_err());
    }

    #[test]
    fn pinch_and_cancel_release_each_slot_at_native_coordinates() {
        let mut fingers = Fingers::default();
        let size = (1080, 1920);
        let points = fingers
            .update(vec![point(1, 0.25), point(0, 1.0)], size)
            .unwrap();
        assert_eq!((points[0].x, points[0].y), (1079, 1919));
        assert_eq!(points[1].x, 270);
        let points = fingers.update(vec![point(1, 0.5)], size).unwrap();
        assert_eq!((points[0].id, points[0].pressure), (0, 0));
        assert_eq!(points[1].pressure, 512);
        assert!(fingers.update(vec![point(10, 0.1)], size).is_err());
        assert!(fingers.update(vec![point(0, -0.1)], size).is_err());
        let cancel = fingers.update(vec![], size).unwrap();
        assert_eq!((cancel[0].id, cancel[0].pressure), (1, 0));
        assert!(fingers.0.is_empty());
    }

    #[tokio::test]
    #[ignore = "requires a running test emulator with authenticated gRPC"]
    async fn measure_emulator() {
        let mut rpc = Controller::connect(
            &std::env::var("TEST_AVD").unwrap(),
            std::env::var("TEST_PORT").unwrap().parse().unwrap(),
        )
        .await
        .unwrap();
        rpc.touch(vec![]).await.unwrap();
        eprintln!("Motion size {:?}", rpc.capture(720).await.unwrap().size());
        let start = Instant::now();
        for n in 0..30 {
            let frame = rpc.capture(if n == 29 { 0 } else { 720 }).await.unwrap();
            let bytes = frame.encode(n == 29).unwrap();
            if n == 29 {
                eprintln!(
                    "{:?}, 30 frames in {:?}, {} bytes still",
                    frame.size(),
                    start.elapsed(),
                    bytes.len()
                );
                if let Ok(path) = std::env::var("TEST_FRAME") {
                    std::fs::write(path, bytes).unwrap();
                }
            }
        }
    }
}
