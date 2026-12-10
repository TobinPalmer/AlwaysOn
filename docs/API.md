# AlwaysOn API contract

Base: `http(s)://<host>:7777/api/v1`. All routes except `/health` and `/pair/*` need auth
(`Authorization: Bearer <token>`, cookie `ao_token`, or `?token=` for WebSockets / `<img>`).

Errors: `{ "error": "message", "code": "bad_request|not_found|unsupported|conflict|unauthorized|internal" }`.
`unsupported` (HTTP 501) means "this platform / machine can't do it" — the UI hides or disables the feature.

## Core

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{ok, name, version}` (public) |
| POST | `/pair/request` | `{device}` → `{request_id}`; PC shows a toast with a 6-digit code |
| POST | `/pair/confirm` | `{code, device, request_id?}` → `{token, device_id}` + cookie |
| GET | `/auth/me` · POST `/auth/logout` | |
| GET | `/devices` · DELETE `/devices/{id}` | paired phones |
| GET | `/info` | `{name, os, version, caps: {<cap>: bool}, wsl, started_ms}` |
| GET | `/snapshot` | latest value of every hub topic `{topic: data}` |
| GET | `/timeline?limit=` | `[{id, ts, level, source, title, body?}]` |
| GET | `/actions` · POST `/actions/{id}` | registry; body = args JSON → `{ok, result}` |
| WS | `/ws` | see below |

### WebSocket `/ws`
Client → `{"op":"sub","topics":["system","miner","packages.*"]}` / `unsub` / `ping`.
Server → `{"t": topic, "d": data, "ts": ms}`. On subscribe the cached latest value is sent immediately.

### Capabilities (`caps`)
Modules call `ctx.set_cap(name, bool)` on start. Names in use:
`system, gpu, battery, fans, perf, fan_curves, charge_limit, gpu_mode, processes, power, files, network, speedtest,
media, audio, brightness, clipboard, notify, tts, screen, screen_stream, camera, mic, talkback, input, windows, apps,
miner, packages, ai, weather, calendar, usage, vpn, airpods, automations, shortcuts, shell, glazewm`.

## Hub topics

| Topic | Shape (abridged) | Cadence |
|---|---|---|
| `system` | `{cpu:{usage,per_core[],freq_mhz,name,cores,threads,temp_c?}, mem:{used,total,swap_used,swap_total}, gpu:[{name,usage,mem_used,mem_total,temp_c,power_w,power_limit_w,fan_pct,clock_mhz}], disks:[{name,mount,used,total,fs}], net:{rx_bps,tx_bps}, battery?:{percent,state,time_to_empty_s,time_to_full_s,power_w,health_pct,cycles,design_wh,full_wh}, fans:[{name,rpm}], uptime_s, process_count, load?}` | 2 s |
| `perf` | `{mode:"silent|balanced|turbo", modes[], charge_limit?, gpu_mode?, curves?}` | on change |
| `network` | `{interfaces:[{name,ipv4[],ipv6[],mac,up,kind}], ssid?, signal?, public_ip?, gateway?, latency_ms?}` | 15 s |
| `network.speedtest` | `{phase:"ping|down|up|done", ping_ms, down_mbps, up_mbps, progress}` | during test |
| `media` | `{title,artist,album,app,playing,position_s,duration_s,artwork_url?,can_*}` | on change |
| `audio` | `{volume (0-1), muted, mic_muted?, devices?}` | on change |
| `display` | `{brightness (0-1)?}` | on change |
| `camera` / `mic` / `screen` | `{active, viewers:[device], since_ms?}` | on change |
| `windows` | `{workspaces?:[...], windows:[{id,title,app,icon?,focused}]}` | 3 s |
| `miner` | `{state, message, coins:[{id,symbol,running,hashrate,hashrate_unit,accepted,rejected,pool,algo}], gpu:{temp_c,power_w,fan_pct,usage}, earnings:{session,today_usd,unpaid,unpaid_usd,price_usd,daily_usd_estimate}, uptime_s, total_mining_seconds, can_start, can_stop, thermal:{...}}` | 3 s |
| `packages` | `{managers:[{id,name,available,checking,updates:[{id,name,current,latest}]}], last_check_ms, job?:{id,manager,status,started_ms}}` | on change |
| `packages.log` | `{job, line, stream}` (emit, not cached) | |
| `weather` · `calendar` · `usage.ai` · `vpn` · `airpods` | per module | |
| `ai.briefing` | `{text, bullets[], generated_ms, model}` | 30 min |
| `alert` | `{level, title, body, source}` (emit) | |
| `timeline` | timeline entry (emit) | |

## Module endpoints

Each crate owns its routes; types for the PWA live in `web/src/lib/types/<module>.ts`.
See the per-module sections appended below by each module's author.

## Desktop (ao-desktop)

Windows implementation (WinRT GSMTC, Core Audio, WMI, GDI, Media Foundation, WASAPI via cpal,
SendInput via enigo). Other OSes return `unsupported` for everything except notify (and
clipboard where a display exists). TS types: `web/src/lib/types/desktop.ts`.

### Endpoints

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/media` | → `MediaState` (same as topic) |
| GET | `/media/artwork` | → image bytes of the current track's thumbnail (404 if none) |
| POST | `/media/{play\|pause\|toggle\|next\|previous\|seek}` | seek: `{position_s}` → `{ok}` |
| GET | `/audio` | → `AudioState` |
| POST | `/audio/volume` | `{value: 0..1}` or `{delta: -1..1}` → `{ok, volume}` |
| POST | `/audio/mute` | `{muted?}` (omit = toggle) → `{ok, muted}` |
| POST | `/audio/mic-mute` | `{muted?}` (omit = toggle) → `{ok, mic_muted}` (default capture device) |
| POST | `/audio/device` | `{id}` → switch default output (IPolicyConfig, undocumented API) |
| GET | `/display` | → `{brightness: 0..1 \| null}` |
| POST | `/display/brightness` | `{value: 0..1}` → `{ok, brightness}` (internal panel only, WMI) |
| GET | `/clipboard` | → `{kind:"text",text,truncated} \| {kind:"image",image:dataURL,width,height} \| {kind:"empty"}` |
| GET | `/clipboard/image` | → PNG |
| POST | `/clipboard` | `{text}` or `{image: base64/data URL (png/jpeg)}` |
| POST | `/notify` | `{title, body}` → desktop toast |
| POST | `/speak` | `{text, rate?: -10..10, voice?}` → TTS (System.Speech), returns immediately |
| POST | `/open-url` | `{url}` (http/https/mailto/tel/spotify/steam/discord/ms-settings/zoommtg/msteams/slack/obsidian) — launched un-elevated via explorer.exe |
| GET | `/apps?refresh=1` | → `{apps:[{id,name,icon_url}]}` (Get-StartApps, cached 10 min) |
| GET | `/apps/icon?id=&size=` | → PNG (shell icon, 16–256 px) |
| POST | `/apps/launch` | `{id}` or `{name}` (fuzzy) → `{ok, app}` |
| GET | `/windows` | → `WindowsState` (same as topic) |
| GET | `/windows/icon?pid=&size=` | → PNG of the process exe icon |
| POST | `/windows/{id}/{focus\|close\|minimize\|maximize\|restore}` | → `{ok}` |
| GET | `/glazewm` | → `{workspaces}` (501 if GlazeWM IPC at ws://127.0.0.1:6123 unreachable) |
| POST | `/glazewm/workspace` | `{name}` → `command focus --workspace <name>` |
| GET | `/screen/monitors` | → `{monitors:[{index,name,x,y,width,height,primary}]}` (index 0 = primary) |
| GET | `/screen/shot?monitor=&scale=&max_width=&quality=` | → JPEG (timeline entry) |
| POST | `/input/text` | `{text}` (≤10 000 chars) → typed on the PC |
| POST | `/input/key` | `{key, modifiers?: ["ctrl","shift","alt","win"]}` |
| POST | `/input` | one `InputMsg` (see below) + optional `monitor` |
| GET | `/camera/devices` | → `{devices:[{index,id,name}]}` |
| GET | `/camera/snapshot?device=&w=&h=` | → JPEG. Opens the camera (LED on), waits ~0.7 s for exposure, grabs one frame, closes. Toasts. |

### Streaming WebSockets

Auth via `?token=`. **Liveness:** the client must send `{"type":"ping"}` (or `ping`) at least every
10 s; the server answers `{"type":"pong"}` and closes the socket after 25 s without any client
message. Text frames are JSON; `{"type":"error","error":"..."}` precedes a server-side close.
Optional `?client=<label>` names the viewer if the token can't be mapped to a paired device name.

| Path | Direction | Format |
|---|---|---|
| `/stream/screen?monitor=&fps=&scale=&max_width=&quality=` | S→C binary JPEG frames | defaults fps 12 (≤30), max_width 1280, quality 60. Text: `{type:"monitor",monitor,monitors}`, `{type:"info",width,height,monitor}` (output size changed), `{type:"status",error\|null}` (e.g. locked/secure desktop). C→S `{type:"config",fps?,scale?,quality?,max_width?,monitor?}`. Unchanged frames are skipped (refresh every 2 s); quality backs off when the client falls behind. Each viewer has its own capture. |
| `/stream/input?monitor=` | C→S JSON `InputMsg` | `{type:"move",x,y}` (0..1 of selected monitor) · `{type:"move_rel",dx,dy}` (px) · `{type:"click",button?,x?,y?,double?}` · `{type:"down"\|"up",button?,x?,y?}` · `{type:"scroll",dx?,dy?}` (notches, +dy = down, fractional ok) · `{type:"key",key,modifiers?,action?:"press"\|"down"\|"up"}` · `{type:"text",text}` · `{type:"monitor",index}`. Buttons: left/right/middle/back/forward. Keys: single chars, enter, tab, esc, backspace, delete, space, arrows (up/down/left/right), home, end, pageup, pagedown, shift, ctrl, alt, win, capslock, f1–f20, insert, printscreen, volumeup/down/mute, playpause, next, prev. Held buttons/keys are released when the socket closes. |
| `/stream/camera?device=&w=&h=&fps=` | S→C binary JPEG | defaults 1280×720 @ 15 fps; `device` = index, id, or name substring (default: first non-IR camera). First text frame `{type:"info",width,height,fps,mode:"mjpeg"\|"raw",device}`. One shared capture; the first viewer's parameters win. |
| `/stream/mic` | S→C binary PCM | s16le mono 16 kHz, 640 samples (40 ms) per frame, default input device. Text `{type:"info",format,sample_rate,channels,chunk_ms,device,device_rate}`. |
| `/stream/talk` | C→S binary PCM | s16le mono 16 kHz from the phone, played on the default output (linear resample, ~150 ms jitter buffer, latency capped ~1 s). One talker at a time (409 otherwise). Server sends `{type:"info",...,device,device_rate}` on open. |

**Privacy (camera / mic / screen):** devices are opened only while ≥1 viewer is connected and are
released within one frame (~50 ms) after the last viewer disconnects or times out. Camera uses
Media Foundation and mic uses WASAPI, so the camera LED and the Windows privacy indicators are on
whenever capture is running. Every new viewer triggers a desktop toast (“Camera in use — Viewed
remotely from <device>”, “Microphone in use”, “Screen is being viewed”, “Remote control
active”). Timeline entries are written for on/off (with duration), and topics `camera`, `mic`
and `screen` list the current viewers.

### Topics

| Topic | Shape | Cadence |
|---|---|---|
| `media` | `{active, title, artist, album, app, app_id, playing, status, position_s, duration_s, position_ts, artwork_url, can_play, can_pause, can_next, can_previous, can_seek}` | on change (1 s poll while clients are connected) |
| `audio` | `{volume, muted, mic_muted, mic_volume, devices:[{id,name,default}], inputs:[…], can_switch}` | on change (1 s poll) |
| `display` | `{brightness: 0..1 \| null}` | on change (20 s poll) |
| `camera` / `mic` / `screen` | `{active, viewers:[name], since_ms, controllers?:[name] (screen), talkback?:[name] (mic)}` | on change |
| `windows` | `{windows:[{id,title,app,exe,pid,focused,minimized,maximized,icon_url}], workspaces:[{name,display_name,focused,displayed,window_count}] \| null, glazewm}` | 3 s while clients are connected (30 s otherwise), on change only |

### Actions

`media.play`, `media.pause`, `media.toggle`, `media.next`, `media.previous`, `media.seek {position_s}`,
`audio.set_volume {value|delta}`, `audio.mute {muted?}`, `audio.mic_mute {muted?}`, `audio.set_device {id|name}`,
`display.set_brightness {value}`, `clipboard.set {text}`, `clipboard.get`, `desktop.notify {title, body}`,
`desktop.speak {text, rate?}`, `desktop.open_url {url}`, `apps.launch {id|name}`, `apps.list`, `windows.list`,
`windows.focus {id|query}`, `windows.close {id}` (danger), `glazewm.focus_workspace {name}`,
`screen.screenshot {monitor?, max_width?}` → `{image: data URL, width, height}`, `input.text {text}`,
`input.key {key, modifiers?}`.

### Caps

`media`, `audio`, `brightness` (true only after a successful WMI read), `clipboard`, `notify`, `tts`,
`apps`, `windows`, `glazewm` (live: GlazeWM IPC reachable), `screen`, `screen_stream`, `input`,
`camera` (≥1 camera found), `mic` / `talkback` (default input / output device exists).

## Miner (`ao-miner`)

Supervises BzMiner (Pearl `prl` on GPU, Ergo `erg` on GPU, Monero `xmr` on CPU via HeroMiners pools).
On Windows BzMiner runs inside WSL (`ao_core::cmd::linux_command`), on Linux natively; macOS reports
`unavailable`. Each coin is its own BzMiner process with its HTTP API on `api_port` (4014/4015/4016),
polled on `api_host` (localhost — WSL mirrored networking). A BzMiner already running on a coin's port
that AlwaysOn did not start is shown with `external: true` and controlled only through its API (never
killed). Behaviour and migration: `docs/MINER.md`. TS types: `web/src/lib/types/miner.ts`.

### Topics

| Topic | Payload | Cadence |
|---|---|---|
| `miner` | `MinerStatus` (below; superset of the summary in "Hub topics") | 3 s; 1 s while starting/stopping/cooling |
| `miner.log` | `{ts, coin, stream: "stdout"\|"stderr", line}` (emit; ANSI stripped, wallets redacted) | per line |
| `alert` | `{level, title, body, source:"miner"}` on failures, thermal stops, payouts | event |

`MinerStatus`:

```jsonc
{
  "state": "mining",            // mining|stopped|paused|starting|stopping|retrying|cooling|failed|unavailable|offline
  "message": "GPU warm — running a reduced duty cycle (level 1)",   // or null
  "coins": [{
    "id": "prl", "symbol": "PRL", "name": "Pearl", "algo": "pearl", "device": "gpu",
    "state": "mining", "running": true, "external": false, "pid": 1234,
    "desired": true, "paused": false, "enabled": true, "wallet_configured": true,
    "hashrate": 28400000.0, "hashrate_unit": "H/s", "hashrate_text": "28.40 MH/s", "display_unit": "MH/s",
    "accepted": 120, "rejected": 0, "stale": 1,
    "pool": "us.pearl.herominers.com", "pool_url": "stratum+tcp://us.pearl.herominers.com:1200",
    "connected": true, "latency_ms": 41, "worker": "alwayson", "api_port": 4014,
    "power_w": 96.0, "temp_c": 71.0, "efficiency": 295833.3, "efficiency_text": "295.8 kH/W",
    "uptime_s": 5400, "restarts": 0, "next_retry_ms": null, "error": null, "hashrate_drop": false,
    "price_usd": 0.31, "est_daily_usd": 0.84,
    "earnings": {"session": 1.2, "today": 2.6, "unpaid": 4.1, "lifetime": 52.0,
                 "session_usd": 0.37, "today_usd": 0.81, "unpaid_usd": 1.27}
  }],
  "gpu": {"name": "NVIDIA GeForce RTX 4070 Laptop GPU", "temp_c": 71, "hotspot_c": null, "power_w": 96,
          "power_limit_w": 115, "fan_pct": 62, "usage": 100, "core_mhz": 2100, "mem_mhz": 8000,
          "vram_used_mib": 3100, "vram_total_mib": 8188, "temp_limit_c": 89},
  "cpu": {"temp_c": 64, "temp_limit_c": 95},
  "power_w": 96.0,              // miner power + extra_watts (null if unknown)
  "earnings": {
    "session": {"prl": 1.2}, "session_usd": 0.37, "today": {"prl": 2.6}, "today_usd": 0.81,
    "unpaid": {"prl": 4.1}, "unpaid_usd": 1.27, "lifetime_usd": 16.1, "price_usd": {"prl": 0.31},
    "daily_usd_estimate": 0.84, "electricity_daily_usd": 0.35, "net_daily_usd": 0.49,
    "electricity_usd_per_kwh": 0.15, "by_coin": {"prl": {"…": "per-coin detail incl. paid, min_payout"}},
    "pool_updated_ms": 1765000000000, "price_updated_ms": 1765000000000, "error": null
  },
  "uptime_s": 5400, "session_started_ms": 1765000000000, "total_mining_seconds": 334082,
  "can_start": false, "can_stop": true,
  "thermal": {"state": "normal", "sensor": "gpu", "level": 0, "temp_c": 71, "reduce_c": 85, "stop_c": 89,
              "until_ms": null, "message": null},   // worst of thermal_gpu / thermal_cpu
  "thermal_gpu": {"…": "same shape"}, "thermal_cpu": {"…": "same shape"},
  "rules": {"enabled": false, "allowed": true, "hold_reason": null, "idle_s": 12, "on_ac": true, "schedule_active": true},
  "binary_ok": true, "updated_ms": 1765000000000
}
```

Earnings: `session`/`today` are deltas of the pool's balance+paid since the session/local day started;
`daily_usd_estimate` = hashrate share of network × block reward × blocks/day × price × (1 − pool fee − dev fee);
`net_daily_usd` subtracts `power_w × 24 h × electricity_usd_per_kwh`. Thermal `state`: `normal` |
`reducing` (pause/run duty cycle, level 1–3) | `cooling` (in the paused half of the duty cycle) | `stopped`
(processes killed after `gpu_stop_c` was exceeded for `sustain_seconds`; resumes after `cooldown_seconds`
below `reduce_c − resume_margin_c`).

### Endpoints

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/miner` | → `MinerStatus` |
| POST | `/miner/start` | `{coins?: ["prl", …]}` (omit = `default_coins`) → `MinerStatus` |
| POST | `/miner/stop` | `{coins?}` (omit = all) → `MinerStatus` |
| POST | `/miner/pause` | `{coins?}` → `MinerStatus` (keeps processes, pauses via BzMiner API) |
| POST | `/miner/resume` | `{coins?}` → `MinerStatus` |
| POST | `/miner/coin/{id}/{start\|stop\|pause\|resume}` | → `MinerStatus` |
| GET | `/miner/history?range=1h\|6h\|24h\|7d\|30d` | → `{range, from_ms, to_ms, step_s, points:[{ts, hashrate:{coin:H/s}, accepted:{coin:n}, gpu_temp_c, cpu_temp_c, power_w, est_daily_usd, net_daily_usd, unpaid_usd, earned:{coin:coins}}]}` (fields omitted when unknown; 30 s points ≤ 24 h, 5 min points beyond; 40 days kept) |
| GET | `/miner/earnings?refresh=1` | → `{coins:[{id, symbol, name, wallet_configured, pool, pool_api, price_usd, network:{hashps, block_seconds, reward, pool_fee, min_payout}, account:{balance, paid, total, hashrate, last_share, shares_good, workers:[{name, hashrate, last_share}], payments:[{ts, tx, amount, fee}]}, balance_usd, paid_usd, total_usd, fetched_ms, error}], price_updated_ms, market_error}` (`refresh=1` re-fetches CoinGecko/HeroMiners now) |
| GET | `/miner/config` | → `MinerConfig` (contains wallet addresses — authenticated clients only) |
| PUT | `/miner/config` | full `MinerConfig` → `{ok, config, restarted:[coin]}` (validated; running coins whose launch args changed are restarted) |
| GET | `/miner/log?lines=200&coin=prl` | → `{lines:[{ts, coin, stream, line}]}` (ring buffer, max 2000) |
| POST | `/miner/import-legacy` | `{force?: bool}` → `{found, coins, fields, mining_seconds, history_points}` — re-run the Python-project import |
| GET | `/miner/compat/status` | → old Python dashboard `/api/status` shape (`state, message, uptime_s, total_mining_seconds, earnings{session,lifetime,unpaid:{prl,usd},…}, gpu{gpu,gpu_c,gpu_w,…}, coins[{ticker,state,hashrate,accepted,rejected,connected}], can_start, can_stop`) for the Zebar widget |
| POST | `/miner/compat/{start\|stop}` | → `{ok, message?}` (never an HTTP error, like the old dashboard) |

Errors: `400` unknown coin / invalid config / miner disabled / no wallet; `409` still booting;
`501 unsupported` on macOS.

### Actions

`miner.start {coins?}` (danger), `miner.stop {coins?}`, `miner.pause {coins?}`, `miner.resume {coins?}` (danger),
`miner.set_coins {coins}` (danger — changes which coins mine; starts/stops accordingly).

### Caps

`miner` — true on Windows (WSL) and Linux.

### Config (`[miner]` in config.toml)

See `MinerConfig` in `web/src/lib/types/miner.ts` and `docs/MINER.md`. Key fields: `enabled`, `bzminer_path`,
`auto_start`, `resume_after_restart`, `default_coins`, `[miner.coins.<id>] wallet/pool/api_port/worker/gpu_intensity/cpu_threads`,
`[miner.thermal]`, `[miner.restart]`, `[miner.rules]` (schedule `windows`, `require_idle`, `require_ac_power`,
`pause_processes`, `gpu_busy_pct`), `electricity_usd_per_kwh`, `extra_watts`, `notify_desktop`,
`on_start_action`/`on_stop_action` (`{id, args}` — run any registered action, e.g. a fan profile).

## AI (`ao-ai`)

Gemini/Claude via the Antigravity CLI (`agy`, enterprise subscription). Design, sandboxing, latency
and privacy: `docs/AI.md`. TS types: `web/src/lib/types/ai.ts`. Every route returns 501
`unsupported` when agy is missing and 409 `conflict` when AI is disabled (`GET /ai/status`,
`/ai/settings`, `/ai/threads*`, `/ai/proposals`, `/ai/briefing`, `/ai/anomalies` still work).

### Streaming (SSE)

`POST` routes marked **SSE** answer `text/event-stream` (read with `fetch` + a stream reader since
they're POSTs). Events, each `data:` is JSON:

| Event | Data |
|---|---|
| `meta` | `{request_id, model, feature, …extra}` (chat: `thread_id, title`; ask: `topic`; vision/log-doctor: `source`; process: `pid, info`; summarize: `hours, entries`) |
| `delta` | `{text}` — Markdown chunk (the trailing ```` ```actions ```` block is filtered out) |
| `actions` | `Proposal[]` — sent before `done` when the model proposed actions |
| `done` | `{request_id, text, model, usage:{input_tokens,output_tokens,thinking_tokens,cache_read_tokens}, latency_ms, first_delta_ms, warm, actions: Proposal[], thread_id?}` |
| `error` | `{error, request_id}` (`"cancelled"` after cancel) |

