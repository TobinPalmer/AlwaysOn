# AI in AlwaysOn (`ao-ai`)

AlwaysOn's primary provider uses the **official Antigravity CLI (`agy`)** and its signed-in
subscription through its documented `stream-json` print mode. Every model `agy models` lists
(Gemini 4 Carbon/Neon/Hydrogen/Argon, Gemini 3.8 Flash, Claude Opus/Sonnet 5.5, …) can be chosen
per feature or per request.

On Windows the agent runs `agy` through WSL. On Linux and macOS it runs natively.
The `ai` capability requires AI to be enabled and either `agy` to be installed or a Purdue or OpenAI key to be configured.

## Purdue GenAI Studio backup

Place the Purdue API key in `ai/purdue.key` inside the agent's data folder, as plain text with no
quotes or variable name. The defaults are `%LOCALAPPDATA%\AlwaysOn` on Windows,
`~/Library/Application Support/AlwaysOn` on macOS and `~/.local/share/alwayson` on Linux.
`ALWAYSON_HOME` overrides the folder. Restrict the file to your agent's user account
(`chmod 600` on macOS or Linux).

On that computer's **Settings → Assistant & Privacy** page, turn on **Purdue GenAI Studio** under
**Backup Model Provider**. The agent sends the request to Purdue's hosted `qwen3.8:27b` model
when Antigravity is unavailable, its usage check fails, the selected model is out of quota, or
a request fails before streaming a reply. The usage check runs in the background on agent startup
and when the app opens. An early reply failure routes that model to Purdue for up to one minute,
and AlwaysOn refreshes cached usage as it ages. AlwaysOn keeps your
selected default and shows which model answered. Requests can contain selected images, computer
context and conversation history.
The backup also applies to enabled background features. Enabling it is per computer, and the
agent reads the key from disk for each backup request.

## Explicit provider selection

Assistant & Privacy lists configured providers together. Selecting Purdue sends that request
directly to Purdue GenAI Studio. Selecting an OpenAI model sends it directly to OpenAI. OpenAI
models become available after placing an API key in `ai/openai.key` inside the agent data folder.
The supported choices are GPT-4.1, GPT-4.1 mini and o4-mini. Gemini and Claude remain available
through Antigravity.

## Features

| Feature | Endpoint | Default model | Output |
|---|---|---|---|
| Assistant chat (threads, image/screen/camera attachments) | `POST /ai/chat` | chat | SSE + action proposals |
| Command bar ("turn fans to silent and pause mining") | `POST /ai/command` | fast + `--json-schema` | JSON; non-dangerous actions auto-run when `execute:true` |
| "Explain this" on any card | `POST /ai/ask` | chat | SSE |
| PC briefing (every 30 min while a client is connected + daily morning) | `GET /ai/briefing`, `POST /ai/briefing/refresh`, topic `ai.briefing` | fast | JSON |
| Vision (screen / camera / uploaded image) | `POST /ai/vision` | vision (= chat) | SSE |
| Fan-curve designer | `POST /ai/fan-curve` | chat | validated 8-point curves + proposal for `perf.set_fan_curve` |
| Automation drafting | `POST /ai/automation` | chat | draft JSON (schema below) + proposal for `automations.create` |
| Anomaly watcher | background, `GET/POST /ai/anomalies` | fast | `alert` + timeline entry |
| Daily digest of the timeline | `POST /ai/summarize-timeline` | fast | SSE |
| Process insight ("what is this, safe to kill?") | `POST /ai/process-insight` | chat | SSE |
| Log doctor (failed upgrades, miner errors) | `POST /ai/log-doctor` | chat | SSE |
| Actions for automations/shortcuts | `ai.ask {question, topic?, data?}` → `{text, model}`, `ai.briefing.refresh` | fast | JSON |

Defaults: `chat_model = gemini-3.8-flash-medium`, `fast_model = gemini-3.8-flash-low`, both
changeable at runtime with `PUT /ai/settings` (also `effort`, warm pool size, briefing schedule,
anomaly watcher on/off + hourly limit). Any request may pass `model` to override.

## How it acts on the PC: proposals only

The model never executes anything itself. It may end an answer with a fenced block

````
```actions
[{"action":"perf.set_mode","args":{"mode":"silent"},"reason":"quieter fans"}]
```
````

