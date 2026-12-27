//! OpenAI chat completions through the user-provided OpenAI API key.
use base64::{engine::general_purpose::STANDARD, Engine};
use futures::TryStreamExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::mpsc;
use tokio_util::io::StreamReader;
use tokio_util::sync::CancellationToken;

use crate::runner::{TurnResult, TurnSpec, Usage};

const ENDPOINT: &str = "https://api.openai.com/v1/chat/completions";
pub const MODELS: &[(&str, &str)] = &[("gpt-4.1", "OpenAI · GPT-4.1"), ("gpt-4.1-mini", "OpenAI · GPT-4.1 mini"), ("o4-mini", "OpenAI · o4-mini")];

pub struct OpenAi {
    key_path: PathBuf,
    client: reqwest::Client,
}

impl OpenAi {
    pub fn new(key_path: PathBuf) -> Self {
        Self {
            key_path,
            client: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("build OpenAI HTTPS client"),
        }
    }

    pub fn configured(&self) -> bool {
        self.key_path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() > 0)
    }

    pub async fn run(
        &self,
        spec: &TurnSpec,
        deltas: Option<&mpsc::Sender<String>>,
        cancel: &CancellationToken,
        timeout: Duration,
        started: Instant,
    ) -> Result<TurnResult, String> {
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err("cancelled".into()),
            result = tokio::time::timeout(timeout, self.complete(spec, deltas, started)) => {
                result.map_err(|_| "OpenAI timed out".to_string())?
            }
        }
    }

    async fn complete(
        &self,
        spec: &TurnSpec,
        deltas: Option<&mpsc::Sender<String>>,
        started: Instant,
    ) -> Result<TurnResult, String> {
        let key = tokio::fs::read_to_string(&self.key_path)
            .await
            .map_err(|_| "OpenAI API key could not be read")?;
        let key = key.trim();
        if key.is_empty() {
            return Err("OpenAI API key is empty".into());
        }
        let mut content = vec![json!({"type": "text", "text": spec.input.text})];
        for image in &spec.input.images {
            let url = format!(
                "data:{};base64,{}",
                image.media_type,
                STANDARD.encode(&image.bytes)
            );
            content.push(json!({"type": "text", "text": image.label}));
            content.push(json!({"type": "image_url", "image_url": {"url": url}}));
        }
        let mut body = json!({
            "model": spec.model.strip_prefix("openai:").unwrap_or("gpt-4.1"),
            "stream": true,
            "stream_options": {"include_usage": true},
            "messages": [
                {"role": "system", "content": crate::prompts::PREAMBLE},
                {"role": "user", "content": content},
            ],
        });
        if let Some(schema) = spec.schema {
            let definition: Value = serde_json::from_str(schema.json)
                .map_err(|_| "Invalid Assistant response schema")?;
            body["response_format"] = json!({
                "type": "json_schema",
                "json_schema": {"name": schema.name, "schema": definition},
            });
        }
        let response = self
            .client
            .post(ENDPOINT)
            .bearer_auth(key)
            .json(&body)
            .send()
            .await
            .map_err(|_| "Could not reach OpenAI")?;
        if !response.status().is_success() {
            return Err(format!(
                "OpenAI returned HTTP {}",
                response.status().as_u16()
            ));
        }

        let stream = response.bytes_stream().map_err(std::io::Error::other);
        let mut lines = BufReader::new(StreamReader::new(stream)).lines();
        let mut text = String::new();
        let mut usage = Usage::default();
        let mut first_delta_ms = None;
        let mut finished = false;
        while let Some(line) = lines
            .next_line()
            .await
            .map_err(|_| "OpenAI response was interrupted")?
        {
            let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if data == "[DONE]" {
                finished = true;
                break;
            }
            let chunk: Value =
                serde_json::from_str(data).map_err(|_| "OpenAI returned an invalid response")?;
            if chunk.get("error").is_some() {
                return Err("OpenAI could not complete this request".into());
            }
            let choice = &chunk["choices"][0];
            if let Some(delta) = choice["delta"]["content"]
                .as_str()
                .filter(|s| !s.is_empty())
            {
                first_delta_ms.get_or_insert_with(|| started.elapsed().as_millis() as u64);
                text.push_str(delta);
                if let Some(tx) = deltas {
                    tx.send(delta.to_string()).await.map_err(|_| "cancelled")?;
                }
            }
            if let Some(stats) = chunk.get("usage").filter(|v| v.is_object()) {
                usage.input_tokens = stats["prompt_tokens"].as_u64().unwrap_or_default();
                usage.output_tokens = stats["completion_tokens"].as_u64().unwrap_or_default();
                usage.thinking_tokens = stats["completion_tokens_details"]["reasoning_tokens"]
                    .as_u64()
                    .unwrap_or_default();
            }
            finished |= choice["finish_reason"].as_str().is_some();
        }
        if !finished {
            return Err("OpenAI response was interrupted".into());
        }
        let text = text.trim().to_string();
        if text.is_empty() {
            return Err("OpenAI returned an empty reply".into());
        }
        Ok(TurnResult {
            structured: spec
                .schema
                .and_then(|_| crate::protocol::extract_json(&text)),
            text,
            model: format!("OpenAI · {}", spec.model.strip_prefix("openai:").unwrap_or("gpt-4.1")),
            usage,
            latency_ms: started.elapsed().as_millis() as u64,
            first_delta_ms,
            warm: false,
            tools: vec![],
        })
    }
}