Closing the connection cancels the generation. Validation errors before streaming starts are
normal JSON errors.

`Proposal = {proposal_id, action, title, args, reason, dangerous, status: "proposed|running|executed|failed|rejected", result?, error?, source, created_ms}`.

### Endpoints

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/ai/status?quota=1&warm=0` | → `{ready, enabled, agy_path, defaults:{chat,fast,vision,features:{<feature>:model}}, effort, warm_sessions, runner:{sessions[],busy,spawning,queued,max_processes,warm_keys[],stats:{<model>:{calls,errors,cold_starts,input_tokens,output_tokens,avg_latency_ms,avg_first_delta_ms}},recent[]}, quota:[{group,model,remaining_pct,reset}]\|null, briefing_generated_ms, anomalies_enabled, uptime_s}`. Calling it pre-warms the default models (unless `warm=0`); `quota=1` forces a fresh `agy usage`. |
| GET | `/ai/models?refresh=1` | → `{models:[{id,name,family,effort,quota_remaining}], defaults:{chat,fast,vision}, effort}` (cached 1 h) |
| GET | `/ai/settings` | → full `[ai]` config |
| PUT | `/ai/settings` | any of `{chat_model, fast_model, vision_model, effort, warm_per_model, warm_keepalive_min, briefing_interval_min, briefing_morning, anomalies_enabled, anomaly_max_per_hour, agy_path}` (`""` clears `vision_model`/`effort`/`agy_path`) → full config |
| POST | `/ai/warm` | `{model?}` → `{ok, model, warm_sessions}` — keep a warm session for this model |
| POST | `/ai/chat` | **SSE** `{thread_id?, message, model?, attachments?: [{kind:"image", data_base64 (raw or data URL), name?} \| {kind:"screen"} \| {kind:"camera"}]}` (max 4 images, 15 MB each). New thread when `thread_id` is omitted. |
| GET | `/ai/threads` | → `{threads:[{id,title,created_ms,updated_ms,messages,preview}]}` |
| GET · DELETE | `/ai/threads/{id}` | → `{id,title,created_ms,updated_ms,model?,messages:[{role,text,ts,attachments?,actions?,model?,error?}]}` · `{ok}` |
| POST | `/ai/command` | `{text, execute?: bool, model?}` → `{reply, actions: Proposal[] (awaiting confirm), executed: Proposal[] (status executed\|failed), model, latency_ms, warm}`. With `execute:true` non-dangerous actions run immediately; dangerous ones never do. |
| POST | `/ai/ask` | **SSE** `{topic, question?, data, model?}` — "explain this" for any card |
| GET | `/ai/briefing` | → `{briefing: {text, bullets[], generated_ms, model, kind:"morning"\|"status"} \| null}` (triggers a background refresh if stale) |
| POST | `/ai/briefing/refresh` | → `{briefing}` (waits for generation) |
| POST | `/ai/vision` | **SSE** `{source:"screen"\|"camera"\|"image", prompt?, data_base64? (image), model?}` |
| POST | `/ai/fan-curve` | `{goal, model?}` → `{curves:{cpu:[[t,pct]×8], gpu:[[t,pct]×8]}, explanation, proposal: Proposal\|null (perf.set_fan_curve), model, latency_ms}` |
| POST | `/ai/automation` | `{text, model?}` → `{automation: AutomationDraft, explanation, warnings[], proposal: Proposal\|null (automations.create), model, latency_ms}` |
| GET | `/ai/anomalies` | → `{enabled, interval_s, max_per_hour, recent:[{ts,flags,title,explanation,model,error}], last_check}` |
| POST | `/ai/anomalies` | `{force?: true}` → run the heuristics now: `{ts, flags:[{key,title,detail}], new, rate_limited, explanation\|null, model?, error?}` |
| POST | `/ai/summarize-timeline` | **SSE** `{hours?: 24, model?}` — daily digest |
| POST | `/ai/process-insight` | **SSE** `{pid, name?, model?}` — what is it, is it safe to kill (proposes `process.kill` etc. as dangerous proposals) |
| POST | `/ai/log-doctor` | **SSE** `{source, lines: string \| string[], model?}` |
| GET | `/ai/proposals` | → `{proposals: Proposal[]}` (last hour) |
| POST | `/ai/actions/confirm` | `{proposal_id}` → executed `Proposal` (409 if already handled, 404 if expired) |
| POST | `/ai/actions/reject` | `{proposal_id}` → `Proposal` |
| POST | `/ai/cancel` | `{request_id}` → `{ok}` |

### Topics, actions, caps

* `ai.briefing` — `{text, bullets[], generated_ms, model, kind}` (cached; every 30 min while a client is connected + daily at 07:30).
* `alert` — `{level:"warning", title, body, source:"ai"}` (emit) from the anomaly watcher; also a timeline entry (source `ai`).
* Actions: `ai.ask {question, topic?, data?}` → `{text, model}`; `ai.briefing.refresh` → briefing.
* Cap `ai` — agy found and AI enabled.