(the command bar returns the same list via JSON schema). `ao-ai` parses it robustly (fences, bare
JSON, objects-or-arrays), drops unknown ids and `ai.*`, and stores each item as a **proposal**
(`proposal_id`, title, args, `dangerous` from the action registry, status). The block is hidden
from the streamed text. Proposals run only via `POST /ai/actions/confirm {proposal_id}` (once; TTL
1 h), except: `/ai/command` with `execute:true` runs **non-dangerous** proposals immediately.
Dangerous actions (shutdown, kill process, close window, …) are **always** returned for
confirmation. Every executed proposal is logged to the timeline ("AI action: …").

## Sandboxing agy

`agy` is a coding agent with tools; we want a pure LLM. Layers:

1. **Permission deny-list** passed inline with `--settings`: `command(*)` (shell), `write_file(*)`,
   `read_url(*)`, `execute_url(*)`, `mcp(*)`, and `read_file` of `/home /root /etc /mnt /Users
   /Volumes /var /usr /opt /srv /proc /sys /dev /boot /run /snap /media /Library /System`. Verified:
   shell and writes are denied, reading `~/.bashrc` is denied. (Headless print mode also auto-denies
   shell on its own.)
2. **Empty scratch cwd** (`[ai].workdir`, default `/tmp/alwayson-ai`, outside any repo so no
   GEMINI.md/AGENTS.md rules get loaded). Attachments live in `<workdir>/att/` and are deleted after
   an hour.
