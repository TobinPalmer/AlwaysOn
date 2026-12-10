# AlwaysOn API contract

Base: `http(s)://<host>:7777/api/v1`. All routes except `/health` and `/pair/*` need auth
(`Authorization: Bearer <token>`, cookie `ao_token`, or `?token=` for WebSockets / `<img>`).

Errors: `{ "error": "message", "code": "bad_request|not_found|unsupported|conflict|unauthorized|internal" }`.
`unsupported` (HTTP 501) means "this platform / machine can't do it" — the UI hides or disables the feature.

## Core

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{ok, app, version, name, hostname, addr}` (public). `name` = configured PC name, `hostname` = OS host name, `addr` = primary LAN IPv4 (or null) |
| POST | `/pair/request` | `{device}` → `{request_id}`; PC shows a toast with a 6-digit code |
| POST | `/pair/confirm` | `{code, device, request_id?}` → `{token, device_id}` + cookie |
| POST | `/pair/invite` | (authed) → `{code, expires_in: 300, url}`: a one-time code a paired phone can show/share so another phone pairs without a toast on the PC. `url` = `http://<lan ip>:<port>/#/pair?code=…`. A new invite replaces the previous one; `DELETE /pair/invite` revokes it |
| GET | `/auth/me` · POST `/auth/logout` | |
| GET | `/devices` | `{devices:[{id, name, created, last_seen, user_agent, current, last_ip, last_network, last_location}], security:{rotation_days, stale_days}}`. `last_ip` = peer address of the last authenticated request (`X-Forwarded-For` only honoured from loopback); `last_network` = `lan\|tailscale\|remote` classified from it; `last_location` always null (no GeoIP). `rotation_days` null (tokens don't rotate); `stale_days` from config `[security] stale_days` (unset = never) — devices unseen for longer are unpaired hourly (timeline entry) |
| PATCH | `/devices/{id}` | `{name}` (1-40 chars, no control chars) → device. 404 unknown id |
| DELETE | `/devices/{id}` | unpair (also drops its timeline ack state and push subscriptions) |
| GET | `/info` | `{name, os, version, caps: {<cap>: bool}, wsl, started_ms}` |
| GET | `/snapshot` | latest value of every hub topic `{topic: data}` |
| GET | `/timeline?limit=&since=&before=&source=&level=&q=&acked=&muted=` | `{entries:[{id, ts, level, source, title, detail?, acked, muted}], unread}` newest first. `limit` 1-500 (default 100); `since`/`before` epoch ms (exclusive); `source`/`level` comma lists; `q` case-insensitive substring of title/detail/source; `acked=false` only entries the calling device hasn't reviewed (`true` the opposite); `muted=false` hides muted entries. `unread` = warning/error entries in the in-memory ring (last 500) that this device hasn't acked and that aren't muted. Ack state is per paired device |
| POST | `/timeline/ack` | `{ids?: [id], all_before_ms? (alias before_ts), acked? = true}` → `{ok, count, unread}`. `all_before_ms` marks everything up to that time; `acked: false` un-acks the listed ids. Emits `timeline.ack {device, count, unread}` |
| GET | `/timeline/{id}` | one entry (memory, then the JSONL log) with `acked`/`muted`; 404 "That event is no longer in the timeline" |
| GET | `/timeline/days?since=&until=` | `{days:[{date: "YYYY-MM-DD", count, attention}]}` ascending, local time zone, read from the timeline log file (default `since` = 62 days ago). `attention` = unacked, unmuted warning/error entries |
| GET | `/timeline/mutes` · POST · DELETE `/timeline/mutes/{id}` | `{rules:[{id, source, match, label, created_ms}]}`. POST `{source, match, label?}` → the rule (an identical existing rule is returned instead of a duplicate; max 200 → 409); DELETE → `{ok}` (404 "No such rule"). An entry is muted when `source` equals and the entry title's *kind key* (digit runs replaced by `#`, like the PWA's `kindKey`) equals `match`. Muted entries are flagged `muted`, excluded from `unread`/`attention`, and never pushed. Stored in config `[timeline] mutes` |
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
| `audio` | `{volume (0-1), muted, mic_muted?, devices?, sessions?}` | on change |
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
| `timeline.ack` | `{device, count, unread}` (emit) after `POST /timeline/ack` | |

