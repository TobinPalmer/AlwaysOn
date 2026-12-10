//! Server-sent events plumbing shared by every streaming endpoint.
//!
//! Events: `meta` {request_id, model, …} → `step` {id, label, state}* → `delta` {text}* →
//! `actions` [Proposal]? → `memory` MemoryItem* → `done` {…} or `error` {error}.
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

use crate::hints::{split_meta, MetaBlock};
use crate::memory::MemoryItem;
use crate::protocol::{split_actions, DeltaFilter, Proposal};
use crate::runner::{TurnResult, TurnSpec};
use crate::Ai;

pub type Tx = mpsc::Sender<(&'static str, Value)>;

/// Boxed job preparation (`stream`'s `prep`).
type Prep = Box<dyn FnOnce(Arc<Ai>) -> BoxFuture<'static, Result<Job, String>> + Send>;

pub struct Finished {
    pub result: TurnResult,
    /// Text without the actions / meta blocks.
    pub text: String,
    pub proposals: Vec<Proposal>,
    /// Parsed ```meta block (follow-ups, memory ids, facts to remember).
    pub meta: MetaBlock,
    /// Memories saved this turn (`Job::memory` only; already sent as `memory` events).
    #[allow(dead_code)]
    pub memories_saved: Vec<MemoryItem>,
    /// `(id, text)` of the memories the model said it used (`Job::memory` only).
    pub memories_used: Vec<(String, String)>,
}

pub type OnDone = Box<dyn FnOnce(Result<&Finished, &str>) -> Option<Value> + Send>;

/// Runs after the `meta` event and returns the final prompt; may send live `step` events.
pub type Gather = Box<dyn FnOnce(Tx) -> BoxFuture<'static, Result<String, String>> + Send>;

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
    /// Builds the prompt after `meta` was sent (`spec.prompt` is replaced by its result).
    pub gather: Option<Gather>,
    /// Honour the ```meta block's memory lines: save `remember:` facts (emitting `memory`
    /// events, tagged with `meta.thread_id`) and resolve `used:` ids.
    pub memory: bool,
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
    let prep: Prep = Box::new(move |a| Box::pin(prep(a)));
    let (tx, rx) = mpsc::channel::<(&'static str, Value)>(256);
    tokio::spawn(run_stream(ai, prep, tx));
    response(rx)
}

async fn run_stream(ai: Arc<Ai>, prep: Prep, tx: Tx) {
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
    let thread_id = job.meta.get("thread_id").and_then(Value::as_str).map(str::to_string);
    let _ = tx.send(("meta", meta)).await;

    let mut spec = job.spec;
    let on_done = job.on_done;
    if let Some(gather) = job.gather {
        match gather(tx.clone()).await {
            Ok(prompt) => spec.prompt = prompt,
            Err(e) => {
                if let Some(f) = on_done {
                    f(Err(&e));
                }
                let _ = tx.send(("error", json!({"error": e, "request_id": request_id}))).await;
                watcher.abort();
                ai.cancels.lock().remove(&request_id);
                return;
            }
        }
    }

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
    let r = ai.runner.run(spec, Some(dtx), cancel.clone()).await;
    let _ = fwd.await;
    match r {
        Ok(result) => {
            let (text, meta_block) = split_meta(&result.text);
            let (text, mut items) = split_actions(&text);
            if job.propose {
                crate::protocol::add_click_bounds(&ai.ctx, &mut items).await;
            }
            let proposals = if job.propose { ai.proposals.create(&ai.ctx, job.source, items) } else { vec![] };
            if !proposals.is_empty() {
                let _ = tx.send(("actions", json!(proposals))).await;
            }
            let (mut saved, mut used) = (Vec::new(), Vec::new());
            if job.memory {
                for fact in &meta_block.remember {
                    if let Some(m) = ai.memory.add_ai(fact, thread_id.as_deref()) {
                        ai.ctx.timeline().info("ai", format!("AI remembered: {}", m.text));
                        let _ = tx.send(("memory", json!(m))).await;
                        saved.push(m);
                    }
                }
                used = ai.memory.lookup(&meta_block.used);
            }
            let fin = Finished { result, text, proposals, meta: meta_block, memories_saved: saved, memories_used: used };
            let extra = on_done.and_then(|f| f(Ok(&fin)));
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
            if let Some(f) = on_done {
                f(Err(&e));
            }
            let _ = tx.send(("error", json!({"error": e, "request_id": request_id}))).await;
        }
    }
    watcher.abort();
    ai.cancels.lock().remove(&request_id);
}