3. **Tool kill switch**: the runner watches `step_update` tool events; anything other than
   read/view/list/search/grep (+ agy's internal `update_steps`/`finish`/`wait`) kills the session
   and fails the request.
4. **Preamble**: "answer from the data in the request, do not use tools except opening an attached
   image path, act only by proposing AlwaysOn actions". `--disable-slash-commands` is set.

Caveat: `search_web` could not be disabled through permissions (`search_web(*)` is ignored by agy).
The preamble forbids it and it is harmless (read-only), but the model *can* in principle run a web
search; the query would go to Google.

## Runner & warm pool

* One persistent `agy --input-format stream-json --output-format stream-json --model M [--effort E]
  [--json-schema S] -p=` process per session; requests are written as NDJSON user messages, text
  deltas stream back as `step_update.text_delta`, the turn ends at `result`.
* Pool key = model + schema + effort. Sessions are reused for independent requests (each request is
  prefixed with a "new independent request" marker; chat sends its own history), and **recycled**
  after `max_turns_per_session` (6) turns, `max_session_tokens` (60k input tokens), `max_session_age_s`
  (30 min), any error, or a blocked tool. Idle sessions die after `idle_timeout_s` (10 min).
* **Warm pool**: keys used within `warm_keepalive_min` (30 min) keep `warm_per_model` (1) primed idle
  session(s) (max 3 keys). `GET /ai/status` marks the default chat/fast models as in use, so opening
  any AI screen pre-warms them; `POST /ai/warm {model}` warms a specific model.
* Limits: `max_processes` (4) concurrent agy processes (idle ones are evicted LRU when a different
  model needs a slot), queueing with `queue_timeout_s` (60 s), per-turn `turn_timeout_s` (120 s),
  cancellation (client disconnect or `POST /ai/cancel {request_id}`) — a cancelled turn is drained
  in the background and the session reused. A warm session that died before output is retried once
  cold. Per-model stats (calls, errors, cold starts, tokens, avg latency/first token) and the last
  calls are in `GET /ai/status`.
* `agy models` (~5–15 s) is cached 1 h; `agy usage` (quota) 5 min.

### Measured latency (this WSL box, heavily loaded by parallel cargo builds)

| Request | Cold (new process) | Warm session |
|---|---|---|
| Command bar, flash-low + JSON schema | 9.9 s | **1.9–2.0 s** |
| Chat, flash-medium (~640 thinking tokens) | 15.6 s (first token 14.7 s) | **3.4 s** |
| Vision: screenshot via action → read_file, flash-medium | — | 5.4 s |
| Chat with uploaded image, flash-medium | — | 4.1 s |
| Probe: bare flash-low turn | 7–8 s (process start ≈5–6 s) | 1.6–3 s |
| One-shot `agy -p` (for reference; not used) | ≈25 s | — |

Each session starts at ≈8–9k input tokens (agy's own system prompt + our preamble); context grows
with every turn (cache reads), hence the recycling rules.

## Privacy: what leaves the machine

Nothing is sent unless an AI feature runs. When it does, the prompt goes through `agy` to the
model provider of the selected model (Google for Gemini, Anthropic via Google for Claude) under the
user's enterprise terms. Depending on the feature the prompt contains:

* **PC digest** (chat, command, ask, briefing, anomalies, fan curve): CPU/GPU/RAM/disk usage and
  temperatures, fans, perf mode, battery, network (interface names, SSID, public IP if published),
  miner status & earnings, package update names, now-playing media title/artist, weather, upcoming
  calendar events, focused window title / open apps, top processes, the last ~20 timeline titles,
  and the list of available actions. Capped at ~6–8k characters.
* What the user typed, plus earlier messages of the same thread (last 12).
* **Images** only when explicitly attached: uploaded photos, a screenshot (`screen` attachment /
  vision), a webcam frame (`camera`). Each screen/camera capture is logged to the timeline.
* Explain/log-doctor/process features: the card data, log lines (last 150 lines / 9k chars) or the
  process' name, path, command line and resource usage that the user asked about.
* **Background traffic** (can be turned off): the briefing (every `briefing_interval_min` = 30 min
  *only while a client is connected*, plus once at `briefing_morning` = 07:30) and anomaly
  explanations (only when local heuristics flag something, max `anomaly_max_per_hour` = 3/h).
  Disable with `PUT /ai/settings {"briefing_interval_min":0,"briefing_morning":"","anomalies_enabled":false}`
  or turn AI off entirely with `[ai] enabled = false`.

Stored locally: chat threads (`<data>/ai/threads/*.json`), last briefing (`<data>/ai/briefing.json`),
settings in `config.toml` `[ai]`. Attachments are temporary files in the agy workdir.

## Anomaly heuristics

Every `anomaly_interval_s` (300 s): CPU ≥ 92 °C or +18 °C jump; CPU ≥ 88 % for two samples; GPU ≥ 86 °C
or +18 °C jump; RAM ≥ 93 %; disk (≥ 4 GB) ≥ 96 %; battery discharging ≥ 45 W or ≤ 8 %; miner hashrate
−40 % vs previous sample, rejected shares ≥ 8 % and rising, miner state `error`; a non-miner process
≥ 60 % CPU (if a `processes` topic exists). Each flag key is explained at most once per hour; the
fast model gets the flags + a small digest and writes 2–3 sentences → `alert`
`{level:"warning", title, body, source:"ai"}` + timeline entry (source `ai`).

## Contracts with other modules

* **Screenshots / camera**: `ao-ai` calls the first registered of `screen.screenshot` /
  `screen.capture` / `screen.snapshot` (and `camera.snapshot` / `camera.capture` / `camera.photo`)
  with `{format:"jpeg", max_width:1600, quality:80}`. The result may be a base64 string / data URL
  under `image`, `data_base64`, `jpeg_base64`, `image_base64`, `base64`, `data`, `data_url` (or nested
  in `result`), or a host file path under `path`/`file`. ao-desktop's `screen.screenshot` →
  `{image: data URL}` works. **There is no `camera.snapshot` action yet** — camera attachments
  return "camera capture is not available" until one is registered.
* **Fan curves**: proposal for `perf.set_fan_curve` with args
  `{cpu: [[temp_c, fan_pct] × 8], gpu: [[temp_c, fan_pct] × 8]}` — temperatures strictly increasing
  (20–110), fan % non-decreasing 0–100, ≥ 60 % at the top point (validated server-side). Without the
  action the curves are still returned (`proposal: null`).
* **Automations**: drafts follow this schema (ao-extras' engine should accept it; the proposal targets
  the first registered of `automations.create` / `automation.create` / `automations.add`, args = draft):

```json
{"name": "string", "enabled": false,
 "trigger": {"kind": "schedule|topic|event", "cron": "m h dom mon dow", "topic": "system",
             "condition": {"path": "gpu.0.temp_c", "op": ">|<|>=|<=|==|!=|contains", "value": 85, "for_s": 60}},
 "conditions": [{"topic": "miner", "path": "state", "op": "==", "value": "running"}],
 "actions": [{"action": "perf.set_mode", "args": {"mode": "silent"}}],
 "cooldown_s": 300, "notify": true}
```

Drafts default to `enabled:false`; unknown actions are removed with a warning, dangerous ones kept
with a warning.

## Testing

`cargo run -p ao-ai --example live` serves the AI routes (no auth) on `127.0.0.1:7799` with a fake
hub snapshot and dummy actions (`perf.set_mode`, `miner.stop/start`, dangerous `power.shutdown`,
`process.kill`; `AO_TEST_IMAGE=<jpg>` registers a fake `screen.screenshot`). Verified live against
agy: status/quota, chat (cold + warm + thread follow-up), proposals + confirm (second confirm →
409), command bar (auto-run of non-dangerous actions, dangerous shutdown returned as proposal),
vision via screenshot action, chat with uploaded image, camera attachment degrading gracefully.
`cargo test -p ao-ai` covers parsing (models/usage output, action blocks, delta filter, curves).