Levels everywhere (timeline, alerts, automations) are `info|success|warning|error`; `warn` is accepted on input and normalised to `warning`.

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
| POST | `/audio/session` | `{id, volume?: 0..1, muted?}` → `{ok, session}`; per-app volume (IAudioSessionManager2). 404 when the session has ended. Setting a volume > 0 also unmutes unless `muted` is given |
| POST | `/audio/session/output` | `{id, device_id?}` → `{ok, id, output}`: send that app's audio to an output device (`device_id` omitted/empty = follow the default again). Windows: Settings' per-app "App volume and device preferences" through the undocumented `IAudioPolicyConfig` (persisted per app by Windows; applied for the console + multimedia roles). 400 for system sounds, 404 unknown session/device, 501 + cap `audio_app_output` false where unavailable (macOS, Linux, pre-1803 Windows) |
| GET | `/audio/auto-switch` | `{rules:[{id, name, enabled}], ask}`. One rule per output device the agent has ever seen (new devices are added disabled). When a device with an enabled rule connects it becomes the default output; when it disconnects the previous default comes back (unless you picked a device by hand meanwhile). `ask: true` sends an `alert` (`action: {action:"audio.set_device", args:{id}}`) instead of switching. Timeline source `audio`. Config `[audio_switch]`. Cap `audio_auto_switch` |
| PUT | `/audio/auto-switch` | `{rules?: [{id, enabled}], ask?}` → same as GET. Listed ids get their `enabled`; rules not listed are disabled |
| GET/PUT | `/mic/alerts` | 501 (cap `mic_alerts` false): background sound recognition would need an always-open mic (the agent only opens it while someone listens) and a sound-classification model |
| GET | `/display` | → `{brightness: 0..1 \| null}` |
| POST | `/display/brightness` | `{value: 0..1}` → `{ok, brightness}` (internal panel only, WMI) |
| GET | `/clipboard` | → `{kind:"text",text,truncated} \| {kind:"image",image:dataURL,width,height} \| {kind:"empty"}` |
| GET | `/clipboard/image` | → PNG |
| POST | `/clipboard` | `{text}` or `{image: base64/data URL (png/jpeg)}` |
| GET | `/clipboard/history` | → `{entries:[{id, ts, kind:"text"\|"image", text?, chars?, width?, height?}], max:25}`, newest first. In memory only (cleared on restart); text cut to 4000 chars (`chars` = full length); images record size only; identical clips move to the top. Clips that password managers mark private (Windows `ExcludeClipboardContentFromMonitorProcessing` / `Clipboard Viewer Ignore` / `CanIncludeInClipboardHistory`) are never recorded. Cap `clipboard_history` |
| DELETE | `/clipboard/history` | clear → `{ok}` |
| POST | `/clipboard/history/{id}/copy` | put a text clip back on the clipboard → `{ok}`; 404 unknown id |
| POST | `/notify` | `{title, body}` → desktop toast |
| POST | `/speak` | `{text, rate?: -10..10, voice?}` → TTS (System.Speech; `say` on macOS), returns immediately |
| GET | `/tts/voices` | → `{voices:[{name, lang, gender: "female"\|"male"\|null}], default: name\|null}` (installed SAPI voices on Windows, `say -v ?` on macOS; 501 elsewhere). Pass a `name` as `voice` to `/speak` |
| POST | `/find-pc` | `{message?, volume?: 0.1..1 (default 1)}` → `{ok, spoke, notified, restore:{volume, muted}\|null}`. Unmutes, sets the volume, speaks the message (default "Over here! …"), shows a toast and writes a timeline entry. `restore` is the previous volume so the phone can put it back with `/audio/volume` + `/audio/mute`. 501 if neither audio nor TTS works |
| POST | `/open-url` | `{url}` (http/https/mailto/tel/spotify/steam/discord/ms-settings/zoommtg/msteams/slack/obsidian) — launched un-elevated via explorer.exe |
| GET | `/apps?refresh=1` | → `{apps:[{id,name,icon_url}]}` (Get-StartApps, cached 10 min) |
| GET | `/apps/icon?id=&size=` | → PNG (shell icon, 16–256 px) |
| POST | `/apps/launch` | `{id}` or `{name}` (fuzzy) → `{ok, app}` |
| GET | `/windows` | → `WindowsState` (same as topic) |
| GET | `/windows/icon?pid=&size=` | → PNG of the process exe icon |
| POST | `/windows/{id}/{focus\|close\|minimize\|maximize\|restore}` | → `{ok}` |
| GET | `/glazewm` | → `{workspaces}` (501 if GlazeWM IPC at ws://127.0.0.1:6123 unreachable) |
| POST | `/glazewm/workspace` | `{name}` → `command focus --workspace <name>` |
| GET | `/layouts` | → `{layouts:[Layout]}`; `Layout = {id, name, icon, summary, apps:[app], focus, windows:[{app, workspace, monitor}], close:[app], created_ms}`. `workspace` is the GlazeWM workspace (`"Desktop"` when GlazeWM wasn't running at save time); `monitor` = display index of the saved rect. Stored in `<data>/desktop/layouts.json` (max 30) |
| POST | `/layouts` | `{name, icon?, close?:[app]}` → `Layout`: snapshots the open, non-minimized windows (app, exe, GlazeWM workspace, restored rect + maximized, monitor, focused workspace). 400 if no windows |
| PATCH | `/layouts/{id}` | `{name?, icon?, close?}` → `Layout` (404 `Layout not found`) |
| DELETE | `/layouts/{id}` | → `{ok}` |
| POST | `/layouts/{id}/restore` | `{}` → `{ok, id, launched:[app], moved, closed:[app]}` (id or name). Closes windows of `close` apps (normal close request: unsaved work prompts), moves running windows (exe match, then app name) to their GlazeWM workspace (`focus --container-id` + `move --workspace`) or, without GlazeWM, back to the saved rect (`SetWindowPlacement`; Windows only), launches missing apps (Start-menu fuzzy name, else the saved exe via explorer.exe) and places them once their window appears (~4–10 s), then focuses the saved workspace / window |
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
| `audio` | `{volume, muted, mic_muted, mic_volume, devices:[{id,name,default}], inputs:[…], can_switch, sessions:[{id,name,app,pid,volume,muted,output}]}` (`sessions` = per-app mixer entries on the default output plus apps routed to another output; `app` is the exe file name or `system`; `output` = per-app output device id or null = default) | on change (1 s poll; 2 s idle while an auto-switch rule is on) |
| `display` | `{brightness: 0..1 \| null}` | on change (20 s poll) |
| `clipboard` | `{changed_ms, private, latest:{id,kind,preview (≤200 chars),chars,width,height}\|null, count}` (`private` = last change was skipped as password-manager content) | on change (Windows: clipboard sequence number every 1.5 s, the clipboard isn't opened unless it changed; macOS/Linux: content poll) |
| `camera` / `mic` / `screen` | `{active, viewers:[name], since_ms, controllers?:[name] (screen), talkback?:[name] (mic)}` | on change |
| `windows` | `{windows:[{id,title,app,exe,pid,focused,minimized,maximized,icon_url,workspace}], workspaces:[{name,display_name,focused,displayed,window_count}] \| null, glazewm}` (`workspace` = GlazeWM workspace name holding that window, null if unmanaged / no GlazeWM) | 3 s while clients are connected (30 s otherwise), on change only |

### Actions

`media.play`, `media.pause`, `media.toggle`, `media.next`, `media.previous`, `media.seek {position_s}`,
`audio.set_volume {value|delta}`, `audio.mute {muted?}`, `audio.mic_mute {muted?}`, `audio.set_device {id|name}`, `audio.set_app_volume {id|app, volume?, muted?}`,
`audio.route_app {id, device_id?}`, `audio.auto_switch {id, enabled?=true}`,
`display.set_brightness {value}`, `clipboard.set {text}`, `clipboard.get`, `desktop.notify {title, body}`,
`desktop.speak {text, rate?}`, `desktop.find_pc {message?}`, `desktop.open_url {url}`, `apps.launch {id|name}`, `apps.list`, `windows.list`,
`windows.focus {id|query}`, `windows.close {id}` (danger), `glazewm.focus_workspace {name}`,
`layouts.list`, `layouts.restore {id|name}` (danger: may close apps),
`screen.screenshot {monitor?, max_width?}` → `{image: data URL, width, height}`, `input.text {text}`,
`input.key {key, modifiers?}`.

### Caps

`media`, `audio`, `brightness` (true only after a successful WMI read), `clipboard`, `clipboard_history`, `notify`, `tts`,
`apps`, `windows`, `glazewm` (live: GlazeWM IPC reachable), `screen`, `screen_stream`, `input`,
`camera` (≥1 camera found), `mic` / `talkback` (default input / output device exists), `audio_app_output` (Windows per-app
routing factory available), `audio_auto_switch`, `mic_alerts` (always false), `layouts` (Windows/macOS),
`layouts_placement` (window rects saved/restored; Windows only — macOS layouts launch/close/focus only).

## Packages (`ao-packages`)

Cap `packages`. Managers (ids): `winget`, `winupdate` (Windows Update via the COM API), `rustup`, `cargo`, `npm`,
`pnpm`, `agy` (upgrade only — `agy update`; no check), `apt` (WSL/Linux, as root), `brew` (macOS). On a Windows
host the Linux-side tools are added as `rustup-wsl`, `cargo-wsl`, `npm-wsl`, `pnpm-wsl`, `agy-wsl` (run through
`wsl.exe`). Managers whose binary is missing report `available: false`. Microsoft Store apps appear in `winget` with
`source: "msstore"`.

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/packages` | | `PackagesTopic` (same as topic) |
| POST | `/packages/check` | `{manager?, wait?}` | `{ok, started}` or the snapshot when `wait` |
| POST | `/packages/upgrade` | `{manager, ids?: []}` (all of that manager's updates when omitted) | `{job}` |
| POST | `/packages/upgrade_all` | | `{ok, managers: []}` (queued, run one after another) |
| GET | `/packages/jobs` | | `PackageJob[]` (recent, this session) |
| GET | `/packages/jobs/{id}` | `?tail=400` | `PackageJob` with `log_tail` (falls back to history) |
| POST | `/packages/jobs/{id}/cancel` | | `{ok}` (409 if not running) |
| GET | `/packages/history` | `?limit=50` | `PackageJob[]` newest first (persisted, max 200) |
| GET | `/packages/search` | `?manager=&q=` | `[{id, name, version, source?, description?}]` |
| POST | `/packages/install` | `{manager, id, source?}` | `{job}` |
| POST | `/packages/uninstall` | `{manager, id, confirm: true}` — **dangerous** | `{job}` |

Only one job per manager at a time (409 otherwise). Winget upgrades run per package with `--exact --silent
--accept-package-agreements --accept-source-agreements --disable-interactivity` (elevated agent ⇒ no UAC);
ids truncated by winget (`…`) are flagged `truncated` and skipped. Packages in winget's "explicit targeting"
table are flagged `explicit` and still upgraded individually. Exit codes "no applicable update"/"reboot
required" count as success. A re-check runs after each job.

Topics:
- `packages` — `{managers:[{id,name,side:"host"|"linux",available,checking,updates:[{id,name,current,latest,source?,explicit?,truncated?,detail?}],error?,version?,last_check_ms,features:{check,upgrade_selected,search,install,uninstall},busy_job?}], total_updates, last_check_ms, checking, job:{id,manager,kind,status,started_ms,finished_ms,steps_total,steps_done,current}|null, jobs:[…], upgrade_all_running}`.
  Job `status`: `running|success|partial|failed|cancelled`.
- `packages.log` (emit) — `{job, line, stream: "stdout"|"stderr"|"meta"}`.
- `alert` when new updates are found and when jobs finish/fail; timeline source `packages`.

Actions: `packages.check {manager?}`, `packages.upgrade {manager, ids?}`, `packages.upgrade_all` (danger).

Config `[packages]`: `check_interval_hours = 6` (0 = off), `boot_delay_s = 120`, `disabled = []` (manager ids),
`winget_include_unknown = false`, `upgrade_all_includes_windows_update = false`, `job_timeout_min = 60`.

## Extras (`ao-extras`)

Caps: `weather`, `calendar`, `usage`, `vpn`, `tailscale`, `bluetooth`, `bluetooth_connect`, `airpods`, `automations`, `automation_suggestions`, `shortcuts`, `shell`.
TS types: `web/src/lib/types/extras.ts`.

### Weather — topic `weather` (15 min)
`GET /weather` (cached, fetches if empty), `POST /weather/refresh` (also re-does IP geolocation).
Open-Meteo forecast + air quality. Payload: `{location:{latitude,longitude,name,source,fetched_ms}, units:{temp,wind,precip,system},
timezone, current:{time,temp,feels_like,humidity,precip,code,condition,icon,cloud_cover,wind,wind_dir,gust,pressure,visibility,uv,is_day},
today: Day, hourly:[24 × {time,temp,feels_like,precip_prob,precip,code,condition,icon,wind,humidity,uv}],
daily:[10 × Day{date,code,condition,icon,max,min,sunrise,sunset,precip_prob,precip_sum,uv_max,wind_max}],
aqi:{us_aqi,category,pm2_5,pm10,ozone,no2}|null, updated_ms}`. Action `weather.refresh`.
Config `[weather]`: `enabled`, `latitude`/`longitude`/`location_name` (else IP location via ipwho.is → ip-api, cached 24 h),
`units = "imperial"|"metric"`, `interval_min = 15`.

### Calendar — topic `calendar` (10 min + on file change)
Sources: Zebar's `calendar-events.json` (auto-discovered under `~/.glzr/zebar/sketchybar-windows/`) and ICS URLs
(RRULE daily/weekly/monthly/yearly, EXDATE, RECURRENCE-ID, TZID incl. Windows zone names). Duplicates
(same title+start+end) are merged.
`GET /calendar?from=&to=` (RFC 3339 or unix ms; default today → +days_ahead) → `{events, range}`; `POST /calendar/refresh`.
Topic: `{events:[{id,title,start,end,all_day,location?,url?,calendar,color?,start_ms,end_ms}], next: Event|null (next timed event that hasn't ended), upcoming: Event[] (up to 5), sources:[{name,kind,ok,count,error?}], range:{from_ms,to_ms}, updated_ms}`.
Action `calendar.refresh`. Config `[calendar]`: `zebar_events_file`, `ics = [{url,name,color}]`, `days_ahead = 14`, `interval_min = 10`.

### AI usage — topic `usage.ai` (10 min)
Codex: newest `rate_limits` entry in the user's local `~/.codex/sessions/**/*.jsonl` (like Zebar's codex-usage.ps1;
on WSL also `/mnt/c/Users/*/.codex/sessions`). Antigravity: `agy usage --json` (host `agy`, else `~/.local/bin/agy` in WSL).
No credentials are read.
`GET /usage/ai`, `POST /usage/ai/refresh`. Payload: `{codex:{available, hourly:{used_percent,window_minutes,resets_at_ms}, weekly:{…}, plan, limit_reached, as_of, credits?},
antigravity:{available, error?, groups:[{name,description,buckets:[{id,name,remaining_pct,used_pct,reset,reset_ms}]}], pools:{gemini_pro|gemini_flash|claude_gpt:{remaining_pct,used_pct,models,reset,reset_ms}}} (`reset` is agy's raw text; `reset_ms` is epoch ms when parseable, else null),
gemini, gemini_flash, claude (= the pools, or null), updated_ms}`. Timeline + `alert` when a quota passes 90 %.
Action `usage.refresh`. Config `[usage]`: `interval_min = 10`, `codex_dirs = []`, `agy_path`.

### VPN — topic `vpn` (15 s watched / 120 s idle)
IPVanish status ported from Zebar's ipvanish-status.ps1 (app settings + `Get-VpnConnection` + IPVanish TAP/DCO/WireGuard
adapters) plus all Windows RAS VPN profiles (NetworkManager `vpn`/`wireguard` connections on Linux).
Payload: `{connected, name, ipvanish:{installed,connected,protocol,country,country_code,server,flag_png_base64,requires_windows_dialog,can_reconnect,can_disconnect}, profiles:[{name,server,tunnel,status,remember_credential}], since_ms, updated_ms}`.
`since_ms` = when the current connection was first seen coming up (carried across polls while the same connection stays up); null when disconnected or when it was already connected before the agent started.
| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/vpn` | | |
| POST | `/vpn/refresh` | | |
| POST | `/vpn/connect` | `{name?}` (default `IPVanish`) | `rasdial` when credentials are saved, else opens the Windows dial dialog on the PC; opens the IPVanish app if there is no RAS profile |
| POST | `/vpn/disconnect` | `{name?}` (default: connected one) | `rasdial /disconnect` — IKEv2 only; 409 for OpenVPN/WireGuard (use the app) |
| POST | `/vpn/open` | | launches the IPVanish app |
Actions `vpn.connect {name?}`, `vpn.disconnect {name?}`, `vpn.refresh`. Timeline on connect/disconnect.
Config `[vpn]`: `interval_s = 15`, `idle_interval_s = 120`.

### Tailscale (cap `tailscale` = CLI found)
Uses the `tailscale` CLI (PATH, else `C:\Program Files\Tailscale\tailscale.exe`, the macOS app bundle, or `/usr/bin`).
`TailscaleStatus` (trimmed `tailscale status --json`): `{installed, backend_state: "Running"|"Stopped"|"NeedsLogin"|"Starting"|…, tailnet, user,
magic_dns, self:{name, os, ip, dns}, exit_node_id, peers:[{id, name, dns, os, ip, online, last_seen_ms, relay (DERP region when relayed, null when direct or offline),
exit_node_option, is_exit_node, rx_bytes, tx_bytes}]}`. `name` = first label of the MagicDNS name; `os` lowercased except `iOS`; `ip` prefers IPv4.
| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/vpn/tailscale` | | `TailscaleStatus`; `{installed:false, backend_state:"NoState", peers:[], …}` when the CLI isn't there |
| POST | `/vpn/tailscale/up` | | `tailscale up` (no flags, so saved prefs are kept) → `TailscaleStatus`. 409 when signed out ("Sign in to Tailscale on the PC first") or when the CLI refuses (message = its first output line, e.g. Linux operator permissions) |
| POST | `/vpn/tailscale/down` | | `tailscale down` → `TailscaleStatus`. Devices that reach this PC over the tailnet lose access |
| POST | `/vpn/tailscale/exit-node` | `{id: peer id\|name\|ip \| null}` | `tailscale set --exit-node=<ip>` (null clears it) → `TailscaleStatus`. 409 "Turn Tailscale on first" / "That device can’t be used as an exit node right now" (not offered or offline); 404 unknown peer |
Actions `tailscale.up`, `tailscale.down` (danger), `tailscale.exit_node {id|name}` (danger). Timeline source `vpn`.

### Bluetooth & AirPods — topics `bluetooth` (60 s watched) and `airpods` (10 s watched)
Devices from PnP (`BTHENUM`/`BTHLE` nodes grouped by address; connected = DEVPKEY `{83DA6326…} 15`, battery = `{104EA319…} 2`)
or `bluetoothctl` on Linux. AirPods from the Zebar AirPods helper's `%LOCALAPPDATA%\ZebarAirPods\status.json`
(the helper is started hidden if not running and `start_airpods_helper = true`).
`GET /bluetooth` → `{devices:[{address,name,connected,battery,kind:"classic"|"le"}], airpods, updated_ms}`,
`POST /bluetooth/refresh` (re-reads devices + AirPods, returns the same shape as `GET /bluetooth`),
`POST /bluetooth/connect` / `POST /bluetooth/disconnect` `{address}` → `{ok, device}` (404 `Device not found`, 409 with
the BlueZ reason on failure; cap `bluetooth_connect`, Linux/bluetoothctl only: Windows has no public API to reconnect a paired
device, so it reports Unsupported), `GET /airpods` → `{connected, name?, left?:{percent,charging}, right?, case?, min_percent?, stale?}`.
Actions `bluetooth.refresh`, `bluetooth.connect {address|name, connected?=true}` (when `bluetooth_connect`). Low-battery timeline/alert below `low_battery_pct` (15).
Config `[bluetooth]`: `interval_s`, `airpods_interval_s`, `start_airpods_helper = true`, `airpods_helper` (path), `low_battery_pct`.

### Action steps (shared by automations and shortcuts)
`{action: "<id from GET /actions>", args: {}, delay_s?: number, continue_on_error?: bool}`. A run produces
`RunResult {ok, ts, duration_ms, reason, steps:[{action, ok, result?, error?, ms?}], summary?, trigger_context?}`.
`ms` = how long the step took (excluding `delay_s`); `summary` (failed runs only) = plain-English sentence, e.g.
"Step 2 of 3 (Set the performance mode) failed: Armoury Crate service not responding."; `trigger_context`
(automation runs fired by a metric trigger) = `{path, value, threshold, held_s|null}`.

### Automations — topic `automations` (on change)
Persisted in `<data>/extras/automations.json`. First run seeds disabled templates: *Pause mining when on battery*,
*Silent mode on battery*, *Notify me when GPU > 85°C*, *Alert at 15% battery*, *Lock PC at 1am*, *Upgrade packages Sunday 3am*.

```jsonc
{
  "name": "Notify me when GPU > 85°C", "enabled": true, "cooldown_s": 900, "allow_dangerous": false,
  "trigger": {"type": "metric", "path": "system.gpu.0.temp_c", "op": ">", "value": 85, "for_s": 60},
  "conditions": [{"type": "time", "from": "08:00", "to": "23:00", "weekdays": ["mon","tue"]}],
  "actions": [{"action": "alert.send", "args": {"title": "GPU hot", "level": "warning"}}]
}
```
Triggers (`type`): `schedule {cron? (5 fields, local, names ok) | time "HH:MM" + weekdays?}`;
`metric {path, op: > >= < <= == != contains, value, for_s}` — path = hub topic + JSON path (array indices numeric;
topics with dots like `usage.ai.codex.weekly.used_percent` work), fires once per crossing after being true for `for_s`;
`event {topic ("*" suffix wildcard), level?, source?, contains?}`; `power {on: battery|plugged|change}` (from
`system.battery.state`); `manual`. Conditions: `metric {path,op,value}`, `time {from,to,weekdays?}` (wraps midnight), `power {on}`.
Dangerous actions require `allow_dangerous: true` (validated on save). Unknown action ids are rejected (400).
`notify: true` also emits an `alert` after each run. `POST /automations` and `automations.create` also accept the
AI draft schema from docs/AI.md (`trigger.kind` schedule|topic|event with `topic` + `condition{path,op,value,for_s}`,
conditions `{topic,path,op,value}`); it is converted to the native form above.
Engine-owned fields: `id, created_ms, updated_ms, last_run_ms, last_result, run_count`.

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/automations` | | `{automations: Automation[]}` |
| GET | `/automations/templates` | | `{templates: Automation[]}` |
| POST | `/automations` | Automation (no id) | Automation |
| GET / PUT / DELETE | `/automations/{id}` | PUT = partial merge | Automation / `{ok}` |
| POST | `/automations/{id}/run` | | `{ok, started}` (skips enabled/cooldown/conditions) |
| GET | `/automations/{id}/runs?limit=` | | `{runs: RunResult[]}` newest first; last 50 runs per automation, persisted in `extras/automation_runs.json` |
| GET | `/automations/pause` | | `Pause {paused, until_ms\|null, while: "gaming"\|null, indefinite, since_ms\|null, game\|null}` |
| PUT | `/automations/pause` | `{until_ms?}` \| `{minutes?}` \| `{while: "gaming"}` \| `{indefinite: true}` | `Pause`; 400 "until_ms, while or indefinite is required" (also for a past `until_ms` or another `while`) |
| DELETE | `/automations/pause` | | `Pause` (resumed) |
| GET | `/automations/suggestions` | | `{suggestions:[{id, title, why, evidence:{count, days, label}, icon, color, input: AutomationInput}]}` (cap `automation_suggestions`) |
| POST | `/automations/suggestions/{id}/dismiss` | | `{ok}`; persisted in `extras/suggestions_dismissed.json` |

**Global pause.** While paused the engine fires nothing automatically (schedules, metrics, events, power); manual runs
(`POST …/run`, `automation.run`) still work. Persisted in `extras/automation_pause.json` (survives restarts); the
`automations` topic carries it as `pause`. An `until_ms` pause clears itself (timeline "Automations resumed (pause ended)").
`while: "gaming"` holds while a game runs and resumes when it exits (or after 30 min if no game ever started); `game`
names the game. Game detection (`ao-extras::platform::game_running`, polled every 20 s only while a gaming pause is set):
Windows = an exclusive-fullscreen Direct3D app (`SHQueryUserNotificationState` = `QUNS_RUNNING_D3D_FULL_SCREEN`), a process from
the miner's game list (`[miner] rules.pause_processes`) or anything running from a launcher's game folder (Steam
`steamapps\common`, Epic, Xbox, GOG, Riot, EA, Ubisoft; launcher helpers excluded); Linux = the same lists via `/proc`;
macOS = `ps` process names (list match only).

**Suggestions** are mined from what the user does by hand, recorded in `extras/usage_log.jsonl` (28 days; seeded from the
persisted timeline on first run): shortcut runs, performance-mode changes, miner start/stop/pause/resume and VPN connects
(from their timeline entries) plus app starts (the `process` hub event, deduped per 10 min, system/helper processes ignored).
Actions within 2 min before an `Automation "…" ran|failed` entry (or a shortcut's own steps) are not manual and are skipped.
Patterns: the same action at a similar local time (±45 min) on ≥4 days, on weekdays hit ≥2× and ≥40% of the time, overall
≥50% of the eligible days and seen in the last 10 days → schedule trigger (`time` = median rounded to 5 min; 6+ weekdays =
every day). Titles from the schedule: "Movie night Fridays & Saturdays", "Turbo mode on weekdays", "Stop mining every day";
`why` e.g. 'You run “Movie night” around 8 PM on Fridays and Saturdays.'; evidence label "seen 9× in 2 weeks". And: an
action done 5 s–3 min after an app started, on ≥3 days and after ≥50% of that app's starts → `event` trigger
`{topic:"process", contains:"<exe> started"}` ("Turbo mode when Cyberpunk2077 opens"; miner actions for games already in
the miner's pause list are skipped). Up to 6, strongest first. Hidden when dismissed, when an automation with the same name exists,
or when an automation already runs the same action+args from the same kind of trigger. Shortcut suggestions use the shortcut's
icon/colour and `shortcut.run {id}` (shortcuts with dangerous steps are never suggested); other icons are `bolt`/`leaf`/`gauge`
(perf), `stop`/`pause`/`pickaxe` (miner), `shield` (VPN) with palette colours. `input` = `{name, description, trigger,
conditions:[], actions:[{action,args}], cooldown_s}` plus `allow_dangerous: true` when the action is dangerous (miner.start/resume),
ready for `POST /automations` (created disabled unless the client sets `enabled`).

Actions: `automation.run {id}`, `automation.set_enabled {id, enabled}`, `automations.create {<automation or AI draft>}`
→ `{ok, automation, warnings}` (unknown actions dropped with a warning; drafts containing dangerous actions are created
disabled with `allow_dangerous: false`, so the user must review them in the editor), `alert.send {title, body?, level?, desktop?}`
(emits `alert` + timeline; `desktop: true` also shows a desktop toast), `automations.pause {minutes?|until_ms?|while?|indefinite?}`
→ `Pause`, `automations.resume` → `Pause`. Timeline source `automations` per run and on pause/resume.

### Shortcuts — topic `shortcuts` (on change)
`{id, name, icon (lucide name), color, actions: Step[], order, created_ms, updated_ms, last_run_ms, last_result, dangerous}`,
persisted in `<data>/extras/shortcuts.json`. Defaults: *Movie mode* (volume 40 %, brightness 30 %, silent perf),
*Leaving* (pause media, lock), *Work* (balanced perf, open Notion Calendar), *Gaming* (stop miner, turbo).
| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/shortcuts` | | `{shortcuts}` |
| POST | `/shortcuts` | `{name, actions, icon?, color?, order?}` | Shortcut |
| PUT | `/shortcuts/order` | `{ids: []}` | `{ok}` |
| GET / PUT / DELETE | `/shortcuts/{id}` | PUT = partial merge | Shortcut / `{ok}` |
| POST | `/shortcuts/{id}/run` | `{confirm?}` — required `true` when `dangerous` | RunResult (waits) |
Actions `shortcut.run {id, confirm?}`, `shortcuts.create {name, actions, icon?, color?}` (→ Shortcut). Timeline source `shortcuts`.

### Shell — topics `shell` and `shell.output` — **dangerous**
`POST /shell/run {shell: "powershell"|"pwsh"|"cmd"|"wsl"|"bash", command, cwd?, timeout_s? (300, max 3600), confirm: true, wait?}`
→ `{job}`, or with `wait: true` → `{job, status, code, output, truncated}`. Without `confirm: true` → 400.
PowerShell runs `-NoProfile` (plus `-NonInteractive` for `wait` jobs); `cmd` gets the command line verbatim (`cmd /D /S /C "…"`); `wsl` runs `bash -lc`
in the configured distro (cwd is a Linux path there).
`GET /shell/jobs` → `{jobs}`, `GET /shell/jobs/{id}` → job incl. `lines` (last 2000), `POST /shell/jobs/{id}/cancel` → job summary + `ok`
(no-op on finished jobs), `DELETE /shell/jobs/{id}` → `{ok}` (409 "Cancel it first" while running, 404 "No such job").

**Input.** Jobs started without `wait` keep stdin open: `POST /shell/jobs/{id}/stdin {line, secret?, eof?}` → `{ok}` writes one line
(CRLF for Windows shells). Non-secret input is echoed as a `stdin` stream line; `secret: true` (or a last output line that looks like
a password/PIN/token prompt) is never echoed, stored or logged. `eof: true` closes stdin after the line (for programs that read to end of
input). 409 "That command already finished" / "This command doesn't take input" (`wait` jobs get no stdin). There is no pseudo-terminal:
programs that read the console device directly (e.g. `sudo`'s password prompt) can't be answered; output without a trailing newline is
flushed after 250 ms of silence (`partial: true` on `shell.output`) so prompts appear.

**Job summary**: `{id, shell, command, cwd, session, status:"running|success|failed|cancelled|timeout|error", code, started_ms, ended_ms,
line_count, preview, tail, waiting, interactive}`. `preview`/`tail` = first/last non-empty output line (ANSI-stripped, ≤200 chars).
`waiting` is a heuristic (no TTY to ask): the job printed a partial line and went quiet, or its last line looks like a question
(`?`/`:`/`]`/`>`/`)` endings, `[Y/n]`, "password", "press enter") and nothing happened for 1.5 s.

**Sessions (tabs)** persist a cwd and environment across commands (each command still runs in a fresh process); stored in
`<data>/extras/shell_sessions.json`.
`GET /shell/sessions` → `{sessions:[{id, name, shell, cwd, env, created_ms, last_used_ms}]}` ·
`POST /shell/sessions {shell, cwd?, name?}` → session (400 "Unknown shell"; default name PowerShell / PowerShell 7 / Command Prompt /
<WSL distro> / Bash, made unique with " 2", " 3"…; default cwd = home, `~` for WSL; max 20) ·
`PUT /shell/sessions/{id} {cwd?, name? (≤32), env?}` → session (`cwd: ""`/null = shell default; host-shell cwds must exist) ·
`DELETE /shell/sessions/{id}` → `{ok}` (409 "A command is still running in this tab", 404 "That session was closed") ·
`POST /shell/sessions/{id}/run {command, confirm: true, cwd?, timeout_s?}` → `{job, cwd}`.
In a session, a plain `cd`/`chdir`/`Set-Location`/`sl`/`pushd <dir>` (PowerShell/cmd: resolved in-process — `~`, `..`, `$env:USERPROFILE`,
`%USERPROFILE%`, drive roots, UNC — and checked to exist; bash/WSL: run for real with `&& pwd` and the printed directory adopted, waiting
≤10 s) updates the session's `cwd`; `export K=V`/`unset K` (bash), `$env:K = 'V'`/`Remove-Item Env:K` (PowerShell) and `set K=V`/`set K=`
(cmd) update its `env`. Only single literal statements are tracked (no `;`, pipes, `&&`, expansions). The returned `cwd` is the session's
cwd after the command.

Topic `shell`: `{jobs:[summary], running, sessions}`.
`shell.output` (emit): `{job, line, stream: "stdout|stderr|stdin", partial?}` per line, then `{job, done: true, status, code}`.
Action `shell.run {shell, command, cwd?, timeout_s?}` (danger; waits and returns the output). Every run is logged to the timeline.
Config `[shell]`: `enabled = true`, `default_timeout_s = 300`, `max_timeout_s = 3600`.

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
     "hashrate_drop_info": null,   // while hashrate_drop: {since_ms, baseline (H/s at detection), pct (% below baseline)}
    "price_usd": 0.31, "est_daily_usd": 0.84,
    "earnings": {"session": 1.2, "today": 2.6, "unpaid": 4.1, "lifetime": 52.0,
                 "session_usd": 0.37, "today_usd": 0.81, "unpaid_usd": 1.27}
  }],
  "gpu": {"name": "NVIDIA GeForce RTX 4070 Laptop GPU", "temp_c": 71, "hotspot_c": null, "mem_temp_c": null, "power_w": 96,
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
  "binary_ok": true,
  "legacy": {"imported": true, "imported_ms": 1765000000000, "mining_seconds": 1204380, "history_points": 6120,
             "fields": 7, "coins": ["prl"]},   // all but `imported` are null until an import found something
  "updated_ms": 1765000000000
}
```

`gpu.mem_temp_c` is the memory-junction temperature from BzMiner's device stats or nvidia-smi
`temperature.memory`. NVIDIA doesn't expose it on most GeForce cards, so expect `null` there.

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
| POST | `/miner/restart` | `{coins?}` (omit = every coin running or wanted) → `MinerStatus`. Clears failure/backoff; running processes are stopped and relaunched by the supervisor, idle coins are started, external sessions are bounced through their API. `409` if nothing is mining |
| POST | `/miner/pause` | `{coins?}` → `MinerStatus` (keeps processes, pauses via BzMiner API) |
| POST | `/miner/resume` | `{coins?}` → `MinerStatus` |
| POST | `/miner/coin/{id}/{start\|stop\|restart\|pause\|resume}` | → `MinerStatus` |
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

`miner.start {coins?}` (danger), `miner.stop {coins?}`, `miner.restart {coins?}` (danger), `miner.pause {coins?}`, `miner.resume {coins?}` (danger),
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
| `meta` | `{request_id, model, feature, …extra}` (chat: `thread_id, title, sources: string[], route_reason?`; ask: `topic`; vision/log-doctor: `source`; process: `pid, info`; summarize: `hours, entries`; explain-event: `event_id, found, around`; fan-curve: `goal`) |
| `step` | chat only: `{id, label, state: "running"\|"done"\|"error"}` — context gathering (attachments, sources read, memory, thinking); the same id is re-sent when its state changes |
| `status` | fan-curve only: `{text}` progress line |
| `delta` | `{text}` — Markdown chunk (trailing ```` ```actions ````/```` ```meta ````/```` ```curves ```` blocks are filtered out) |
| `actions` | `Proposal[]` — sent before `done` when the model proposed actions |
| `memory` | chat only: `MemoryItem` the assistant just saved (see `/ai/memory`) |
| `curves` · `notes` | fan-curve only: `{cpu, gpu}` validated curves · `[{fan, temp, pct, text}]` |
| `done` | `{request_id, text, model, usage:{input_tokens,output_tokens,thinking_tokens,cache_read_tokens}, latency_ms, first_delta_ms, warm, actions: Proposal[], …extra}`. Chat extra: `thread_id, new_thread, sources: string[], followups: string[] (≤3), widgets?: [{kind:"sparkline", metric: "gpu_temp"\|"cpu_temp"\|"cpu"\|"gpu"\|"mem"\|"gpu_power"\|"battery", window_ms} \| {kind:"processes", sort:"cpu"\|"mem", limit}], memories_used?: [{id,text}], route_reason?`. Fan-curve extra: the JSON body below |
| `error` | `{error, request_id}` (`"cancelled"` after cancel) |

Closing the connection cancels the generation. Validation errors before streaming starts are
normal JSON errors.

`Proposal = {proposal_id, action, title, args, reason, effect?, dangerous, status: "proposed|running|executed|failed|rejected", result?, error?, source, created_ms}`.
`effect` is the model's short expected outcome ("About 5 °C cooler · quieter fans"). An executed
proposal's `result` may carry `delta: {label, from, to, unit?}` (only when the change is fully
determined by the args and the pre-action state: `perf.set_mode`, `audio.set_volume`,
`display.set_brightness`, `*.set_power_limit {watts}`, miner start/stop/pause/resume) and
`job: {id, label, eta_ms?}` for package jobs (`eta_ms` = median of earlier finished jobs of the
same manager + kind; omitted without history).

