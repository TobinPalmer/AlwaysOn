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
