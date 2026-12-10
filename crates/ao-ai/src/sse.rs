//! Server-sent events plumbing shared by every streaming endpoint.
//!
//! Events: `meta` {request_id, model, …} → `delta` {text}* → `actions` [Proposal]? → `done` {…}
//! or `error` {error}.
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use futures::future::BoxFuture;
use futures::StreamExt;
use serde_json::{json, Value};
use std::convert::Infallible;
use std::future::Future;
use std::sync::Arc;
use tokio::sync::mpsc;
use tokio_stream::wrappers::ReceiverStream;
use tokio_util::sync::CancellationToken;

use crate::protocol::{split_actions, DeltaFilter, Proposal};
use crate::runner::{TurnResult, TurnSpec};
use crate::Ai;

pub type Tx = mpsc::Sender<(&'static str, Value)>;

pub struct Finished {
    pub result: TurnResult,
    /// Text without the actions block.
    pub text: String,
    pub proposals: Vec<Proposal>,
}

pub type OnDone = Box<dyn FnOnce(Result<&Finished, &str>) -> Option<Value> + Send>;

/// A prepared generation job.
pub struct Job {
    pub spec: TurnSpec,
    /// Turn ```actions blocks into proposals.
    pub propose: bool,
    pub source: &'static str,
    /// Extra fields merged into the `meta` event.
    pub meta: Value,
    /// Called once with the outcome; may return extra fields merged into `done`.
    pub on_done: Option<OnDone>,
}

pub fn response(rx: mpsc::Receiver<(&'static str, Value)>) -> Response {
    let stream = ReceiverStream::new(rx).map(|(ev, data)| Ok::<Event, Infallible>(Event::default().event(ev).data(data.to_string())));
    let mut r = Sse::new(stream).keep_alive(KeepAlive::default()).into_response();
    r.headers_mut().insert("x-accel-buffering", "no".parse().unwrap());
    r.headers_mut().insert("cache-control", "no-cache".parse().unwrap());
    r
}

/// Run `prep` (may do async work like grabbing a screenshot) then stream the turn.
pub fn stream<F, Fut>(ai: Arc<Ai>, prep: F) -> Response
where
    F: FnOnce(Arc<Ai>) -> Fut + Send + 'static,
    Fut: Future<Output = Result<Job, String>> + Send + 'static,
{
    let prep: Box<dyn FnOnce(Arc<Ai>) -> BoxFuture<'static, Result<Job, String>> + Send> = Box::new(move |a| Box::pin(prep(a)));
    let (tx, rx) = mpsc::channel::<(&'static str, Value)>(256);
    tokio::spawn(run_stream(ai, prep, tx));
    response(rx)
}

async fn run_stream(ai: Arc<Ai>, prep: Box<dyn FnOnce(Arc<Ai>) -> BoxFuture<'static, Result<Job, String>> + Send>, tx: Tx) {
    let request_id = uuid::Uuid::new_v4().to_string();
    let cancel = CancellationToken::new();
    ai.cancels.lock().insert(request_id.clone(), cancel.clone());
    let watcher = {
        let tx = tx.clone();
        let c = cancel.clone();
        tokio::spawn(async move {
            tx.closed().await;
            c.cancel();
        })
    };
    let job = match prep(ai.clone()).await {
        Ok(j) => j,
        Err(e) => {
            let _ = tx.send(("error", json!({"error": e, "request_id": request_id}))).await;
            watcher.abort();
            ai.cancels.lock().remove(&request_id);
            return;
        }
    };
    let mut meta = json!({"request_id": request_id, "model": job.spec.model, "feature": job.spec.feature});
    if let (Some(m), Some(extra)) = (meta.as_object_mut(), job.meta.as_object()) {
        m.extend(extra.clone());
    }
    let _ = tx.send(("meta", meta)).await;

    let (dtx, mut drx) = mpsc::channel::<String>(256);
    let fwd = {
        let tx = tx.clone();
        tokio::spawn(async move {
            let mut f = DeltaFilter::default();
            while let Some(d) = drx.recv().await {
                let out = f.push(&d);
                if !out.is_empty() && tx.send(("delta", json!({"text": out}))).await.is_err() {
                    return;
                }
            }
            let out = f.finish();
            if !out.is_empty() {
                let _ = tx.send(("delta", json!({"text": out}))).await;
            }
        })
    };
    let r = ai.runner.run(job.spec, Some(dtx), cancel.clone()).await;
    let _ = fwd.await;
    match r {
        Ok(result) => {
            let (text, items) = split_actions(&result.text);
            let proposals = if job.propose { ai.proposals.create(&ai.ctx, job.source, items) } else { vec![] };
            if !proposals.is_empty() {
                let _ = tx.send(("actions", json!(proposals))).await;
            }
            let fin = Finished { result, text, proposals };
            let extra = job.on_done.and_then(|f| f(Ok(&fin)));
            let mut done = json!({
                "request_id": request_id,
                "text": fin.text,
                "model": fin.result.model,
                "usage": fin.result.usage,
                "latency_ms": fin.result.latency_ms,
                "first_delta_ms": fin.result.first_delta_ms,
                "warm": fin.result.warm,
                "actions": fin.proposals,
            });
            if let (Some(m), Some(Value::Object(e))) = (done.as_object_mut(), extra) {
                m.extend(e);
            }
            let _ = tx.send(("done", done)).await;
        }
        Err(e) => {
            if let Some(f) = job.on_done {
                f(Err(&e));
            }
            let _ = tx.send(("error", json!({"error": e, "request_id": request_id}))).await;
        }
    }
    watcher.abort();
    ai.cancels.lock().remove(&request_id);
}
