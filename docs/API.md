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