Chat memory/follow-up protocol: the chat prompt asks the model to end with a hidden
```` ```meta ```` block (`used: <memory ids>`, `remember: <fact>` ≤2, `followup: <question>` ≤3);
the server strips it, saves `remember` facts (source `ai`, emitted as `memory` events and logged to
the timeline) and resolves `used` ids into `done.memories_used`. When the model omits follow-ups,
deterministic ones are derived from the question. `sources`/`widgets` come from keyword heuristics
on the question (only sources whose hub topics have data).

### Endpoints

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/ai/status?quota=1&warm=0` | → `{ready, enabled, agy_path, defaults:{chat,fast,vision,features:{<feature>:model}}, effort, warm_sessions, runner:{sessions[],busy,spawning,queued,max_processes,warm_keys[],stats:{<model>:{calls,errors,cold_starts,input_tokens,output_tokens,avg_latency_ms,avg_first_delta_ms}},recent[]}, quota:[{group,model,remaining_pct,reset,reset_ms}]\|null, briefing_generated_ms, anomalies_enabled, uptime_s}`. Calling it pre-warms the default models (unless `warm=0`); `quota=1` forces a fresh `agy usage`. |
| GET | `/ai/models?refresh=1` | → `{models:[{id,name,family,effort,quota_remaining}], defaults:{chat,fast,vision}, effort}` (cached 1 h) |
| GET | `/ai/settings` | → full `[ai]` config |
| PUT | `/ai/settings` | any of `{chat_model, fast_model, vision_model, effort, warm_per_model, warm_keepalive_min, briefing_interval_min, briefing_morning, anomalies_enabled, anomaly_max_per_hour, agy_path}` (`""` clears `vision_model`/`effort`/`agy_path`) → full config |
| POST | `/ai/warm` | `{model?}` → `{ok, model, warm_sessions}` — keep a warm session for this model |
| POST | `/ai/chat` | **SSE** `{thread_id?, message, model?, attachments?: [{kind:"image", data_base64 (raw or data URL), name?} \| {kind:"screen"} \| {kind:"camera"}]}` (max 4 images, 15 MB each), `regenerate?: bool`. New thread when `thread_id` is omitted. `regenerate:true` (needs `thread_id`) drops the trailing assistant reply and re-answers the last user message without appending a new one (`message` may be empty; when given it replaces the stored text). |
| GET | `/ai/threads?q=` | → `{threads:[ThreadSummary]}` newest first. `ThreadSummary = {id,title,created_ms,updated_ms,messages,preview (raw Markdown of the last message, ≤400 chars),pinned,model\|null}`. With `q`: full-text search (all terms, case-insensitive) over titles and message text; each hit adds `match: {text (snippet around the first hit), ts} \| null` (`null` = title match) |
| GET · DELETE | `/ai/threads/{id}` | → `{id,title,created_ms,updated_ms,model?,pinned,messages:[{role,text,ts,attachments?,actions?,model?,error?,steps?,sources?,followups?,widgets?,memories_used?,route_reason?}]}` · `{ok}` |
| PATCH | `/ai/threads/{id}` | `{title?, model?: string\|null, pinned?: bool}` → `ThreadSummary` (404 unknown, 400 empty title; pinning doesn't bump `updated_ms`) |
| POST | `/ai/threads/{id}/fork` | `{keep?}` → `ThreadSummary` of a new chat holding the first `keep` messages (default all; same title/model) |
| POST | `/ai/threads/{id}/title` | → `{title, model}` — short AI title (fast model) from the first messages, saved on the chat without bumping `updated_ms` (404 unknown, 400 no messages) |
| GET · PUT | `/ai/memory` | → `{items: MemoryItem[]}` · `{items: MemoryItem[]}` (replace all; ≤50, text clipped to 240, 400 `items must be an array` / `Memory holds up to 50 items`) → `{items}`. `MemoryItem = {id, text, created_ms, source: "user"\|"ai", thread_id?}`. Persisted in `<data>/ai/memory.json`; injected into every chat prompt. AI saves dedupe case-insensitively and evict the oldest `ai` item when full |
| GET | `/ai/usage/history?days=14` | → `{days:[{date:"YYYY-MM-DD" (local), calls, errors, input_tokens, output_tokens, models:{<model>:{calls,errors,input_tokens,output_tokens}}, features:{<feature>:calls}}] (oldest first, zero-filled, ends today), totals:{calls,errors,input_tokens,output_tokens}}`. Persisted in `<data>/ai/usage_daily.json` (120 days); `days` 1-120 |
| GET | `/ai/usage/history?hours=24` | → `{hours:[{start_ms, calls, errors, input_tokens, output_tokens, models, features}]}` hourly buckets, oldest first, zero-filled, ending with the current hour; `hours` 1-168 (`<data>/ai/usage_hourly.json`, 7 days) |
| POST | `/ai/usage/reset` | → `{ok: true, reset_ms}` — clears the runner's counters + recent calls and both usage ledgers |
| POST | `/ai/command` | `{text, execute?: bool, model?}` → `{reply, actions: Proposal[] (awaiting confirm), executed: Proposal[] (status executed\|failed), model, latency_ms, warm}`. With `execute:true` non-dangerous actions run immediately; dangerous ones never do. |
| POST | `/ai/ask` | **SSE** `{topic, question?, data, model?}` — "explain this" for any card |
| GET | `/ai/briefing` | → `{briefing: {text, bullets[], generated_ms, model, kind:"morning"\|"status"} \| null}` (triggers a background refresh if stale) |
| POST | `/ai/briefing/refresh` | → `{briefing}` (waits for generation) |
| POST | `/ai/vision` | **SSE** `{source:"screen"\|"camera"\|"image", prompt?, data_base64? (image), model?}` |
| POST | `/ai/fan-curve` | `{goal, model?, stream?: bool}` → `{curves:{cpu:[[t,pct]×8], gpu:[[t,pct]×8]}, explanation, notes:[{fan:"cpu"\|"gpu", temp, pct, text}] (≤2), proposal: Proposal\|null (perf.set_fan_curve), model, latency_ms}`. **SSE** with `stream:true` or `Accept: text/event-stream`: `meta` → `status`* → `delta`* (explanation) → `curves` → `notes` → `done` (same body + `text`); an invalid curve → `error` |
| POST | `/ai/automation` | `{text, model?}` → `{automation: AutomationDraft, explanation, warnings[], proposal: Proposal\|null (automations.create), model, latency_ms}` |
| POST | `/ai/shortcut` | `{text, model?}` → `{shortcut:{name, icon, color, actions:[{action,args,delay_s?,continue_on_error?}], dangerous}, explanation, warnings[], proposal: Proposal\|null (shortcuts.create), model, latency_ms}`. Unknown actions are removed with a warning |
| GET | `/ai/anomalies` | → `{enabled, interval_s, max_per_hour, recent:[{ts,flags,title,explanation,model,error,proposal: Proposal\|null}], last_check}` (`proposal` = one-tap fix the model suggested, with its current status) |
| POST | `/ai/anomalies` | `{force?: true}` → run the heuristics now: `{ts, flags:[{key,title,detail}], new, rate_limited, explanation\|null, proposal: Proposal\|null, model?, error?}` |
| POST | `/ai/summarize-timeline` | **SSE** `{hours?: 24, model?}` — daily digest |
| POST | `/ai/process-insight` | **SSE** `{pid, name?, model?}` — what is it, is it safe to kill (proposes `process.kill` etc. as dangerous proposals) |
| POST | `/ai/log-doctor` | **SSE** `{source, lines: string \| string[], model?}` |
| POST | `/ai/explain-event` | **SSE** `{id?, event?: TimelineEntry, around?: TimelineEntry[], system?, window_ms?: 600000, model?}` — explain a timeline entry: looked up server-side by `id` (or `event.id`, then `event.ts`+`title`), falling back to the posted `event`; neighbours within ±`window_ms` (≤20) come from the server timeline (else the posted `around`). Proposes actions when one directly helps. 400 `event or id required` |
| GET | `/ai/proposals` | → `{proposals: Proposal[]}` (last hour) |
| POST | `/ai/actions/confirm` | `{proposal_id}` → executed `Proposal` (409 if already handled, 404 if expired) |
| POST | `/ai/actions/reject` | `{proposal_id}` → `Proposal` |
| POST | `/ai/cancel` | `{request_id}` → `{ok}` |

### Topics, actions, caps

* `ai.briefing` — `{text, bullets[], generated_ms, model, kind}` (cached; every 30 min while a client is connected + daily at 07:30).
* `alert` — `{level:"warning", title, body, source:"ai"}` (emit) from the anomaly watcher; also a timeline entry (source `ai`).
* Actions: `ai.ask {question, topic?, data?}` → `{text, model}`; `ai.briefing.refresh` → briefing.
* Cap `ai` — agy found and AI enabled.

## System (`ao-system`)

Telemetry, performance & fans, processes, power, network tools and files. TS types:
`web/src/lib/types/system.ts`. Config lives in the `[system]` section (`perf.{mode, charge_limit, curves.<mode>.{cpu,gpu},
apply_on_start, sync_windows_power_mode}`, `telemetry.{interval_ms=2000, idle_interval_ms=10000, gpu_idle_poll_s=60}`).
Units: bytes for sizes, bits/s for throughput, ms epoch for timestamps, °C, W.

### Topics

| Topic | Shape | Cadence |
|---|---|---|
| `system` | `SystemSample` = `{ts, cpu:{usage,per_core[],freq_mhz,name,cores,threads,temp_c}, mem:{used,total,available,percent,swap_used,swap_total}, gpu:[{index,name,usage,mem_used,mem_total,temp_c,power_w,power_limit_w,fan_pct,clock_mhz,mem_clock_mhz,source}], disks:[{name,mount,used,total,fs,removable,read_bytes_s,write_bytes_s}], disk_io:{read_bytes_s,write_bytes_s}, net:{rx_bps,tx_bps}, battery:{percent,state,plugged,time_to_empty_s,time_to_full_s,power_w,health_pct,cycles,design_wh,full_wh,energy_wh,voltage_v,temp_c,vendor,model}\|null, fans:[{name,rpm}], uptime_s, process_count, load:{one,five,fifteen}\|null, top:{cpu:[{pid,name,cpu,mem}×5], mem:[…×5]}, idle_s:number\|null}` | 2 s with subscribers, 10 s idle. GPU is polled every 60 s when idle so the dGPU can sleep. Disk I/O is bytes/s since the previous sample (sysinfo; 0 where the OS doesn't report it). `idle_s` = seconds since the last keyboard/mouse input (Windows `GetLastInputInfo`, macOS `HIDIdleTime`; `null` on Linux) |
| `processes` | `{ts, total, processes:[ProcInfo] (top 150 by CPU)}`. `ProcInfo` = the `/processes` row plus optional `gpu` (%; Windows PDH GPU Engine counters, busiest engine type), `disk_read_bytes_s`, `disk_write_bytes_s`, `priority`, `efficiency` (Windows EcoQoS), `description` (file description, filled in the background). `status:"stop"` while suspended | with the `system` sample, only while a client is connected. Per-pid history and per-app baselines are recorded on every sample, even with no client connected |
| `process` (event, not cached) | `{event:"start"\|"exit", name, pid, title}` | when an executable name appears/disappears between samples (max 20 per sample). Use as an automation event trigger: `{type:"event", topic:"process", contains:"steam.exe"}` |
| `perf` | `PerfState` = `{mode, mode_source:"alwayson\|bios\|os\|unknown", modes[], backend:"asus\|windows_power_mode\|platform_profile"\|null, os_power_mode, charge_limit, charge_limit_supported, charge_limit_range:[20,100], charge_once:ChargeOnce, gpu_mode:"eco\|standard\|ultimate"\|null, gpu_mode_supported, fan_curves_supported, curves:{mode, cpu:FanCurve, gpu:FanCurve}\|null, custom_curve_modes[], sync_windows_power_mode}`, where `FanCurve = {points:[{temp,pct}×8]\|null, custom, default}` | on change, plus a 30 s poll |
| `power` | `{supported, actions[], scheduled:{action,at_ms,in_s,delay_s,scheduled_ms}\|null (`delay_s` = original delay, for progress), keep_awake:{active,until_ms,display,since_ms}}` | on change |
| `network` | `{online, interfaces:[{name,description,kind:"ethernet\|wifi\|cellular\|vpn\|virtual\|loopback\|other",up,mac,ipv4[] (CIDR),ipv6[],gateway,dns[],speed_mbps,default}], default_interface, local_ip, gateway, dns[], wifi:{ssid,signal (0-100),bssid,radio,band,channel,rx_mbps,tx_mbps,auth,state,interface}\|null, ssid, signal, public_ip, public:{ip,country,colo,fetched_ms}\|null, latency_ms (TCP to 1.1.1.1:443), ts}` | 15 s with subscribers, 60 s idle. Public IP is cached 10 min |
| `network.speedtest` | `{running, phase:"idle\|ping\|down\|up\|done\|error", ping_ms, jitter_ms, down_mbps, up_mbps, progress (0-1), server, error, started_ms, finished_ms}` (after a cancel: `phase:"idle", error:"cancelled"`, partial results kept) | ~4×/s during a test |

### Endpoints

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/system` | → latest `SystemSample` (409 until the first sample, ~1 s after start) |
| GET | `/system/history?points=150&since=<ms>&window_ms=600000` | → `{window_ms, interval_ms, points:[{ts,cpu,mem,cpu_temp,gpu,gpu_temp,gpu_power,rx_bps,tx_bps,battery,battery_w,disk_read,disk_write}]}`. `window_ms` ≤ 600000 reads the 2 s ring; up to 86400000 (24 h) reads per-minute averages kept in memory since agent start. Points are downsampled (averaged) to ≤ `points` (1-1500); `interval_ms` is the mean spacing of the returned points |
| GET | `/system/static` | → `{hostname, os:{family,name,version,build,kernel,arch,wsl}, machine:{vendor,model,family,bios}, cpu:{name,vendor,cores,threads}, memory:{total,swap_total}, gpus:[{name,vram,vendor,source}], boot_time_ms, agent_pid}` |
| GET | `/perf` | → `PerfState` |
| POST | `/perf/mode` | `{mode:"silent\|balanced\|turbo"}` → `PerfState`. ASUS: ATKACPI DEVS 0x00120075 (also syncs the Windows power mode overlay); otherwise the OS power mode (Windows overlay / Linux `platform_profile`). Re-applies saved custom curves for that mode |
| POST | `/perf/charge-limit` | `{limit: 20-100}` → `PerfState` (ASUS 0x00120057; Linux `charge_control_end_threshold`). Setting a limit by hand ends "charge to 100% once" |
| GET | `/perf/charge-limit/once` | → `ChargeOnce` = `{active, previous (limit to restore)\|null, until_ms\|null, started_ms\|null, revert:"unplug_or_time"}` |
| POST | `/perf/charge-limit/once` | `{hours? (1-48, default 12)}` → `PerfState` (which includes `charge_once`). Raises the limit to 100 %, then restores the previous limit after the PC is unplugged following a charge, or after `hours`. The state survives agent restarts (`system/charge-once.json`). Topic `perf.charge_once` on every change. 400 if the limit is already 100 %, 501 without charge-limit support. Actions `perf.charge_once` {hours?} and `perf.charge_once_cancel` |
| DELETE | `/perf/charge-limit/once` | → `PerfState`: restores the previous limit now |
| GET | `/battery/health-history` | → `{points:[{ts, full_wh, design_wh, cycles\|null}] (≤ 120, oldest first), last_calibrated_ms\|null (last discharge to ≤ 5 % followed by a charge to ≥ 99 %), report_ms\|null, stats:{window_days:30, days_recorded, samples, docked_pct, time_at_full_pct (≥ 98 %), avg_temp_c, peak_temp_c}, pack:{chemistry, serial}, source:"samples\|battery_report+samples"}`. Merges the agent's own daily capacity samples (one per minute; stats kept 30 days, points persisted in `system/battery-health.json`) with the history from the Windows battery report (`powercfg /batteryreport /xml`, refreshed daily). Stats fields are null until enough samples exist. 501 with no battery |
| GET | `/perf/curves?mode=` | → `{mode, cpu:FanCurve, gpu:FanCurve, limits:{points,min_temp,max_temp,min_last_pct,hot_temp,hot_min_pct}}` |
| POST | `/perf/curves` | `{fan:"cpu\|gpu", points:[{temp,pct}×8], mode?}` and/or `{cpu:[[temp,pct]×8], gpu:[[temp,pct]×8], mode?}` → `PerfState + {applied}`. Saved for the mode (default: current); written to hardware right away only when that mode is active. All curves are validated before anything is written |
| POST | `/perf/curves/reset` | `{fan?:"cpu\|gpu\|all", mode?}` → `PerfState` (the BIOS default is restored by re-selecting the mode) |
| POST | `/perf/gpu-mode` | `{mode:"eco\|standard", force?}` → `PerfState`. Returns 409 when apps use the dGPU (lists them) unless `force`. Ultimate/MUX switching is refused (it needs a reboot) |
| GET | `/processes?sort=cpu\|mem\|name\|pid\|start\|count&order=asc\|desc&filter=&limit=&group=true` | → `{total, grouped:false, processes:[{pid,parent,name,cpu,mem,user,exe,start_time_ms,status}]}` or `{total, grouped:true, groups:[{name,count,cpu,mem,pids[],exe,user}]}`. `cpu` is % of the whole machine. `filter` matches name/exe/pid |
| POST | `/processes/{pid}/kill` | `{force?}` → `{pid,name,killed,error}`. Windows always terminates; unix sends SIGTERM (SIGKILL with `force`). Critical/system processes and the agent itself → 400 |
| GET | `/processes/{pid}` | → `{pid, name, parent, parent_name, cmdline, exe, user, start_time_ms, status, threads, handles, cpu, mem, gpu, disk_read_bytes_s, disk_write_bytes_s, priority, efficiency, description, version, signer, net_rx_bytes_s, net_tx_bytes_s}` (unknown fields are null; `signer` comes from the Authenticode subject CN and is only set when the signature is valid). 404 if the process is gone |
| GET | `/processes/{pid}/history?window_ms=600000` | → `{pid, interval_ms, points:[{ts, cpu, mem, gpu?}]}`. An in-memory ring of the last 10 min. 404 if never seen |
| GET | `/processes/baselines` | → `{window_days:30, baselines:{<exe name lowercase>:{cpu_p50, cpu_p95, mem_p50, gpu_p50?, samples}}}`. Per-app log-bucket histograms take one sample per minute, decay daily (30-day half-weight), and are persisted to `system/process-baselines.json`. Only apps with ≥ 30 samples are listed |
| POST | `/processes/{pid}/suspend` · `/processes/{pid}/resume` | → `{pid, name, suspended}`. Windows `NtSuspendProcess`/`NtResumeProcess`; unix SIGSTOP/SIGCONT. Protected processes, SYSTEM/service accounts and the agent → 400. Cap `process_suspend` |
| POST | `/processes/{pid}/restart` | → `{pid\|null (new root pid, if found within ~5 s), name, restarted, previous_pid, args_kept}`. Ends every process with the same name, then starts the exe again. On Windows that goes through `explorer.exe`, so the app runs un-elevated and its original arguments are dropped (`args_kept:false`). Protected, SYSTEM or service processes → 400 |
| POST | `/processes/{pid}/efficiency` | `{on}` → `{pid, name, efficiency}`. Windows EcoQoS + IDLE priority class (`on:false` → NORMAL). 501 elsewhere. Cap `process_efficiency` |
| POST | `/processes/kill-by-name` | `{name, force?}` → `{name, killed (count), results:[KillResult]}` (case-insensitive exact name match; `.exe` optional) |
| GET | `/processes/{pid}/priority` | → `{pid, name, priority:"idle\|below_normal\|normal\|above_normal\|high"\|null}` (Windows priority class; unix `nice` mapped to the nearest class) |
| POST | `/processes/{pid}/priority` | `{priority}` → same shape. Windows `SetPriorityClass`; unix `renice` (idle 19, below_normal 10, normal 0, above_normal -5, high -10; raising needs root). `realtime` is not offered. Protected processes → 400 |
| GET | `/power` | → `power` topic payload |
| GET | `/power/plans` | OS power plans → `{plans:[{id, name, active}], active: id\|null}`. Windows: `powercfg /list` (id = scheme GUID); Linux: power-profiles-daemon (id = profile name); 501 elsewhere. Cap `power_plans` |
| POST | `/power/plan` | `{id}` (id or plan name, case-insensitive) → same as GET after switching; 404 unknown plan. Action `power.set_plan` |
| POST | `/power/{lock\|sleep\|hibernate\|restart\|shutdown\|logout\|display_off}` | `{delay_s?}` (≤ 7 days) → `{ok, action, scheduled:false}`, or with a delay the `power` payload + `ok`. A new schedule replaces the old one. Sleep/restart/… run ~0.6 s after the reply. The PC gets a desktop toast when scheduling and 1 min before |
| POST | `/power/cancel` | → `power` payload (also runs `shutdown /a` on Windows) |
| POST | `/power/keep-awake` | `{enabled, minutes? (≤ 10080), display?}` → `power` payload |
| GET | `/network` | → `network` payload (fresh) |
| POST | `/network/ping` | `{host, count? (1-20, default 4)}` → `{host,sent,received,loss_pct,times_ms[],min_ms,avg_ms,max_ms,ip}` |
| GET | `/network/devices` | → `{devices:[{ip,mac,kind,iface,hostname,vendor}]}` (ARP/neighbour table; multicast and broadcast are filtered out). `hostname` = reverse lookup (Windows resolver incl. NetBIOS/LLMNR, Linux `getent hosts`, macOS `host`), cached 10 min, ≤ 2.5 s wait (slow lookups fill the cache for next time). `vendor` from a small built-in OUI table; locally administered (randomised) MACs → `"Private"`; otherwise null |
| POST | `/network/wol` | `{mac, broadcast? (IPv4, default 255.255.255.255), port? (9)}` → `{ok,mac,broadcast,port}` |
| POST | `/network/speedtest` | → `{ok, started:true, topic:"network.speedtest"}` (409 if one is already running). The test uses Cloudflare: 10 pings, 10 s download (6 streams), 8 s upload (4 streams) |
| GET | `/network/speedtest` | → current/last `SpeedState` |
| POST | `/network/speedtest/cancel` | → `{ok, cancelled}` (`cancelled:false` when nothing was running) |
| GET | `/network/speedtest/history` | → `{results:[{ts, down_mbps, up_mbps, ping_ms, jitter_ms, server}]}`: the last 20 finished tests, oldest first (50 kept in `system/speedtest-history.json`) |
| GET | `/network/usage` | → `{today:{rx_bytes,tx_bytes}, month:{rx_bytes,tx_bytes,start:"YYYY-MM-01"}, days:[{date,rx_bytes,tx_bytes}]×30 (oldest first, zero-filled), cap_bytes\|null}`. Counted by the agent every 30 s over physical/VPN adapters (virtual adapters skipped), by local date; data before the agent was installed isn't known. 400 days kept in `system/net-usage.json` |
| PUT | `/network/usage` | `{cap_bytes\|null}` (monthly data cap for the UI) → the usage payload |
| GET | `/network/apps` | → `{apps:[{name (no .exe), pid (busiest pid), rx_bps, tx_bps (bits/s, smoothed over ~2 s), today_bytes (rx+tx since local midnight), paused, limit_bps\|null}], limit_scope:"upload"}`, busiest first (≤ 60). Windows only: Microsoft-Windows-Kernel-Network ETW session, needs the agent elevated; otherwise 501 with the reason and cap `network_apps` false |
| POST | `/network/apps/{pause\|resume\|limit}` | `{name, limit_bps?}`: same as the `network.app_*` actions |
| POST | `/network/dns` | `{host}` → `{host, results:[{server, label:"Router\|System\|Cloudflare\|Google", ms\|null, addresses[], error\|null}]}`: one A query to each of the default interface's IPv4 DNS servers (≤ 2; "Router" when it is the gateway), 1.1.1.1 and 8.8.8.8, 2 s timeout each. IP literals → 400 |
| POST | `/network/traceroute` | `{host}` → `{host, ip, hops:[{hop, ip\|null, host\|null, rtt_ms:[…]\|null}]}` (Windows `tracert -d -h 20 -w 800`, Unix `traceroute -n -q 3 -w 1 -m 20`; can take up to ~60 s). `host` = cached reverse DNS (≤ 2 s); `<1 ms` reads as 0.5. Timed-out hops have `ip:null, rtt_ms:null` |
| GET | `/system/eventlog?level=critical,error,warning&hours=24&limit=40` | → `{entries:[{ts, level:"critical\|error\|warning\|information", log, source, event_id\|null, message}]}` newest first. Windows: System + Application logs (`Get-WinEvent`; `source` drops the `Microsoft-Windows-` prefix). Linux: systemd journal (`log` = `journal\|kernel`, `event_id` null). macOS: 501. `hours` 1-720, `limit` 1-500, messages clipped to 600 chars |
| GET | `/files/roots` | → `{quick:[FileRoot], drives:[FileRoot], other:[FileRoot] (e.g. WSL home \\wsl.localhost\<distro>\home\<user>), home, separator}`, where `FileRoot = {id, name, path\|null, kind:"folder\|recent\|drive\|removable\|wsl", total, free}`. `recent` is virtual (path null): use `/files/recent` |
| GET | `/files/recent?limit=60` | → `{entries:[Entry]}` (newest files in Desktop/Documents/Downloads/…) |
| GET | `/files/list?path=&hidden=false` | → `{path, parent, entries:[{name,path,kind:"dir\|file\|symlink",size,modified_ms,hidden,ext,mime}]}` (dirs first) |
| GET | `/files/stat?path=` | → `Entry` |
| GET | `/files/search?path=&q=&hidden=false&limit=100&depth=12` | Recursive name search under `path` (all whitespace-separated terms must appear, case-insensitive; `q` ≥ 2 chars). Skips symlinks/junctions, hidden entries (unless `hidden`), and `node_modules`/`.git`/`target`/etc. Capped at 8 s / 200k entries; `limit` ≤ 500, `depth` ≤ 32. → `{path, query, results: Entry[], scanned, truncated, elapsed_ms}`, best matches first (exact name > prefix > contains, then newest) |
| GET | `/files/download?path=&inline=false` | streams the file. Supports `Range` (206/416), `ETag`, and `Content-Disposition` (attachment unless `inline`) |
| POST | `/files/upload?dir=&overwrite=false` | multipart (any number of file fields, no size limit) → `{uploaded:[{name,path,size}]}`. Writes `.name.partial` first, then renames; picks `name (1).ext` on conflicts unless `overwrite` |
| POST | `/files/mkdir` | `{parent, name}` → `Entry` |
| POST | `/files/delete` | `{paths[], permanent?}` → `{ok, deleted, permanent}`. Moves to the Recycle Bin/Trash by default. Drive roots and the home, Desktop, Documents, Downloads and Pictures folders themselves are refused |
| POST | `/files/rename` | `{path, new_name}` → `Entry` (name only, no separators) |
| POST | `/files/open` | `{path}` → `{ok, path}`: opens with the default app on the PC (Explorer/xdg-open/open) |
| GET | `/files/thumb?path=&size=256` | → `image/jpeg` thumbnail (32-1024 px, EXIF-rotated, cached). Images only, ≤ 64 MB |

All paths must be absolute. `..` and NUL are rejected, and paths are canonicalized (UNC is fine on Windows). Names are validated against Windows rules (reserved names, `<>:"/\|?*`).

### Actions

| Id | Args | Danger |
|---|---|---|
| `perf.set_mode` | `{mode}` | |
| `perf.set_charge_limit` | `{limit}` | |
| `perf.charge_once` | `{hours?}` | |
| `perf.charge_once_cancel` | — | |
| `perf.set_fan_curve` | `{cpu?:[[t,p]×8], gpu?:[[t,p]×8], mode?}` or `{fan, points:[{temp,pct}], mode?}` | ⚠️ |
| `perf.reset_fan_curve` | `{fan?, mode?}` | |
| `perf.set_gpu_mode` | `{mode:"eco\|standard", force?}` | ⚠️ |
| `process.kill` | `{pid, force?}` | ⚠️ |
| `process.kill_by_name` | `{name, force?}` | ⚠️ |
| `process.set_priority` | `{pid, priority}` | |
| `process.suspend` · `process.resume` | `{pid}` | |
| `process.set_efficiency` | `{pid, on}` | |
| `process.restart` | `{pid}` | ⚠️ |
| `power.lock` · `power.sleep` · `power.hibernate` · `power.display_off` | `{delay_s?}` | |
| `power.restart` · `power.shutdown` · `power.logout` | `{delay_s?}` | ⚠️ |
| `power.cancel` | — | |
| `power.keep_awake` | `{enabled, minutes?, display?}` | |
| `network.ping` | `{host, count?}` | |
| `network.speedtest` | — | |
| `network.speedtest_cancel` | — | |
| `network.wol` | `{mac, broadcast?, port?}` | |
| `network.dns` · `network.traceroute` | `{host}` | |
| `network.app_pause` | `{name}`: Windows Firewall block rule pair (in + out) for the app's exe, named `AlwaysOn block <name>`; persists until resumed. The app must have used the network since the agent started | |
| `network.app_resume` | `{name}`: removes the block rule and any limit | |
| `network.app_limit` | `{name, limit_bps\|null}`: Windows QoS policy `AlwaysOn <name>` (`New-NetQosPolicy -ThrottleRateActionBitsPerSecond`); Windows can only throttle **upload**. Also un-pauses | |
| `network.restart_adapter` | `{name}` (an adapter from `/network`): `netsh interface set interface … admin=disabled/enabled` (Windows only) | ⚠️ |
| `files.open` | `{path}` | |
| `files.delete` | `{paths[], permanent?}` | ⚠️ |

### Fan-curve safety rules (enforced server-side)

8 points; temps 20-100 °C strictly increasing; pct 0-100 non-decreasing; every point ≥ 80 °C must be ≥ 40 %;
last point ≥ 50 %. Curves are stored per mode in config and re-applied when the mode is selected (and on agent
start when `apply_on_start`). ASUS encoding (G-Helper compatible): 16 bytes, 8 temps then 8 pct, DEVS 0x00110024 (CPU) /
0x00110025 (GPU); defaults read via DSTS with the mode index.

### Caps

`system` (always), `gpu` (NVML or nvidia-smi found), `battery`, `fans` (ATKACPI RPM / Linux hwmon / sysinfo),
`perf` (ASUS ATKACPI or OS power mode), `fan_curves` (ASUS, curve readable), `charge_limit`, `gpu_mode` (ASUS Eco
device present), `processes`, `process_gpu` (Windows), `process_suspend`, `process_efficiency` (Windows), `power` (false
inside WSL), `files`, `network`, `speedtest`, `wol`, `network_dns`, `traceroute`, `network_usage`, `network_apps` (ETW
session running), `network_app_control` (Windows + `network_apps`), `eventlog` (Windows, Linux).
