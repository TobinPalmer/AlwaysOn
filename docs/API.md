# AlwaysOn API contract

Base: `http(s)://<host>:7777/api/v1`. Only `/health`, `/pair/request` and `/pair/confirm` are public. Paired devices authenticate with
(`Authorization: Bearer <token>`, cookie `ao_token`, or `?token=` for WebSockets / `<img>`).

Errors: `{ "error": "message", "code": "bad_request|not_found|unsupported|conflict|unauthorized|internal" }`.
`unsupported` (HTTP 501) means "this platform / machine can't do it" — the UI hides or disables the feature.

## API tokens and additional operations

Issue a separate grant on each computer in Settings → API Tokens. Use the chosen agent's HTTPS URL plus
`/api/v1` and send `Authorization: Bearer <token>`. Never put an API token in a URL. Token administration
requires an unrestricted paired device. The generated [ReDoc reference](/api-docs.html) and
[OpenAPI document](/openapi.json) are included in every build. Run `pnpm --dir web build` after changing
the routes or this guide. Assign each new operation an explicit scope in `web/api-policy.json`.

| Method | Path | Notes |
|---|---|---|
| POST | `/devices/mac-permissions` | Unrestricted paired device on Mac only. Send action status, request or open. Request and open require a key from status. Approval happens on the Mac. |
| GET | `/perf/fan-boost` | Mac timed maximum cooling status with active, minutes and until_ms. |
| POST | `/perf/fan-boost` | On supported Macs send minutes (1–60). Requires noninteractive sudo for the fan helper. |
| POST | `/perf/fan-boost/stop` | End a Mac boost and verify automatic cooling. |
| GET | `/tokens` | List grants and available scope descriptions. Each grant includes id, name, issuer, created, expires (Unix milliseconds) and scopes. No secret or hash is returned. |
| POST | `/tokens` | Create a grant with a name of 1–40 characters, duration_seconds (60–31536000) and at least one scope. Returns 201 with the one-time token and grant. Limit 100 active grants per computer. |
| DELETE | `/tokens/{id}` | Revoke a grant immediately. Returns ok or 404. Active WebSockets close within about a second. Running jobs continue. |
| GET | `/auth/me` | Identify the paired device by id and name. |
| POST | `/auth/logout` | Revoke the current device and clear the pairing cookie. |
| POST | `/pair/blocked` | Block pairing requests from an IP address. |
| DELETE | `/pair/blocked/{ip}` | Allow pairing requests from this address again. |
| DELETE | `/pair/invite` | Cancel an outstanding pairing invitation. |
| POST | `/automations/compile` | Validate a workflow without saving or running it. Send {"source":"…"} and review the returned automation and dangerous action IDs before POST /automations. See [language guide](/workflow.txt). |
| POST | `/actions/{id}` | Run a registered action. GET /actions supplies the supported ids and arguments. Treat this scope as full machine access. |
| GET | `/coffeebean/latest-email` | Sync the saved inbox for the supplied email and fetch its latest message. |
| GET | `/saltstraw/latest-email` | Sync the saved inbox for the supplied email and fetch its latest message. |
| GET | `/insomnia` | List saved Insomnia Cookies account profiles, suggested_email and total_created. |
| POST | `/insomnia/open-account` | Send `{account_id,device,device_reset_ms,switch_account?}` to sign into Insomnia on the selected Android session. Returns `{instance,state}`. Only set switch_account after confirming a change of user. Managed inboxes supply the fresh email code automatically. |
| POST | `/insomnia/signup` | Start registration with a personal email or managed inbox_address. Set auto_rent to false and supply a phone to avoid paid SMS rental. Check pending accounts before retrying. |
| GET | `/insomnia/inbox` | Supply email to sync a managed inbox. Add id to read a saved message. |
| POST | `/insomnia/confirm` | Verify the pending account_id with a four-digit code string. |
| POST | `/insomnia/resend` | Request a new telephone verification code for the pending account_id. |
| GET | `/insomnia/otp/{id}` | Read the pending SMS rental status and code when available. A personal number returns rented=false. |
| POST | `/insomnia/signout` | Mark the selected account as signed out locally. Retains its saved token for future sign-in. |
| GET | `/insomnia/user/{id}` | Fetch current user details for a signed-in account. |
| POST | `/insomnia/birthday/{id}` | Update the account birthday using YYYY-MM-DD. |
| DELETE | `/insomnia/accounts/{id}` | Remove the specified account from the active local ledger. |
| DELETE | `/android/instances/{id}` | Remove the selected emulator instance. |
| GET | `/android/instances/{id}/screenshot` | Capture a still image of the running emulator. |
| POST | `/android/instances/{id}/stop` | Stop the selected Android emulator. |
| GET | `/shell/jobs/{id}` | Fetch status and up to 2,000 retained output lines. A waiting job can accept piped stdin. |
| DELETE | `/shell/jobs/{id}` | Forget a finished job. Cancel running jobs first (409). |
| POST | `/shell/jobs/{id}/cancel` | Request cancellation. Returns the job summary and ok. Finished jobs are unchanged. |
| POST | `/media/{cmd}` | Use play, pause, toggle, next, previous or seek. Send position_s for seek. |
| GET | `/airpods` | Read available AirPods connection and battery information. |
| POST | `/bluetooth/disconnect` | Disconnect a Bluetooth device. |
| GET | `/calendar` | Read events from configured calendar sources. |
| POST | `/calendar/refresh` | Refresh configured calendars. |
| POST | `/miner/coin/{id}/{action}` | Start, stop, restart, pause or resume a single configured coin. Use lowercase action names. |
| POST | `/miner/compat/{action}` | Compatibility endpoint for start or stop. Check ok and message in the response. |
| GET | `/miner/locked-in` | Inspect locked-in mining mode. |
| POST | `/miner/locked-in` | Change locked-in mode with enabled. |
| POST | `/network/apps/{op}` | Pause, resume or limit an application. The limit operation takes limit_bps. |
| POST | `/power/{op}` | Request a power action such as sleep, lock, restart or shutdown. Check GET /power for supported actions and pending schedules. |
| POST | `/timeline/mutes` | Add a mute rule for matching timeline events. |
| DELETE | `/timeline/mutes/{id}` | Remove a timeline mute rule. |
| GET | `/tracker/settings` | Read BoilerTracker reminder preferences. |
| PUT | `/tracker/settings` | Update BoilerTracker reminders and connection settings. |
| POST | `/tracker/test` | Test the configured connection by fetching assignments. |
| POST | `/usage/ai/refresh` | Refresh usage for configured AI accounts. |
| POST | `/usage/codex/reconnect` | Reconnect the configured Codex account. |
| GET | `/usage/cpx` | Check whether the CPX helper is available. |
| POST | `/usage/cpx` | Prepare a supported GUI operation and receive a short-lived single-use ticket. |
| WS | `/usage/cpx/session` | Present the ticket in the initial JSON message using the same credential that requested it. |
| GET | `/vpn/cyberghost/config` | Read CyberGhost configuration. On macOS returns native service or app status. |
| PUT | `/vpn/cyberghost/config` | Update the Windows CyberGhost OpenVPN configuration. Configure macOS in the native app. |
| POST | `/vpn/cyberghost/test` | Test CyberGhost connectivity. On macOS reads connection controls without toggling. |
| POST | `/vpn/revert/{token}/{action}` | Use keep or undo with a pending VPN change ticket. This path parameter is not an API credential. |
| GET | `/vpn/settings` | Read VPN preferences. |
| PUT | `/vpn/settings` | Update VPN preferences. |
| GET | `/weather/geocode` | Search for locations by name. |
| GET | `/weather/history` | Fetch weather history for a location. |
| PUT | `/weather/notify` | Change weather notification preferences. |
| POST | `/weather/refresh` | Refresh the configured forecast. |
| POST | `/windows/{id}/{action}` | Use focus, close, minimize, maximize or restore on the selected window. |

## CLIProxyAPI Codex accounts

| Method | Path | Notes |
|---|---|---|
| GET | `/usage/codex/accounts` | Local CLIProxyAPI v8 account status. Returns `{checked_ms, attempted, accounts: [{label, state, reset_ms}]}` with masked labels and the observed 300-minute reset when available. |
| POST | `/usage/codex/ping` | Requires `{"confirm":true}`. Starts one concurrent, account-specific CLIProxyAPI inference verification per available Codex login. Returns the same report shape with per-account outcomes. Overlapping requests return 409. |

## Coffee Bean and Salt & Straw accounts

These account-ledger routes are authenticated. `DELETE` removes the selected account from the active
ledger and keeps its credentials in the module's private deleted-account backup so a mistaken swipe can
be recovered by an operator. The response includes the removed email and backup count.

| Method | Path | Notes |
|---|---|---|
| GET | `/account-defaults` | Read the profile and signup preferences for this computer. |
| PUT | `/account-defaults` | Save a complete profile. An empty username combines ASCII letters and digits from both names for Insomnia DuckMail suggestions. Birthday uses YYYY-MM-DD. Insomnia uses it when use_birthday is true, otherwise today plus birthday_days (0–365). |
| GET | `/mail/settings` | Read the provider for new inboxes on this computer. Defaults to DuckMail. |
| PUT | `/mail/settings` | Send `{"provider":"duckmail"}`, `{"provider":"dropmail"}` or `{"provider":"agentmail"}`. Checks availability before saving. Existing inboxes stay with their original provider. |
| GET | `/stats` | Returns `coffeebean` and `saltstraw`, each with `total` and `years` including archived accounts. |
| GET | `/coffeebean` | Active Coffee Bean accounts, `total_created` including backups, and account-generation state |
| POST | `/coffeebean/signup` | Creates a Coffee Bean account and inbox |
| POST | `/coffeebean/apk` | `{device,device_reset_ms}` → starts the emulator if needed, grants location, launches the Coffee Bean app and starts the 30-minute idle-reset timer. Returns the updated `Instance`. |
| POST | `/coffeebean/sign-in-screen` | Send `{device,device_reset_ms,email,action}` for the active account. `navigate` opens Log In and returns `ready` with normalized field bounds. `fill_email` fills both saved credentials. `auto` submits them and reports `signed_in` for the member dashboard, `verification` for email verification, or `auto` if the outcome is still unknown. `filled` means the form still needs submission. `occupied` protects existing input. |
| POST | `/coffeebean/open-account` | `{email,device,device_reset_ms}` → binds the saved account to that phone session (refusing a phone already in use) and launches the Coffee Bean app. Returns `{instance,account}`. |
| POST | `/coffeebean/open-verification` | `{device,device_reset_ms,message_id?}` loads the trusted link from the specified saved message or latest verification email in an isolated background Android WebView, then retries sign-in. Returns the app screen `state`. Only `signed_in` confirms the member dashboard. The client never supplies a URL. |
| GET | `/coffeebean/inbox?email=…` | Sync the account and list saved messages newest first. `verification` contains the latest trusted Coffee Bean link or null. `complete=false` indicates an incomplete sync. Add `&id=…` to read a saved message with HTML and plain text. |
| DELETE | `/coffeebean/accounts/{email}` | Removes one active Coffee Bean account |
| GET | `/saltstraw` | Active Salt & Straw accounts, archived device sessions, location state and `sign_in_screen` indicating whether the agent includes the Android sign-in shortcut. |
| GET | `/saltstraw/inboxes` | Lists AgentMail addresses excluding saved and archived Salt & Straw accounts. Requires the `agentmail` token scope or a paired device. |
| POST | `/saltstraw/signup` | Creates an account and inbox with `{first_name,last_name,email?,existing_inbox?,device,device_reset_ms}`. Set `existing_inbox:true` and supply an address from the list to link its mail instead. API tokens need both `saltstraw` and `agentmail` for this option. The device is the selected instance ID. Use its `last_reset_ms` for the reset timestamp. |
| POST | `/saltstraw/apk` | `{device,device_reset_ms}` starts or resumes that emulator, opens the APK and returns the running instance. A successful launch schedules a full reset of this emulator, including all apps on shared phones, after 30 minutes without input. |
| POST | `/saltstraw/open-account` | `{email,device,device_reset_ms}` opens a saved account on its assigned phone or, after reset or deletion of that phone, on a free one. Returns `{instance,account}` after launch with the same idle timer as `/apk`. Unknown emails return 404. Stale or occupied targets return 409. Reassigning an inbox requires a fresh sign-in email and user confirmation. No signup occurs. |
| POST | `/saltstraw/sign-in-screen` | Send `{device,device_reset_ms,email,action}` for the active account and running device. `navigate` opens the form and returns `{state:"ready",field:[left,top,right,bottom]}` in normalized screen coordinates or `menu` if the account menu is open without a login option. After a tap in that rectangle, `fill_email` fills the focused, empty login field with the saved email and returns `filled`. `auto` runs the whole pipeline in one instrument pass: it navigates to the login form, focuses the empty email field, fills it with the saved email and clicks Continue, returning `{"state":"auto"}`. `fill_email` and `auto` can return `occupied` for existing text. `cards` opens Saved Cards for manual entry. `add_card` opens Saved Cards, fills the add-card form with a freshly generated synthetic Visa test PAN (Luhn-valid, generated agent-side) plus fixed expiry, CVV and ZIP constants, taps Save and returns `card_added`, `card_occupied`, `card_added_unverified` or `card_manual`; a confirmed `card_added` is persisted on the account. `scoop` navigates to Single Scoop for Abbot Kinney pickup. `cart` adds the selected single scoop once and opens the cart for review. |
| POST | `/saltstraw/sign-in` | On a user tap, send `{email,device,device_reset_ms,message_id}` using the inbox’s `sign_in_id`. Rechecks the inbox, account and running device before opening the official link in Salt & Straw. `{opened:true}` confirms Android accepted the link. The app determines whether sign-in succeeded. |
| GET | `/saltstraw/rewards?email=…` | Named rewards for the selected account, or null for an unknown format. |
| GET, POST | `/android/instances` | List emulators or create one. Set `salt_straw_only` to true for a dedicated emulator. |
| GET | `/android/instances/{id}` | Read the stored instance without waking the emulator. `idle_reset.state` is `off`, `waiting` (with `at_ms` in Unix milliseconds), `resetting` or `failed`. `salt_location_granted` records the last setup check for both foreground permissions, or null before the first check. `notifications_granted` records whether all eligible apps had notification access at setup or reset, or null before that check. |
| POST | `/android/instances/{id}/start` | Start an existing emulator. With `?background=true`, boot without extending any pending idle reset deadline. This does not open an APK or start a reset timer. |
| POST | `/android/instances/{id}/input` | Send a tap, swipe, key or text. Include `expected_reset_ms` to reject input from a previous session. Input extends a pending deadline. Screenshots, stream frames and keepalives do not. |
| WS | `/android/instances/{id}/stream` | Binary JPEG frames. Client sends `ack` per frame, `keepalive` while idle, or an array of all active fingers with `id` (0–9) and normalized `x`, `y`. An empty array lifts all fingers. |
| POST | `/android/instances/{id}/reset` | Destructive. Requires `confirmation` equal to `RESET_DEVICE_DATA` and `expected_reset_ms` equal to the displayed instance's `last_reset_ms`. Returns the new instance after a successful factory reset and installation. |
| GET | `/saltstraw/inbox?email=…` | Sync the account and list saved messages newest first. An optional `sign_in_id` identifies the latest eligible sign-in message for up to ten minutes. `complete=false` indicates an incomplete sync. Add `&id=…` to read a saved message with HTML and plain text. |
| DELETE | `/saltstraw/accounts/{email}` | Removes one active Salt & Straw account |
| — | — | Salt & Straw **Swap** switches between existing phone sessions. When a new account is needed, the other phone is preselected and signup requires **Create account & open app**. Refresh both reset timestamps to invalidate stale account associations. |
| GET | `/saltstraw/menu` | Live Abbot Kinney pickup scoops with prices, modifier groups, selection limits, available options and ordering URL. |
| POST | `/saltstraw/cart/items` | `{email, cart_id, item_id, options, price_cents}` adds one scoop to a pending pickup cart and requests validation. An empty cart_id uses the saved account cart first, then order history if unlinked. An explicit ID replaces the saved link after verification. Repeat option IDs for quantities. Returns confirmed, validated and total. Check Thanx before retrying. No checkout. |
| POST | `/saltstraw/order` | `{device,device_reset_ms,coupon?}` → builds one default single-scoop pickup cart for the account on that phone session, then drives the in-app checkout with the temporary helper: it applies the optional coupon code and advances toward payment. Returns `{cart:{confirmed,validated,total},screen:{state}}`. `state:"card"` means the checkout stopped at the card-entry step without submitting the order; the user completes payment in the app. |

## Core

| Method | Path | Notes |
|---|---|---|
| GET | `/health` | `{ok, app, version, name, hostname, addr, machine_id, platform}` (public). `name` = configured PC name, `hostname` = OS host name, `addr` = primary LAN IPv4 (or null), `machine_id` = random per-install id (uuid in `<data>/machine-id`, not derived from hardware), `platform` = `windows\|macos\|linux`. Used by the PWA to discover and dedupe computers on the tailnet. Callers presenting a valid device token additionally get `mac` (preferred Wake-on-LAN MAC: wired first, or null) and `wake:{macs:[{mac, kind, name}], lan_ip}` so a relay can wake this PC later; anonymous callers never see hardware addresses |
| POST | `/pair/request` | `{device}` → `{request_id}`; PC shows a toast with a 6-digit code. 409 "Pairing isn't available from this network." when the caller's address is on the pairing block list (no toast, no timeline entry) |
| POST | `/pair/confirm` | `{code, device, request_id?}` → `{token, device_id}` + cookie. Same block-list check |
| POST | `/pair/revoke` | (authed) → `{ok, revoked}`: invalidates every outstanding code (phone requests, `alwayson pair` codes, invites); paired devices stay signed in. Action `pairing.revoke_codes` |
| GET | `/pair/blocked` · POST · DELETE `/pair/blocked/{ip}` | (authed) `{blocked:[{ip, at, by, network}]}`. POST `{ip}` → `{ok, ip}` (single IPv4/IPv6 address, IPv4-mapped folded; 400 otherwise; max 500 → 409); DELETE → `{ok}` (404 if not blocked). Blocked addresses can't request or confirm pairing; already-paired devices are unaffected. Address = TCP peer (`X-Forwarded-For` only from loopback). Stored in `devices.json`. Action `pairing.block {ip}` ⚠️ |
| POST | `/pair/invite` | (authed) → `{code, expires_in: 300, url}`: a one-time code a paired phone can show/share so another phone pairs without a toast on the PC. `url` = `http://<lan ip>:<port>/#/pair?code=…`. A new invite replaces the previous one; `DELETE /pair/invite` revokes it |
| GET | `/auth/me` · POST `/auth/logout` | |
| GET | `/devices` | `{devices:[{id, name, created, last_seen, user_agent, current, last_ip, last_network, last_location, permissions:{camera, mic, screen}}], security:{rotation_days, stale_days}}`. `permissions` false = that device gets 403 `{error, code:"forbidden", permission}` from the routes that capture it: camera → `/camera/snapshot`, `/stream/camera`, action `camera.snapshot`; mic → `/stream/mic`; screen → `/screen/shot`, `/stream/screen`, action `screen.screenshot` (device lists, remote input, talkback, PC-sound loopback and server-side AI attachments `/ai/vision` / `/ai/chat {kind:"screen"\|"camera"}` are not covered). `last_ip` = peer address of the last authenticated request (`X-Forwarded-For` only honoured from loopback); `last_network` = `lan\|tailscale\|remote` classified from it; `last_location` always null (no GeoIP). `rotation_days` null (tokens don't rotate); `stale_days` from config `[security] stale_days` (unset = never) — devices unseen for longer are unpaired hourly (timeline entry) |
| PATCH | `/devices/{id}` | `{name?, permissions?: {camera?, mic?, screen?}}` (name 1-40 chars, no control chars; permission `false` denies, `true` allows again) → device. 404 unknown id. Action `devices.set_permission {device (id or unambiguous name), camera?, mic?, screen?}` ⚠️ → `{ok, device}`; changes write an `auth` timeline entry |
| DELETE | `/devices/{id}` | unpair (also drops its timeline ack state and push subscriptions) |
| GET | `/info` | `{name, hostname, os, version, caps: {<cap>: bool}, wsl, started, machine_id}` (`started` = agent start, epoch ms) |
| GET | `/summary` | One-shot status card for the PWA's Computers screen (polled every 5 s for computers that aren't on screen, instead of a WebSocket): `{machine_id, name, hostname, platform, version, started, uptime_s, idle_s, cpu:{usage, temp_c, name}, mem:{percent}, gpu:{name, usage, temp_c, power_w}\|null, battery:{percent, state, plugged, time_to_empty_s, time_to_full_s}\|null, miner:{state, message, power_w, coins:[{id, symbol, device, state, hashrate_text}], net_daily_usd}\|null, mac (= `wake.macs[0].mac`: preferred WoL MAC, wired first; null if unknown), wake:{macs:[{mac, kind: ethernet\|wifi, name}] (wired first), lan_ip}, caps:{miner, battery, gpu, wol}, ts}`. Built from the cached hub topics (no extra sampling) |
| GET | `/snapshot` | latest value of every hub topic `{topic: data}` |
| GET | `/timeline?limit=&since=&before=&source=&level=&q=&acked=&muted=` | `{entries:[{id, ts, level, source, title, detail?, acked, muted}], unread}` newest first. `limit` 1-500 (default 100); `since`/`before` epoch ms (exclusive); `source`/`level` comma lists; `q` case-insensitive substring of title/detail/source; `acked=false` only entries the calling device hasn't reviewed (`true` the opposite); `muted=false` hides muted entries. `unread` = warning/error entries in the in-memory ring (last 500) that this device hasn't acked and that aren't muted. Ack state is per paired device |
| POST | `/timeline/ack` | `{ids?: [id], all_before_ms? (alias before_ts), acked? = true}` → `{ok, count, unread}`. `all_before_ms` marks everything up to that time; `acked: false` un-acks the listed ids. Emits `timeline.ack {device, count, unread}` |
| GET | `/timeline/{id}` | one entry (memory, then the JSONL log) with `acked`/`muted`; 404 "That event is no longer in the timeline" |
| GET | `/timeline/days?since=&until=` | `{days:[{date: "YYYY-MM-DD", count, attention}]}` ascending, local time zone, read from the timeline log file (default `since` = 62 days ago). `attention` = unacked, unmuted warning/error entries |
| GET | `/timeline/mutes` · POST · DELETE `/timeline/mutes/{id}` | `{rules:[{id, source, match, label, created_ms}]}`. POST `{source, match, label?}` → the rule (an identical existing rule is returned instead of a duplicate; max 200 → 409); DELETE → `{ok}` (404 "No such rule"). An entry is muted when `source` equals and the entry title's *kind key* (digit runs replaced by `#`, like the PWA's `kindKey`) equals `match`. Muted entries are flagged `muted`, excluded from `unread`/`attention`, and never pushed. Stored in config `[timeline] mutes` |
| GET | `/actions` · POST `/actions/{id}` | registry; body = args JSON → `{ok, result}` |
| GET | `/push/vapid` | `{public_key}`: base64url P-256 VAPID application server key (created on first use, `<data>/push_vapid.key`) for `pushManager.subscribe({applicationServerKey})` |
| POST | `/push/subscribe` | `{subscription:{endpoint, keys:{p256dh, auth}}, categories?: ["temps","miner","updates","camera","offline"] (default all), quiet?: {from:"HH:MM", to:"HH:MM", tz?}, recap?: {morning, evening, tz?}}` → `{ok, id}`. Re-subscribing the same endpoint updates it. `endpoint` must be a public https URL (no IP literals/localhost); keys must be a 65-byte P-256 point + 16-byte auth secret; `tz` = IANA name (default: PC zone). Bound to the calling device (dropped when it is unpaired). Max 20 |
| DELETE | `/push/subscribe?endpoint=` | → `{ok, removed}`: the caller's subscription for that endpoint (all of the caller's when omitted) |
| GET | `/push/subscriptions` | `{subscriptions:[{id, device, mine, service (push service origin), categories, quiet, recap, created_ms, last_ok_ms, failures}]}` |
| POST | `/push/test` | → `{ok, sent}` to the caller's subscriptions; 400 when it has none, 500 when every push service rejected it |

**Web Push:** RFC 8291 `aes128gcm` + RFC 8292 VAPID (ES256), `ring` crypto, sent with the agent's HTTP client
(TTL `[push] ttl_s`, default 4 h; VAPID `sub` = `[push] subject`). Payload (service-worker `push` event, JSON):
`{title, body, tag, url, level, source, category, ts}` — the SW should `showNotification(title, {body, tag, data:{url}})`
and open `url` on `notificationclick`. Pushed: hub `alert`s, plus timeline warnings/errors whose category is one of
the five toggles; an alert is delivered when its category is enabled on the subscription (categories outside the
five — "other" — always go through), outside quiet hours, not muted by a timeline mute rule, ≤ 30/h per
subscription, and the same title only once per 2 min. Categories: `miner` (source contains miner), `updates`
(packages), `camera` (camera/motion), `temps` (thermal sources or temperature words), `offline` (sleep/shutdown/
hibernate power entries). 404/410 from the push service drops the subscription. **Daily recap:** with
`recap.morning` / `recap.evening`, a deterministic summary of the timeline (last 11 h / 13 h: event count, warnings
and errors by source, the device's unread count, latest warning) is pushed at 08:00 / 21:00 in `recap.tz` (sent up
to 90 min late if the agent was asleep; once per slot). Actions `push.test`, `push.recap {period?: morning\|evening}`, `timeline.digest.send {hours?: 1-168 (24)}` → `{ok, sent, hours}`
("Daily digest — {pc}" summary of the last `hours` to every subscription now, regardless of recap toggles / quiet hours;
tag `ao-recap-digest`; 400 with no subscriptions, 500 if every push service rejected it).
Caps `push`, `push_recap` (always true), `push_subscribed` (≥ 1 subscription).
| WS | `/ws` | see below |

### WebSocket `/ws`
Client → `{"op":"sub","topics":["system","miner","packages.*"]}` / `unsub` / `ping`.
Server → `{"t": topic, "d": data, "ts": ms}`. On subscribe the cached latest value is sent immediately.

### Multiple computers & CORS
The PWA served by one agent (e.g. `https://laptop.tailnet.ts.net`) talks to the user's other agents
directly with absolute URLs and a per-computer bearer token (pairing: `POST {url}/api/v1/pair/request`
→ code on that computer → `POST {url}/api/v1/pair/confirm`). Every agent therefore answers CORS for:
- `https://*.ts.net` (any port), `https://localhost[:port]`, `http://localhost[:port]`, `http://127.0.0.1[:port]`;
- anything in config `[server] allowed_origins = ["https://pc.example.com", "https://*.example.org"]`
  (exact origins or `scheme://*.domain`; `"*"` allows any origin). Read per request — no restart needed.

Allowed methods GET/POST/PUT/PATCH/DELETE/OPTIONS; request headers `Authorization, Content-Type, Accept,
Cache-Control, Last-Event-ID`; exposed `Content-Disposition, Content-Length, Retry-After`; preflight cached
24 h; no credentials (cross-origin calls use the bearer token, never the cookie). WebSockets don't check
`Origin` (auth is the `?token=`). `/pair/request` stays rate-limited.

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
| GET | `/media/lyrics` | → `{synced, lines:[{t_s, text}]}` for the current track from LRCLIB (lrclib.net: exact match on title/artist/album/duration, then a search picking the closest duration). Synced LRC lines (`t_s` seconds, `text` "" = instrumental gap) when available, else plain lyrics (`synced:false`, every `t_s` 0). 404 when nothing is playing or LRCLIB has none (instrumental included). Fetched only on request (title/artist/album/duration go to lrclib.net); cached in memory per track, including misses. Cap `media_lyrics` (= `media`) |
| POST | `/media/{play\|pause\|toggle\|next\|previous\|seek}` | seek: `{position_s}` → `{ok}` |
| POST | `/media/shuffle` | `{on?}` (omit = toggle) → `{ok, shuffle}`. Windows: GSMTC `TryChangeShuffleActiveAsync`; macOS: Spotify / Music via AppleScript. 501 when the player doesn't expose shuffle (topic has no `shuffle`), 409 when it refuses |
| POST | `/media/repeat` | `{mode: "off"\|"all"\|"one"}` → `{ok, repeat}` (400 `mode must be off, all or one`). GSMTC `TryChangeAutoRepeatModeAsync` (List/Track) / AppleScript |
| POST | `/media/sleep` | `{minutes \| null}` (fractional ok, capped at 600; null/0 = cancel) → `{ok, sleep_ends_ms \| null}`. Pauses playback when it fires (timeline source `media`); replacing the timer cancels the old one. In memory (lost on restart). "End of song" = `minutes` = time left in the track. Cap `media_sleep` |
| POST | `/media/like` | 501 (cap `media_like` false): saving to Liked Songs needs the Spotify Web API (OAuth); AlwaysOn has no Spotify account connection |
| POST | `/media/play` | `{uri?, context_uri?, shuffle?}` → `{ok, opened, playing: null, context: null}`. No `uri`/`context_uri` = plain resume (`{ok}`). Otherwise `uri` (else `context_uri`) must be a `spotify:` URI or an `open.spotify.com` link (normalized to `spotify:kind:id`, 400 otherwise) and is opened with the Spotify app's URI handler (explorer.exe / `open` / `xdg-open`, as `/open-url`): Spotify navigates to it; whether playback starts is up to Spotify. `shuffle` is applied best-effort ~1.5 s later via `/media/shuffle`. Cap `media_play_uri` |
| GET | `/media/library?source=` · `/media/library/list?uri=` · `/media/library/search?q=` | 501 (cap `media_library` false): browsing / searching the Spotify library needs the Spotify Web API (OAuth); no credentials exist |
| GET | `/audio` | → `AudioState` |
| POST | `/audio/volume` | `{value: 0..1}` or `{delta: -1..1}` → `{ok, volume}` |
| POST | `/audio/mute` | `{muted?}` (omit = toggle) → `{ok, muted}` |
| POST | `/audio/mic-mute` | `{muted?}` (omit = toggle) → `{ok, mic_muted}` (default capture device) |
| POST | `/audio/device` | `{id}` → switch default output (IPolicyConfig, undocumented API) |
| POST | `/audio/session` | `{id, volume?: 0..1, muted?}` → `{ok, session}`; per-app volume (IAudioSessionManager2). 404 when the session has ended. Setting a volume > 0 also unmutes unless `muted` is given |
| POST | `/audio/session/output` | `{id, device_id?}` → `{ok, id, output}`: send that app's audio to an output device (`device_id` omitted/empty = follow the default again). Windows: Settings' per-app "App volume and device preferences" through the undocumented `IAudioPolicyConfig` (persisted per app by Windows; applied for the console + multimedia roles). 400 for system sounds, 404 unknown session/device, 501 + cap `audio_app_output` false where unavailable (macOS, Linux, pre-1803 Windows) |
| GET | `/audio/auto-switch` | `{rules:[{id, name, enabled, trigger?, device_id?, app?}], ask}`. Learned rules (`{id, name, enabled}`, id = output device id): one per output device the agent has ever seen (new devices are added disabled). When a device with an enabled rule connects it becomes the default output; when it disconnects the previous default comes back (unless you picked a device by hand meanwhile). Custom rules carry `device_id` + `trigger`: `connect` (as above), `call` (a call app — Teams, Zoom, Discord, Slack, Skype, Webex, WhatsApp, Telegram, Signal… or a browser, for Meet / web calls — is recording from a mic: Windows active capture sessions; cap `audio_switch_call`) or `app` (an audio session whose name or exe matches `app`, e.g. `"Discord"` / `"Discord.exe"`; cap `audio_switch_app`). The first enabled custom rule whose trigger holds and whose device is connected switches the default output; when it stops holding the previous default comes back (unless the default was changed meanwhile). `ask: true` sends an `alert` (`action: {action:"audio.set_device", args:{id}}`) instead of switching. Timeline source `audio`. Config `[audio_switch]`. Cap `audio_auto_switch` |
| PUT | `/audio/auto-switch` | `{rules?: [{id, enabled, name?, trigger?, device_id?, app?}], ask?}` → same as GET. Learned rules get `enabled` per listed id (not listed = disabled); entries with `device_id` replace the custom rules (so the list adds and deletes them; empty `id` → `{device_id}:{trigger}[:{app-slug}]`). 400 for an `app` rule without `app`; 501 for `call` / `app` rules when their cap is false |
| GET/PUT | `/mic/alerts` | 501 (cap `mic_alerts` false): background sound recognition would need an always-open mic (the agent only opens it while someone listens) and a sound-classification model |
| GET | `/display` | → `{brightness: 0..1 \| null (built-in panel), monitors:[{id, name, internal, primary, width, height, size_in: null, panel: null, vrr: null, brightness: 0..1\|null, brightness_via: "wmi"\|"ddc"\|null, hz, modes:[hz] (ascending, at the current resolution + depth), hdr_supported, hdr, auto_hz? (built-in only: AC = max / battery = 60 policy on)}], advanced_optimus: null}`. `id` = GDI name without `\\.\` (e.g. `DISPLAY1`). Windows: `QueryDisplayConfig` (names, built-in = internal/embedded output technology, Advanced Color state) + `EnumDisplaySettingsEx` (modes); external brightness via DDC/CI (VCP 0x10, cached and re-read every 10 polls, null when the monitor doesn't answer). `size_in` / `panel` / `vrr` aren't read (always null); `advanced_optimus` is null (unknown). Falls back to `{brightness}` where display enumeration is unsupported (macOS, Linux) |
| POST | `/display/brightness` | `{value: 0..1, monitor?}` → `{ok, brightness, monitor?}`. No `monitor` = built-in panel (WMI); an external monitor → DDC/CI `SetVCPFeature(0x10)` (501 if it doesn't speak DDC/CI). `monitor` = id or name (case-insensitive); 404 unknown |
| POST | `/display/refresh` | `{hz, monitor?}` → `display` payload. `ChangeDisplaySettingsEx` with `CDS_TEST` first, then `CDS_UPDATEREGISTRY` (persists). 400 for a rate not in `modes`, 409 if Windows rejects the mode. Default monitor = built-in, else primary. Action `display.set_refresh` |
| POST | `/display/hdr` | `{on, monitor?}` → `display` payload. Windows Advanced Color via `DisplayConfigSetDeviceInfo(DISPLAYCONFIG_SET_ADVANCED_COLOR_STATE)` (what Settings' "Use HDR" toggles). 501 when `hdr_supported` is false. Action `display.set_hdr` |
| POST | `/display/auto-refresh` | `{enabled, monitor?}` → `display` payload. Built-in display only (501 for externals): while on, every 15 s the panel is put on its highest rate on AC and 60 Hz on battery (else the lowest rate ≥ 48 Hz). Persisted in `<data>/display.json`. Note: Armoury Crate's "Panel Power Saver" does the same and may fight it — use one. Action `display.set_auto_refresh` |
| POST | `/display/advanced-optimus` | 501 (cap `advanced_optimus` false): NVIDIA exposes no public API for the Advanced Optimus / dGPU-direct display switch |
| GET | `/clipboard` | → `{kind:"text",text,truncated} \| {kind:"image",image:dataURL,width,height} \| {kind:"empty"}` |
| GET | `/clipboard/image` | → PNG |
| POST | `/clipboard` | `{text}` or `{image: base64/data URL (png/jpeg)}` |
| GET | `/clipboard/history` | → `{entries:[{id, ts, kind:"text"\|"image", text?, chars?, width?, height?, source_app}], max:25}`, newest first. In memory only (cleared on restart); text cut to 4000 chars (`chars` = full length); images keep a ≤ 512 px JPEG thumbnail (alpha composited on white); `source_app` = exe file name of the app that copied it (Windows: clipboard owner window's process, else the foreground window's; macOS: the frontmost app; `ao-agent.exe` for clips set through the API; null when unknown / Linux); identical clips move to the top. Clips that password managers mark private (Windows `ExcludeClipboardContentFromMonitorProcessing` / `Clipboard Viewer Ignore` / `CanIncludeInClipboardHistory`) are never recorded. Cap `clipboard_history` |
| DELETE | `/clipboard/history` | clear → `{ok}` |
| POST | `/clipboard/history/{id}/copy` | put a text clip back on the clipboard → `{ok}`; 404 unknown id |
| DELETE | `/clipboard/history/{id}` | → `{ok}`; 404 unknown id |
| GET | `/clipboard/history/{id}/thumb?size=160` | → JPEG thumbnail of an image clip, longest side `size` (32-1024, never upscaled past the stored 512 px); 404 "no such image" |
| POST | `/notify` | `{title, body, actions?: [label] (≤ 5), reply_input?: bool}` → `{ok, id, interactive}`. Windows: WinRT toast with buttons / a reply box when `interactive` (cap `notify_actions`); a button press emits `notify.reply {id, reply: label, at_ms, by}`, a typed reply the same with the text, and delivery/clicks/dismissals emit `notify.status {id, status: delivered\|seen\|dismissed, at_ms}` — both also update the history entry with that `id`. Only received while the agent that showed the toast keeps running (no COM activator: a click after an agent restart just opens the app). Elsewhere a plain notification and caps false |
| GET | `/notify/history` | → `{entries:[{id, mode: notify\|speak\|link\|clip\|drop, title?, text, rate?, voice?, actions?, reply_input?, reply?:{text, at_ms, by}, status?, status_at?, device?, dest?, size?, at_ms}], max:50}` newest first (Send-to-PC log, `<data>/desktop/notify.json`) |
| POST | `/notify/history` | entry object (same shape; `id` optional, re-posting an id updates it; text ≤ 5000) → `{entry}`. Early replies/receipts for that id are merged in |
| DELETE | `/notify/history` · `/notify/history/{id}` | → `{ok}` / `{ok, removed}` |
| GET | `/notify/scheduled` | → `{scheduled:[{id, at_ms, mode: notify\|speak\|link\|clip\|attention, title?, text, rate?, voice?, actions?, reply_input?, vol?, repeat?: daily\|weekdays\|weekly, device?}]}` soonest first |
| POST | `/notify/schedule` | `{at_ms (30 s – 30 days ahead), mode, text, …}` → `{scheduled}` (max 100). The agent runs it at `at_ms` (10 s tick) even with the phone offline: notify = toast, speak = TTS, link = open URL (same allow-list as `/open-url`), clip = clipboard, attention = find-pc style alert (`vol`). `repeat` reschedules to the next day / weekday / week; a run missed by > 30 min (PC asleep) is skipped with a timeline entry |
| PATCH | `/notify/scheduled/{id}` | partial `Sched` → `{scheduled}` (merged and re-validated; 404 unknown id) |
| DELETE | `/notify/scheduled/{id}` | → `{ok, removed}` |
| GET/PUT | `/notify/phrases` | quick phrases `{<group>: [string]}` (≤ 20 groups, ≤ 50 per list, ≤ 300 chars) → GET the object / PUT `{ok}` |
| POST | `/speak/stop` | → `{ok, stopped}`: stops any TTS still talking (cap `tts_stop`, Windows/macOS) |
| POST | `/speak` | `{text, rate?: -10..10, voice?}` → TTS (System.Speech; `say` on macOS), returns immediately |
| GET | `/tts/voices` | → `{voices:[{name, lang, gender: "female"\|"male"\|null}], default: name\|null}` (installed SAPI voices on Windows, `say -v ?` on macOS; 501 elsewhere). Pass a `name` as `voice` to `/speak` |
| POST | `/find-pc` | `{message?, volume?: 0.1..1 (default 1), flash?: bool (default true)}` → `{ok, spoke, notified, flashed, restore:{volume, muted}\|null}`. Unmutes, sets the volume, speaks the message (default "Over here! …"), shows a toast, flashes every visible top-level window's taskbar button / caption (Windows `FlashWindowEx`, 10 flashes; `flashed:false` elsewhere) and writes a timeline entry. `restore` is the previous volume so the phone can put it back with `/audio/volume` + `/audio/mute`. 501 if neither audio nor TTS works |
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
| POST | `/camera/watch/{id}/test` | `{minutes}` → always 501: replaying a watch rule needs recorded footage or detection events, and the agent never records the camera (it is only on for snapshots and live streams) |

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
| `/stream/audio?rate=&channels=` | S→C binary PCM | PC sound (what's playing on the default output): s16le interleaved, `rate` 16000/24000/44100/48000 (default 24000), `channels` 1/2 (default 2), 40 ms chunks. First text `{type:"info",format:"s16le",sample_rate,channels,chunk_ms:40,device,device_rate,source:"loopback"}`; `{type:"silent",silent}` when nothing has played for 1 s (repeated every 5 s while silent) and when sound returns — Windows sends no chunks while silent. One shared capture: the first listener picks rate/channels, later ones get the actual format in `info`. Windows: WASAPI loopback of the default render endpoint (cpal); Linux: `parec` on `@DEFAULT_MONITOR@` (PulseAudio / PipeWire); macOS: 501 (needs ScreenCaptureKit audio). Timeline source `screen`. Cap `screen_audio` |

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
| `media` | `{active, title, artist, album, app, app_id, playing, status, position_s, duration_s, position_ts, artwork_url, can_play, can_pause, can_next, can_previous, can_seek, shuffle?, repeat?, has_lyrics?, sleep_ends_ms}` (`has_lyrics` once `GET /media/lyrics` looked the track up; `shuffle: bool` / `repeat: "off"\|"all"\|"one"` only when the player lets them be changed — GSMTC `IsShuffleEnabled` / `IsRepeatEnabled`; `sleep_ends_ms` = epoch ms when the sleep timer pauses playback, null = off, always present) | on change (1 s poll while clients are connected) |
| `audio` | `{volume, muted, mic_muted, mic_volume, devices:[{id,name,default}], inputs:[…], can_switch, sessions:[{id,name,app,pid,volume,muted,output}]}` (`sessions` = per-app mixer entries on the default output plus apps routed to another output; `app` is the exe file name or `system`; `output` = per-app output device id or null = default) | on change (1 s poll; 2 s idle while an auto-switch rule is on) |
| `display` | same as `GET /display` | on change (20 s poll; DDC brightness re-read every 10th poll) |
| `clipboard` | `{changed_ms, private, latest:{id,kind,preview (≤200 chars),chars,width,height}\|null, count}` (`private` = last change was skipped as password-manager content) | on change (Windows: clipboard sequence number every 1.5 s, the clipboard isn't opened unless it changed; macOS/Linux: content poll) |
| `camera` / `mic` / `screen` | `{active, viewers:[name], since_ms, controllers?:[name] (screen), talkback?:[name] (mic)}` | on change |
| `windows` | `{windows:[{id,title,app,exe,pid,focused,minimized,maximized,icon_url,workspace}], workspaces:[{name,display_name,focused,displayed,window_count}] \| null, glazewm}` (`workspace` = GlazeWM workspace name holding that window, null if unmanaged / no GlazeWM) | 3 s while clients are connected (30 s otherwise), on change only |

### Actions

`media.play`, `media.pause`, `media.toggle`, `media.next`, `media.previous`, `media.seek {position_s}`,
`media.shuffle {on?}`, `media.repeat {mode}`, `media.sleep_timer {minutes?}` (omit = cancel), `media.play_uri {uri?, context_uri?, shuffle?}`,
`audio.set_volume {value|delta}`, `audio.mute {muted?}`, `audio.mic_mute {muted?}`, `audio.set_device {id|name}`, `audio.set_app_volume {id|app, volume?, muted?}`,
`audio.route_app {id, device_id?}`, `audio.auto_switch {id, enabled?=true}`,
`display.set_brightness {value, monitor?}`, `display.set_refresh {hz, monitor?}`, `display.set_hdr {on, monitor?}`,
`display.set_auto_refresh {enabled}`, `clipboard.set {text}`, `clipboard.get`, `desktop.notify {title, body}`, `desktop.stop_speaking`,
`notify.scheduled`, `notify.unschedule {id}`,
`desktop.speak {text, rate?}`, `desktop.find_pc {message?}`, `desktop.open_url {url}`, `apps.launch {id|name}`, `apps.list`, `windows.list`,
`windows.focus {id|query}`, `windows.restore {id|query}` → `{ok, id, restored}` (un-minimizes if minimized, then focuses), `windows.close {id}` (danger), `glazewm.focus_workspace {name}`,
`layouts.list`, `layouts.restore {id|name}` (danger: may close apps),
`screen.screenshot {monitor?, max_width?}` → `{image: data URL, width, height}`, `input.text {text}`,
`input.key {key, modifiers?}`, `input.click {x, y (0..1 of the monitor), monitor? (0), button?, double?, bounds?}` (danger;
`bounds` is display-only), `input.element_at {x, y, monitor?}` → `{bounds:{x,y,w,h} (0..1 of the monitor) | null, name, control}`
(Windows UI Automation element under the point, walking up from a label to its button / list item; bounds null if it doesn't
contain the point or covers > ¼ of the monitor; 501 elsewhere).

AI proposals (`/ai/vision`, chat) of `input.click` carry `args.bounds {x,y,w,h}` (0..1 of the monitor) outlining the control
about to be clicked: from `input.element_at` when it resolves, else the model's own `bounds` if valid and containing the
point, else omitted.

### Caps

`media`, `audio`, `brightness` (true only after a successful WMI read), `display_modes` (Windows: ≥ 1 display enumerated),
`hdr` (a display reports Advanced Color support), `advanced_optimus` (always false), `clipboard`, `clipboard_history`, `notify`, `tts`,
`tts_stop` (Windows/macOS), `notify_history`, `notify_schedule`, `notify_repeat` (always true), `notify_actions` /
`notify_reply_input` / `notify_receipts` (Windows WinRT toasts only),
`apps`, `windows`, `glazewm` (live: GlazeWM IPC reachable), `screen`, `screen_stream`, `input`,
`camera` (≥1 camera found), `mic` / `talkback` (default input / output device exists), `audio_app_output` (Windows per-app
routing factory available), `audio_auto_switch`, `audio_switch_call` (Windows: capture sessions readable), `audio_switch_app` (Windows), `mic_alerts` (always false), `layouts` (Windows/macOS),
`layouts_placement` (window rects saved/restored; Windows only — macOS layouts launch/close/focus only),
`media_sleep` / `media_lyrics` (= `media`), `media_like` / `media_library` (always false: no Spotify Web API credentials),
`media_play_uri` (Windows/macOS; Linux: `xdg-open` found), `screen_audio` (PC-sound loopback: Windows with an output
device, Linux with `parec`; macOS false).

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
| GET | `/packages/maintenance` | | `Maintenance` (below) |
| PUT | `/packages/maintenance` | partial `{enabled?, at?: "HH:MM", idle_min? (0–240), scope?: safe\|all\|drivers, pause_miner?, restart?: if_needed\|never, policy?: security\|no_major\|off, skip_gaming?, skip_mining?, notify_done?}` | `Maintenance` (400 on a bad value) |
| DELETE | `/packages/maintenance` | | `Maintenance` with `enabled: false` |
| POST | `/packages/restore_point` | `{description?}` (optional body, ≤ 200 chars) | `{ok, ts}` — `Checkpoint-Computer`; needs an **elevated** agent (409 with a plain message if not elevated, System Restore is off, or Windows' one-per-24 h limit hits; never elevates). 501 off Windows (cap `restore_point`) |
| GET | `/packages/versions` | `?module=nvlddmkm.sys` and/or `?vendor=nvidia\|amd\|intel` (`manager=` is an alias for vendor) | `[{version, installed_ms, current, inf}]` — the device's packages in the Windows driver store (`pnputil /enum-devices /drivers`), newest first. 404 no device, 501 off Windows (cap `driver_rollback`) |
| POST | `/packages/rollback` | `{module?, vendor?\|manager?, version?, confirm: true}` — **dangerous** | `{job, device, from, to}` — removes the current package (`pnputil /delete-driver oemNN.inf /uninstall`, exit 3010 = ok + restart) so Windows falls back to the next-best package of the same provider, like Device Manager's Roll Back. 409 when there's no older package of that provider in the store, `version` isn't that package, or the agent isn't elevated. The job runs under the pseudo-manager `drivers` |
| POST | `/packages/upgrade_all/cancel` | | `{ok, cancelled_job}` — stops the running Update all after the current manager's job (that job is cancelled too); timeline "Update all cancelled". 409 when Update all isn't running |
| POST | `/packages/ignore` | `{manager, id, version?}` | `{ok, ignored: Ignored}` — skip this update (only `version`, when given; any version otherwise). Ignored updates disappear from `updates`, alerts, Update all and maintenance; persisted in `packages/ignored.json` (cap `packages_ignore`) |
| DELETE | `/packages/ignore/{manager}/{id}` (or `/packages/ignore` with body `{manager, id}`) | | `{ok, removed}` |
| GET | `/packages/installed` | `?manager=` (default: first available of `winget`, `brew`, `apt`) | `[{id, name, version, source?}]` sorted by name — `winget list`, `dpkg-query -W`, `cargo install --list`, `npm`/`pnpm ls -g`, `brew list --versions` (cap `packages_installed`). 409 manager unavailable, 501 for managers without a list (`winupdate`, `rustup`, `agy`) |
| POST | `/packages/winupdate/pause` | `{days}` (0–35 whole days; 0 = resume) | `{ok, paused_until_ms\|null}` — writes the same `HKLM\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings` Pause*Time values as Settings → Windows Update → Pause; needs an **elevated** agent (409 otherwise, never elevates). 501 off Windows (cap `winupdate_pause`) |

Only one job per manager at a time (409 otherwise). Winget upgrades run per package with `--exact --silent
--accept-package-agreements --accept-source-agreements --disable-interactivity` (elevated agent ⇒ no UAC);
ids truncated by winget (`…`) are flagged `truncated` and skipped. Packages in winget's "explicit targeting"
table are flagged `explicit` and still upgraded individually. Exit codes "no applicable update"/"reboot
required" count as success. A re-check runs after each job.

Update extras (omitted when empty/false): `notes_url`, `reboot`, `stops_miner` (display drivers), `firmware`,
`security`, `size_bytes`, `risk` (one-line reason the update is risky: firmware, pinned, truncated id, display
driver, semver-major — npm/cargo/pnpm/winget only), `rollback` (a display driver whose previous version can be
restored via `/packages/rollback`).

`Maintenance` = `{enabled, at, idle_min, scope, pause_miner, restart, policy, skip_gaming, skip_mining, notify_done,
last_run:{ts, ok, summary, job?, count?}|null, next_ms|null, steps:[{id: wait|pause|install|restart|resume, label,
detail}], count, pause_min, running}` (persisted in `packages/maintenance.json`; defaults 03:00, 15 min idle, `safe`,
`no_major`, skip gaming). The scheduler checks every minute inside `at`…`at`+4 h: it waits until the PC has been idle
`idle_min`, is on AC, no game is running (`skip_gaming`, via action `game.running`) and the miner isn't mining
(`skip_mining`); otherwise at the window end it records "Skipped tonight: …". A run pauses the miner (`pause_miner`),
upgrades the selected updates manager by manager, then restarts via `power.restart {delay_s:120}` when `restart =
if_needed` and an update needs it, else resumes the miner; it writes `last_run`, a timeline entry and an alert
(`notify_done`). Selection: `safe` = no drivers and no risky updates, `all` = no drivers, `drivers` = everything;
`policy` `security` = security updates only, `no_major` = skip semver-major. Firmware, pinned and truncated ids are
never installed; a manager that can't target single packages only runs when all of its updates qualify.

Topics:
- `packages` — `{managers:[{id,name,side:"host"|"linux",available,checking,updates:[{id,name,current,latest,source?,explicit?,truncated?,detail?, …extras}],error?,version?,last_check_ms,features:{check,upgrade_selected,search,install,uninstall},busy_job?}], total_updates, last_check_ms, checking, job:{id,manager,kind,status,started_ms,finished_ms,steps_total,steps_done,current}|null, jobs:[…], upgrade_all_running, policy, maintenance: Maintenance, restore_point:{supported, last_ms|null}, disk:{drive, free_bytes}|null, winupdate_paused_until_ms|null, ignored: Ignored[]}` (`Ignored` = `{manager, id, name, version|null, latest?, since_ms}`) (restore point / disk / Windows Update pause refresh every 10 min).
  Job `status`: `running|success|partial|failed|cancelled`.
- `packages.log` (emit) — `{job, line, stream: "stdout"|"stderr"|"meta"}`.
- `alert` when new updates are found and when jobs finish/fail; timeline source `packages`.

Actions: `packages.check {manager?}`, `packages.upgrade {manager, ids?}`, `packages.upgrade_all` (danger),
`packages.restore_point {description?}`, `driver.rollback {module, vendor?}` (danger; waits for the job →
`{ok, from, to, device, job}`; the timeline's crash fix).

Caps: `packages_maintenance`, `packages_ignore`, `packages_installed` (true), `restore_point`, `driver_rollback`, `winupdate_pause` (Windows).

Config `[packages]`: `check_interval_hours = 6` (0 = off), `boot_delay_s = 120`, `disabled = []` (manager ids),
`winget_include_unknown = false`, `upgrade_all_includes_windows_update = false`, `job_timeout_min = 60`.

## Extras (`ao-extras`)

Caps: `weather`, `calendar`, `usage`, `vpn`, `tailscale`, `bluetooth`, `bluetooth_connect`, `airpods`, `automations`, `automation_suggestions`, `shortcuts`, `shell`, `vpn_leak_test`, `vpn_history`, `vpn_ping`, `vpn_kill_switch`, `vpn_dns_protection`, `taildrop`, `calendar_sources`, `calendar_push`, `calendar_trigger`, `automation_once`, `automation_events`, `automation_estimate`,
`vpn_revert`, `weather_history`, `weather_notify`;
always false: `calendar_write`, `calendar_draft`, `wol_relay`.
TS types: `web/src/lib/types/extras.ts`.

### Weather — topic `weather` (15 min)
`GET /weather` (cached, fetches if empty), `POST /weather/refresh` (also re-does IP geolocation).
Open-Meteo forecast + air quality. Payload: `{location:{latitude,longitude,name,source,fetched_ms}, units:{temp,wind,precip,system},
timezone, current:{time,temp,feels_like,humidity,precip,code,condition,icon,cloud_cover,wind,wind_dir,gust,pressure,visibility,uv,is_day},
today: Day, hourly:[24 × {time,temp,feels_like,precip_prob,precip,code,condition,icon,wind,humidity,uv}],
daily:[10 × Day{date,code,condition,icon,max,min,sunrise,sunset,precip_prob,precip_sum,uv_max,wind_max}],
aqi:{us_aqi,category,pm2_5,pm10,ozone,no2}|null, updated_ms}`. Action `weather.refresh`.
Also on the payload: `timezone` (IANA, from Open-Meteo), `past_hourly` (the 24 h before the current hour, same item shape as
`hourly`), `minutely` (next 2 h in 15-min steps from Open-Meteo `minutely_15`: `[{time, precip_rate}]` in mm/h or in/h;
`null` where the model has no 15-min data) and `alerts` (`[{id, event, severity:"minor"|"moderate"|"severe"|"extreme",
headline, description, instruction?, onset_ms, ends_ms, sender, url}]`, most severe first; only the free keyless NWS
api.weather.gov for US coordinates — `[]` elsewhere, BoM/other agencies aren't available keyless).
`GET /weather?lat=&lon=&name=&source=&units=` → the same payload for another place (not published; cached 10 min per
point; 400 for out-of-range coordinates). `GET /weather/geocode?q=` → `{results:[{name, admin?, country?, latitude,
longitude}]}` (Open-Meteo geocoding, ≤ 6; `q` shorter than 2 chars → `[]`).
`hourly` items also carry `pressure` (surface, hPa); `past_hourly` items are `{time, temp, pressure}`; `later_hourly` = hours
24–47 (same shape as `hourly`, so tomorrow can be graphed in full).
`GET /weather/history?hours=24&lat=&lon=&name=` (hours 1–2208; PC location without lat/lon) → `{location, units, timezone, hours,
points:[{time, temp, feels_like, humidity, precip, wind, pressure, code, condition, icon}] (oldest first, ending at the current
hour), summary:{min, max, precip_sum}}` — Open-Meteo `past_days` (modelled/observed reanalysis, ≤ 92 days; cap `weather_history`).
`GET /weather/notify` / `PUT /weather/notify` (partial) → `{alerts: bool (true), min_severity: minor|moderate|severe|extreme
(moderate), rain_soon: bool (false)}` (persisted in `extras/weather_notify.json`; 400 on a bad value; cap `weather_notify`). After
each refresh of the PC's weather the agent emits `alert` `{title: headline, body: event, source: "weather"}` once per new official
alert at/above `min_severity` (alerts already active when the agent starts aren't pushed), and with `rain_soon` `"Rain in <place>
in about N min"` when it's dry now and `minutely` turns wet within the hour (at most every 3 h).
Config `[weather]`: `enabled`, `latitude`/`longitude`/`location_name` (else IP location via ipwho.is → ip-api, cached 24 h),
`units = "imperial"|"metric"`, `interval_min = 15`.

### Calendar — topic `calendar` (10 min + on file change)
Sources: Zebar's `calendar-events.json` (auto-discovered under `~/.glzr/zebar/sketchybar-windows/`) and ICS URLs
(RRULE daily/weekly/monthly/yearly, EXDATE, RECURRENCE-ID, TZID incl. Windows zone names). Duplicates
(same title+start+end) are merged.
`GET /calendar?from=&to=` (RFC 3339 or unix ms; default today → +days_ahead) → `{events, range}`; `POST /calendar/refresh`.
Topic: `{events:[{id,title,start,end,all_day,location?,url?,calendar,color?,start_ms,end_ms,editable}], next: Event|null (next timed event that hasn't ended), upcoming: Event[] (up to 5), sources:[{id,name,kind,ok,count,error?,color?,provider?,host?,calendars,updated_ms,removable}], range:{from_ms,to_ms}, updated_ms}`.
Action `calendar.refresh`. Config `[calendar]`: `zebar_events_file`, `ics = [{url,name,color}]`, `days_ahead = 14`, `interval_min = 10`.
Source `id`: `zebar`, the slug of a config.toml feed's name, or the id of a phone-added feed; `provider` (ICS only) =
`google|outlook|icloud|ics` from the feed host; `removable` = added from the phone.
Phone-added feeds and recolours persist in `<data>/calendar/sources.json` (merged after the config.toml feeds).

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/calendar/sources` | `{name, url, color: "#rrggbb", provider?}` | `{source}`. `webcal(s)://` → `https://`. Test-fetches the feed (20 s) before saving: 400 `Give the calendar a name` / `color must be #rrggbb` / `That isn’t a valid address` / `Couldn’t download that calendar (404 Not Found)…` / `That address isn’t a calendar feed — it returned a web page, not iCal data.` (the mock's 422s are 400 here); 409 duplicate name |
| PATCH | `/calendar/sources/{id}` (id or name) | `{color?, name?}` | `{source}`. Any source can be recoloured (Zebar: each of its calendars); only phone-added feeds can be renamed (409 otherwise) |
| DELETE | `/calendar/sources/{id}` | | `{ok}`; 409 for config.toml / Zebar sources |
| POST | `/calendar/sources/{id}/refresh` | | `{source}` (re-reads every source) |
| GET / PUT | `/calendar/settings` | `{join_push: bool}` | `{join_push}`. When on, an `alert` `{level:"info", title:"<event> in 2 min", body:"Join on PC?", source:"calendar"}` (→ web push) is emitted 1–3 min before each timed event with a video link (first http(s) URL in url/location; `tel:` doesn't count), once per event |
| POST / PATCH / DELETE | `/calendar/events`, `/calendar/events/{id}`, `/calendar/events/{id}/restore`, `/calendar/events/{id}/rsvp` | | **501**: every source is a read-only subscription (ICS / Zebar export); cap `calendar_write` false, events have `editable: false` |
| POST | `/calendar/draft` | | **501** (cap `calendar_draft` false): AI drafting isn't wired into the calendar module |
| POST | `/relay/wol` | | **501** (cap `wol_relay` false): waking the PC needs a separate always-on relay device, not the PC's own agent |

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
| GET | `/vpn` | | macOS lists system VPNs and CyberGhost separately from Tailscale. Windows includes `cyberghost: {ready, setup}` and a CyberGhost profile once configured. |
| POST | `/vpn/refresh` | | |
| POST | `/vpn/connect` | `{name?, revert_after_s?}` (default `IPVanish`) | On Mac, CyberGhost uses the matching system service or the signed-in desktop app through Accessibility and System Events. On Windows, `CyberGhost` starts the local OpenVPN profile. Other profiles use Windows dialing or open the IPVanish app. A new connection can return `{revert_token, revert_at_ms}` when a revert deadline is requested. |
| POST | `/vpn/disconnect` | `{name?}` (default: connected one) | Stops the managed CyberGhost OpenVPN session or disconnects an IKEv2 profile through Windows. |
| POST | `/vpn/open` | | launches the IPVanish app |
| GET | `/vpn/public-ip` | `?refresh=1` | `{ip, city, region, country, country_code, isp, vpn, fetched_ms}` (ip-api.com, ipwho.is fallback; cached 60 s). `vpn` = the address belongs to a VPN/hosting network (or differs from the remembered home IP while tunnelled). The home IP is remembered whenever the PC is online without a tunnel |
| POST | `/vpn/leak-test` | | `{ok, ran_ms, duration_ms, public, checks:[{id:"ip"\|"dns"\|"ipv6"\|"killswitch", label, level:"pass"\|"warn"\|"fail", value, detail}]}`. DNS resolvers via bash.ws, IPv6 via api6.ipify.org, kill switch from the IPVanish settings (row omitted without IPVanish). No WebRTC row (browser-only) |
| POST | `/vpn/ping` | `{servers:[{country_code, city}]}` (≤ 30) | `{results:[{country_code, city, ping_ms\|null, loss_pct, load}], measured_ms}` — ICMP to the least-loaded in-service server of each city from the IPVanish app's cached server list; 501 without IPVanish (cap `vpn_ping`) |
| GET | `/vpn/history` | `?days=7` (≤ 60) | `{events:[{ts, kind:"connect"\|"disconnect"\|"drop"\|"reconnect", name, location, duration_s, bytes, by:"phone"\|"agent"\|"pc"\|null}] (newest first), days:[{day (local midnight ms), bytes, connected_s, drops}] (oldest first)}`. Recorded by the agent from status polls (persisted 60 days / 300 events); an unrequested disconnect followed by a reconnect within 3 min is a `drop` + `reconnect` |
| POST | `/vpn/kill-switch` | `{enabled}` | **501** — IPVanish has no sanctioned CLI/API to change it (cap `vpn_kill_switch` false); the state is read-only in `ipvanish.kill_switch` |
| POST | `/vpn/dns-protection` | `{enabled}` | **501** — same (cap `vpn_dns_protection` false); read-only in `ipvanish.dns_protection` |
Extra payload fields: `ipvanish.city`, `ipvanish.kill_switch`, `ipvanish.dns_protection` (from the app's
`%LOCALAPPDATA%\IPVanish\VPN\Settings\appsettings*.json`; the password there is never read out), protocol
`openvpn_udp`/`openvpn_tcp` (refined from the app's OpenVPN setting), and top-level `traffic:{rx_bytes, tx_bytes}` (the
tunnel adapter's counters since it came up; Windows only, null elsewhere).
**Lockout guard** (cap `vpn_revert`): `revert_after_s` (capped at 600) on `/vpn/connect`, `/vpn/tailscale/down` and
`/vpn/tailscale/exit-node` arms an automatic undo when the change actually happened (connect: the VPN wasn't up; down:
Tailscale was running; exit-node: a new non-null exit node). The response adds `{revert_token, revert_at_ms}`; unless the phone
keeps it in time the PC undoes it (disconnect / `tailscale up` + the previous exit node / the previous exit node) and writes a
timeline warning. Tickets persist in `extras/vpn_revert.json`, so an agent restart still undoes (≥ 10 s after start).
`GET /vpn/revert` → `{pending:[{token, kind: "connect"|"ts-off"|"exit", label, revert_at_ms}]}` (soonest first);
`POST /vpn/revert/{token}/keep|undo` → `{ok}` (undo runs now and returns its error if it fails); 404 "That change was already
undone" for unknown/expired tokens, 400 for another verb. The kill switch is read-only (501), so there's no `kill` guard.
Caps `vpn_leak_test`, `vpn_history` (true), `vpn_ping` (IPVanish installed), `vpn_kill_switch`, `vpn_dns_protection` (false).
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
| POST | `/vpn/tailscale/down` | `{revert_after_s?}` | `tailscale down` → `TailscaleStatus` (+ `{revert_token, revert_at_ms}` when guarded). Devices that reach this PC over the tailnet lose access |
| POST | `/vpn/tailscale/exit-node` | `{id: peer id\|name\|ip \| null, revert_after_s?}` | `tailscale set --exit-node=<ip>` (null clears it) → `TailscaleStatus` (+ `{revert_token, revert_at_ms}` when guarded). 409 "Turn Tailscale on first" / "That device can’t be used as an exit node right now" (not offered or offline); 404 unknown peer |
| POST | `/vpn/tailscale/ping` | `{id: peer id\|name\|ip}` | `{id, ip, latency_ms\|null, path:"direct"\|"relay"\|"timeout", relay\|null, endpoint\|null}` (`tailscale ping -c 5 --timeout 3s`, stops early once direct); 404 unknown peer, 409 when Tailscale is off |
| POST | `/vpn/tailscale/login` | | `{auth_url}` — runs `tailscale login` and returns the login URL it prints (open it on the phone); `{auth_url:null, done:true}` when already signed in |
| POST | `/vpn/tailscale/taildrop` | `?peer=<id\|name\|ip>`, multipart files | `{ok, peer, files:[{name, size}]}` — `tailscale file cp` to that device (cap `taildrop`); 404 unknown peer, 409 offline / CLI error |
Extra status fields: `self.key_expiry_ms`, per peer `addrs` (direct endpoints), `key_expiry_ms` (null = never),
`created_ms`, `tags`, and top-level `serve:[{url, target, funnel}]` (`tailscale serve status --json`).
Actions `tailscale.up`, `tailscale.down` (danger), `tailscale.exit_node {id|name}` (danger), `tailscale.ping {id}`. Timeline source `vpn`.

### Bluetooth & AirPods — topics `bluetooth` (60 s watched) and `airpods` (10 s watched)
Devices from PnP (`BTHENUM`/`BTHLE` nodes grouped by address; connected = DEVPKEY `{83DA6326…} 15`, battery = `{104EA319…} 2`)
or `bluetoothctl` on Linux. AirPods from the Zebar AirPods helper's `%LOCALAPPDATA%\ZebarAirPods\status.json`
(the helper is started hidden if not running and `start_airpods_helper = true`).
`GET /bluetooth` → `{devices:[{address,name,connected,battery,charging,last_connected_ms,kind:"classic"|"le"}], airpods, updated_ms}`
(`last_connected_ms` = the newer of Windows `DEVPKEY_Bluetooth_LastConnectedTime` `{2BD67D8B…} 11` and the last time the agent saw the device
connected, persisted in `bluetooth/seen.json`; now while connected; null if never seen. `charging` is always null: no PnP / BlueZ /
IOBluetooth property reports a peripheral's charging state — AirPods charging comes from `airpods`),
`POST /bluetooth/refresh` (re-reads devices + AirPods, returns the same shape as `GET /bluetooth`),
`POST /bluetooth/connect` / `POST /bluetooth/disconnect` `{address}` → `{ok, device}` (404 `Device not found`, 409 with
the BlueZ reason on failure; cap `bluetooth_connect`, Linux/bluetoothctl only: Windows has no public API to reconnect a paired
device, so it reports Unsupported), `GET /airpods` → `{connected, name?, left?:{percent,charging}, right?, case?, min_percent?, stale?}`.
Actions `bluetooth.refresh`, `bluetooth.connect {address|name, connected?=true}` (when `bluetooth_connect`). Low-battery timeline/alert below `low_battery_pct` (15).
Config `[bluetooth]`: `interval_s`, `airpods_interval_s`, `start_airpods_helper = true`, `airpods_helper` (path), `low_battery_pct`.

### Action steps (shared by automations and shortcuts)
`{action: "<id from GET /actions>", args: {}, delay_s?: number, continue_on_error?: bool, ask?: [arg names]}` (`ask` =
arguments a shortcut asks for at run time, filled by `inputs`). A run produces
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
Triggers (`type`): `schedule {cron? (5 fields, local, names ok) | time "HH:MM" + weekdays?, date? "YYYY-MM-DD", once?}` —
`date` pins it to one local day and `once` (implied by `date`) disables the automation after its first automatic run
(cap `automation_once`; a run missed while the agent was off doesn't happen later);
`calendar {edge: start|end (default start), offset_min (−1440…1440, negative = before), video_only?, skip_ids?}` — fires
once per event+edge for timed events in topic `calendar` (all-day excluded) when `edge + offset` is reached, up to 5 min
late; `video_only` = events with an http(s) meeting link in url/location; reason `calendar: “Standup” starts in 5 min`
(cap `calendar_trigger`);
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
| POST | `/automations/estimate` | `{trigger, cooldown_s?, days? (≤ 7, default 7)}` | `{window_ms, fires, peak\|null, unit\|null, samples, interval_ms}` — replays a `metric` trigger (`op`, `value`, `for_s`, cooldown) over the recorded system history (action `system.history`, ≤ 1500 points): how often it would have fired in `window_ms` (the span actually recorded; < 6 days = short history). Metric paths: `system.cpu.usage`, `system.cpu.temp_c`, `system.gpu.0.usage`, `system.gpu.0.temp_c`, `system.gpu.0.power_w`, `system.mem.percent`, `system.battery.percent`. 400 "only numeric metric triggers can be estimated" / "no recorded history for <path>"; 501 when `system.history` isn't registered (cap `automation_estimate`) |
| GET | `/automations/events` | `?since=&until=` (ms) `&kind=app,focus,…&limit=` (≤ 5000, default 1000) | `{events:[{ts, kind, event, name, detail?}] (oldest first, the newest `limit`), kinds, oldest_ms\|null}` — event log for backtests (cap `automation_events`). Kinds: `app` start/exit (`process` event), `focus` (foreground window; `detail` = title), `idle` idle/active (no input 5 min / input again), `network` / `vpn` / `bluetooth` connected/disconnected, `power` plugged/unplugged. Persisted ring in `extras/event_log.json` (30 days / 20 000 events); 400 unknown kind |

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
→ `Pause`, `automations.resume` → `Pause`, `game.running` → `{game: string|null}` (the same game detection as
`while: "gaming"`). Timeline source `automations` per run and on pause/resume.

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
| POST | `/shortcuts/{id}/run` | `{confirm?, inputs?}` — `confirm` required `true` when `dangerous`; `inputs` = `{"<step index>": {arg: value}}` for the steps' `ask` args (400 for args a step doesn't ask for) | RunResult (waits) |
| GET | `/shortcuts/{id}/runs?limit=` | | `{runs: RunResult[]}` newest first (default 10, ≤ 50); last 50 runs per shortcut, persisted in `extras/shortcut_runs.json` |
Actions `shortcut.run {id, confirm?, inputs?}`, `shortcuts.create {name, actions, icon?, color?}` (→ Shortcut). Timeline source `shortcuts`.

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

Supervises BzMiner for Pearl (`prl`) on the GPU. On Windows, set `miner.cyberghost_on_start` in
`PUT /miner/config` to connect CyberGhost and verify WSL networking before launch. The miner topic
reports `vpn_start_message` during preflight or when the VPN has blocked a start.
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
| POST | `/miner/coin/{id}/takeover` | → `MinerStatus` + `takeover {coin, pid, pool, worker, gpu_intensity, extra_args, dropped_args, bzminer_path}`. Adopts a BzMiner started outside AlwaysOn (`external: true`) with no stop/start gap: finds its Linux process (WSL on Windows; the one on the coin's `api_port`, else the only one without an http port, same algo), copies its pool/wallet/worker/intensity/flags into the coin config (flags not allowed in `extra_args` are dropped and listed in `dropped_args`), then watches it: Stop kills it, an exit relaunches it with the copied settings. Its earlier output isn't available; after an agent restart it shows as external again. `409` not external / already managed / process not found (other user, Windows-native) / uses a config file (`-c`) / no wallet / unknown pool |
| GET | `/miner/history?range=1h\|6h\|24h\|7d\|30d` | → `{range, from_ms, to_ms, step_s, points:[{ts, hashrate:{coin:H/s}, accepted:{coin:n}, gpu_temp_c, cpu_temp_c, power_w, est_daily_usd, net_daily_usd, unpaid_usd, earned:{coin:coins}}]}` (fields omitted when unknown; 30 s points ≤ 24 h, 5 min points beyond; 40 days kept) |
| GET | `/miner/earnings?refresh=1` | → `{coins:[{id, symbol, name, wallet_configured, pool, pool_api, price_usd, network:{hashps, block_seconds, reward, pool_fee, min_payout}, account:{balance, paid, total, hashrate, last_share, shares_good, workers:[{name, hashrate, last_share}], payments:[{ts, tx, amount, fee}]}, balance_usd, paid_usd, total_usd, fetched_ms, error}], price_updated_ms, market_error}` (`refresh=1` re-fetches CoinGecko/HeroMiners now) |
| GET | `/miner/config` | → `MinerConfig` (contains wallet addresses — authenticated clients only) |
| PUT | `/miner/config` | full `MinerConfig` → `{ok, config, restarted:[coin]}` (validated; running coins whose launch args changed are restarted) |
| GET | `/miner/log?lines=200&coin=prl` | → `{lines:[{ts, coin, stream, line}]}` (ring buffer, max 2000) |
| POST | `/miner/import-legacy` | `{force?: bool}` → `{found, coins, fields, mining_seconds, history_points}` — re-run the Python-project import |
| GET | `/miner/import-legacy/preview` | → `{found, reachable, dir, already_imported, coins, fields, mining_seconds, history_points, new_history_points, first_ms, last_ms}` — dry run of `import-legacy {force:true}`, writes nothing (`new_history_points` = points not already stored; re-import skips duplicates) |
| POST | `/miner/override` | `{minutes?: 0–1440}` (default 60; `0` cancels) or `{until: "app_exit"\|"end_of_day"}` → `MinerStatus`. "Mine anyway": bypasses the rules hold until then (`rules.override_until_ms` / `rules.override_until_app`). `app_exit` needs a running game (`409` otherwise) |
| GET | `/miner/switches` | → `{switches:[{ts_ms, device, from, to, gain_usd_day, reason}]}` newest first (auto-switch history, persisted, max 200; `to: null` = idled because every coin loses money) |
| GET | `/miner/prices?range=24h\|7d\|all` | → `{range, updated_ms, coins:{id:{price_usd, change_pct, points:[[ts_ms, usd]]}}}` (CoinGecko `market_chart`, 48 / 84 / 366 points, cached 10 min / 1 h / 6 h). `503 {code:"unavailable"}` when the feed is down and nothing is cached |
| POST | `/miner/pool/test` | `{url}` → `{ok, latency_ms, tls, stratum, error}` — TCP connect (5 s) + `mining.subscribe` probe on plain stratum (`stratum`: true = JSON-RPC reply, false = answered with something else, null = no reply / TLS not probed). `400` if the URL isn't `stratum+tcp\|ssl://host:port` |
| GET | `/miner/benchmark` | → current or last benchmark `Job` (`bench-last.json`), or `{state:"idle"}` |
| POST | `/miner/benchmark` | `{coin?: gpu coin (default prl), sweep?: [{gpu_intensity?, power_limit_w?, core_lock_mhz?, mem_offset_mhz?}], goal?}` → `Job {id, state:"running"\|"done"\|"cancelled"\|"failed", coin, unit, goal, steps, idx, stage:"applying"\|"settling"\|"measuring"\|"restoring", stage_started_ms, stage_ends_ms, started_ms, finished_ms, baseline, perf_mode, power_limit_w, driver_version, points:[{gpu_intensity, power_limit_w, core_lock_mhz, mem_offset_mhz, hashrate, temp_c, power_w, fan_pct, hotspot_c, throttled, samples, note}], error}`. Max 12 steps (+ baseline restore); each applies the tune, settles 30 s, measures 60 s. `400` CPU coin, `409` already running / coin not mining, `501` without GPU tuning |
| DELETE | `/miner/benchmark` | cancel → `Job` (settings are restored) |
| GET | `/apps/installed?kind=game` | → `{apps:[{id: "<source>:<exe lowercased>", name, exe, source: "steam"\|"epic"\|"xbox", icon_url, last_played_ms}]}` — installed games for the rules AppPicker, most recently played first (Steam libraries + LastPlayed, Epic manifests, Xbox `XboxGames` folders; cached 10 min). Only `kind=game` (`400` otherwise) |
| GET | `/apps/installed/icon?id=` | → JPEG/PNG icon found by the last scan (Steam library cache, Xbox logo; Epic has none → `icon_url: null`). `404` for anything else. Needs the auth token like other `<img>` URLs |
| GET | `/miner/compat/status` | → old Python dashboard `/api/status` shape (`state, message, uptime_s, total_mining_seconds, earnings{session,lifetime,unpaid:{prl,usd},…}, gpu{gpu,gpu_c,gpu_w,…}, coins[{ticker,state,hashrate,accepted,rejected,connected}], can_start, can_stop`) for the Zebar widget |
| POST | `/miner/compat/{start\|stop}` | → `{ok, message?}` (never an HTTP error, like the old dashboard) |

Errors: `400` unknown coin / invalid config / miner disabled / no wallet; `409` still booting;
`501 unsupported` on macOS.

### Actions

`miner.start {coins?}` (danger), `miner.stop {coins?}`, `miner.restart {coins?}` (danger), `miner.pause {coins?}`, `miner.resume {coins?}` (danger),
`miner.set_coins {coins}` (danger — changes which coins mine; starts/stops accordingly),
`miner.override {minutes?, until?}` (danger — same as `POST /miner/override`),
`miner.set_config {coin, gpu_intensity?: 0–32, extra_args?: [..]}` (danger — tune one coin; `extra_args` are passed as argv
(never a shell), max 32 tokens of `[A-Za-z0-9._:=,+-]`, and may not set pool/wallet/config/log/update flags),
`miner.set_thermal {limit_c: 50–100}` (danger — sets `thermal.gpu_stop_c`, keeps `gpu_reduce_c ≤ limit − 5`; persisted),
`gpu.set_power_limit {watts: 60–175 \| null (driver default), gpu?: 0}` (danger — sets `gpu_oc.power_limit_w` live via
`nvidia-smi -pl`; `409` with the driver's message when it refuses, e.g. needs admin or laptop GPU — never elevates; `501` without nvidia-smi).

### Caps

`miner` — true on Windows (WSL) and Linux. `miner_gpu_power_limit`, `miner_gpu_clock_lock` — host `nvidia-smi` found
(Windows/Linux). `miner_gpu_mem_offset` — always false (nvidia-smi has no memory offset; NVAPI/Afterburner-style
OC isn't used). `miner_benchmark` — same as `miner`. `miner_installed_games` — `/apps/installed` can scan (Windows, Linux).

### Config (`[miner]` in config.toml)

See `MinerConfig` in `web/src/lib/types/miner.ts` and `docs/MINER.md`. Key fields: `enabled`, `bzminer_path`,
`auto_start`, `resume_after_restart`, `default_coins`, `[miner.coins.<id>] wallet/pool/api_port/worker/gpu_intensity/cpu_threads`,
`[miner.thermal]`, `[miner.restart]`, `[miner.rules]` (schedule `windows`, `require_idle`, `require_ac_power`,
`pause_processes`, `gpu_busy_pct`), `electricity_usd_per_kwh`, `extra_watts`, `notify_desktop`,
`on_start_action`/`on_stop_action` (`{id, args}` — run any registered action, e.g. a fan profile),
`auto_switch` (bool: every 60 s switch each device to the most profitable measured coin; 30 min cooldown, needs
`auto_switch_min_gain_usd` more per day (default 0.10, 0–100; a paying coin always beats a losing one); idles when every
coin loses money), `gpu_oc {power_limit_w?: 60–175, core_lock_mhz?: 1000–2700,
mem_offset_mhz?}` (applied live with `nvidia-smi -pl` / `-lgc`, no miner restart; reset to driver defaults when
cleared; `mem_offset_mhz` is reported unsupported in `gpu_oc.error`), `tou_rates [{from:"HH:MM", to:"HH:MM", price}]`
(time-of-use $/kWh; `electricity_usd_per_kwh` outside them; electricity cost uses the 24 h average),
`coins.<id>.backup_pool` (alternates between `pool` and `backup_pool` on each sustained pool disconnect).

Status additions: `rules.override_until_ms`, `rules.override_until_app`; `gpu.driver_version`,
`gpu.power_limit_default_w/min_w/max_w`; `gpu_oc {power_limit_w, core_lock_mhz, mem_offset_mhz:null, configured,
error, applied_ms, supported:{power_limit, core_lock, mem_offset}}`; `auto_switch {enabled, min_gain_usd, idle:[coin], last}`;
`earnings.electricity_rate_now_usd_per_kwh`, `earnings.electricity_rate_avg_usd_per_kwh`; per coin `backup_pool`,
`on_backup_pool`. `/miner/earnings` payments gain `price_usd` (price when the agent first saw the payout, within 6 h)
and `usd` (null for older payouts).

## AI (`ao-ai`)

Gemini/Claude via the Antigravity CLI (`agy`, enterprise subscription) with an optional Purdue
GenAI Studio backup. See `docs/AI.md` for setup and privacy. TS types are in `web/src/lib/types/ai.ts`.
Generation returns 501 `unsupported` when neither provider is available and 409 `conflict`
when AI is disabled (`GET /ai/status`,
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

`Proposal = {proposal_id, action, title, args, reason, effect?, expect?, dangerous, status: "proposed|running|executed|failed|rejected", result?, error?, source, created_ms}`.
`effect` is the model's short description of the change ("Turbo → Silent · quieter fans"), `expect`
the outcome the user should notice ("about 5 °C cooler in a few minutes"); both optional. An executed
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
| GET | `/ai/status?quota=1&warm=0` | → `{ready, enabled, agy_path, defaults:{chat,fast,vision,features:{<feature>:model}}, effort, warm_sessions, runner:{sessions[],busy,spawning,queued,max_processes,warm_keys[],stats:{<model>:{calls,errors,cold_starts,input_tokens,output_tokens,avg_latency_ms,avg_first_delta_ms}},recent[]}, quota:[{group,model,remaining_pct,reset,reset_ms}]\|null, briefing_generated_ms, anomalies_enabled, background_model, background_paused: string\|null, uptime_s}` (`background_paused` = reason while background AI is paused for low quota, from cached quota). Calling it pre-warms the default models (unless `warm=0`); `quota=1` forces a fresh `agy usage`. |
| GET | `/ai/models?refresh=1` | → `{models:[{id,name,family,effort,quota_remaining}], defaults:{chat,fast,vision}, effort}` (cached 1 h) |
| GET | `/ai/settings` | → full `[ai]` config plus read-only `purdue_backup_configured` and `purdue_backup_model` fields |
| PUT | `/ai/settings` | `{purdue_backup_enabled: boolean}` changes the backup provider setting. Enabling requires a local `ai/purdue.key` file. The key stays on the agent. |
| PUT | `/ai/settings` | any of `{chat_model, fast_model, vision_model, effort, warm_per_model, warm_keepalive_min, briefing_interval_min, briefing_morning, anomalies_enabled, anomaly_max_per_hour, agy_path, pause_background_below_pct, background_model, background_model_until_ms}` (`""` clears `vision_model`/`effort`/`agy_path`; `null`/`""` clears `background_model` and its expiry) → full config. `pause_background_below_pct` (0–90, 0 = off): scheduled briefings and anomaly explanations are skipped while the background model's remaining quota (`agy usage`, 5-min cache) is below it; unknown quota never pauses, explicit refresh/check still runs. `background_model` overrides `fast_model` for briefing + anomaly watch until `background_model_until_ms` (epoch ms, `null` = until cleared) |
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
| POST | `/ai/automation` | Send `{text, workflow:true, model?}` for an editable `{source, warnings, model}` without a proposal. Default mode accepts `{text, model?}` → `{automation: AutomationDraft, explanation, warnings[], proposal: Proposal\|null (automations.create), model, latency_ms}` |
| POST | `/ai/shortcut` | `{text, model?}` → `{shortcut:{name, icon, color, actions:[{action,args,delay_s?,continue_on_error?}], dangerous}, explanation, warnings[], proposal: Proposal\|null (shortcuts.create), model, latency_ms}`. Unknown actions are removed with a warning |
| GET | `/ai/anomalies` | → `{enabled, interval_s, max_per_hour, recent:[{ts,flags,title,explanation,model,error,proposal: Proposal\|null, severity, paused?}], last_check}` (`proposal` = one-tap fix the model suggested, with its current status; for CPU/GPU heat without one, a deterministic `perf.set_mode {mode:"silent"}` proposal when not already Silent. `severity`: `alert` = a hard limit/failure flag (CPU ≥92 °C, GPU ≥86 °C, memory ≥93 %, disk ≥96 %, battery ≤8 %, miner error/hashrate drop/rejects), else `suggestion` when there's a proposal or the explanation doesn't call it normal, else `info`. `paused` = why the model was skipped (low-quota pause)) |
| POST | `/ai/anomalies` | `{force?: true}` → run the heuristics now: `{ts, flags:[{key,title,detail}], new, rate_limited, explanation\|null, proposal: Proposal\|null, severity\|null, paused\|null, model?, error?}` (`force` ignores the low-quota pause) |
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
| `system` | `SystemSample` = `{ts, cpu:{usage,per_core[],freq_mhz,name,cores,threads,temp_c,per_core_mhz?[],clusters?:[{name,kind:"performance\|efficiency",cores,threads[],max_mhz}]}, mem:{used,total,available,percent,swap_used,swap_total}, gpu:[{index,name,usage,mem_used,mem_total,temp_c,power_w,power_limit_w,fan_pct,clock_mhz,mem_clock_mhz,source,encoder_pct,decoder_pct}], disks:[{name,mount,used,total,fs,removable,read_bytes_s,write_bytes_s,smart?:{status:"healthy\|warning\|failing",wear_pct,temp_c,reallocated,power_on_hours,model,interface,written_bytes,spare_pct,unsafe_shutdowns}}], disk_io:{read_bytes_s,write_bytes_s}, net:{rx_bps,tx_bps}, battery:{percent,state,plugged,time_to_empty_s,time_to_full_s,power_w,health_pct,cycles,design_wh,full_wh,energy_wh,voltage_v,temp_c,vendor,model}\|null, fans:[{name,rpm}], uptime_s, process_count, load:{one,five,fifteen}\|null, top:{cpu:[{pid,name,cpu,mem}×5], mem:[…×5], gpu?:[{pid,name,gpu,vram\|null}×≤5]}, idle_s:number\|null}` | 2 s with subscribers, 10 s idle. GPU is polled every 60 s when idle so the dGPU can sleep. Disk I/O is bytes/s since the previous sample (sysinfo; 0 where the OS doesn't report it). `idle_s` = seconds since the last keyboard/mouse input (Windows `GetLastInputInfo`, macOS `HIDIdleTime`; `null` on Linux). `per_core_mhz` = effective clock per logical CPU while a client is connected (Windows PDH `Processor Information(*)` frequency × % performance; Linux cpufreq; omitted on macOS). `clusters` = hybrid core groups (Windows `GetLogicalProcessorInformationEx` EfficiencyClass; named P-core/E-core on Intel, Zen 5/Zen 5c on Ryzen AI; omitted when every core is the same class or off Windows). `encoder_pct`/`decoder_pct` = NVENC/NVDEC load (NVML only, else null). `smart` = health of the physical drive under the volume (Windows `Get-PhysicalDisk` + `Get-StorageReliabilityCounter`, probed every 30 min; the reliability counters are null without an elevated agent; omitted on Linux/macOS). `top.gpu` = busiest GPU processes (≥ 0.5 %, Windows GPU Engine counters; `vram` from NVML per-process usage, null when unknown). No `npu` (no public NPU load API) and no `displays` here: use `GET /display` |
| `processes` | `{ts, total, processes:[ProcInfo] (top 150 by CPU)}`. `ProcInfo` = the `/processes` row plus optional `gpu` (%; Windows PDH GPU Engine counters, busiest engine type), `disk_read_bytes_s`, `disk_write_bytes_s`, `priority`, `efficiency` (Windows EcoQoS), `description` (file description, filled in the background). `status:"stop"` while suspended | with the `system` sample, only while a client is connected. Per-pid history and per-app baselines are recorded on every sample, even with no client connected |
| `process` (event, not cached) | `{event:"start"\|"exit", name, pid, title}` | when an executable name appears/disappears between samples (max 20 per sample). Use as an automation event trigger: `{type:"event", topic:"process", contains:"steam.exe"}` |
| `perf` | `PerfState` = `{mode, mode_source:"alwayson\|bios\|os\|unknown", modes[], backend:"asus\|windows_power_mode\|platform_profile"\|null, os_power_mode, charge_limit, charge_limit_supported, charge_limit_range:[20,100], charge_once:ChargeOnce, gpu_mode:"eco\|standard\|ultimate"\|null (the mode in effect now, even when a MUX change is queued), gpu_mode_supported, gpu_mode_pending:"eco\|standard\|ultimate"\|null (MUX change queued for the next restart), gpu_mode_deferred:"eco"\|null (waiting for apps to release the dGPU), gpu_mode_deferred_waiting:[label], fan_curves_supported, curves:{mode, cpu:FanCurve, gpu:FanCurve}\|null, custom_curve_modes[], sync_windows_power_mode}`, where `FanCurve = {points:[{temp,pct}×8]\|null, custom, default}` | on change, plus a 30 s poll |
| `perf.sensors` | `{ts, cpu_w\|null (Windows Energy Meter package power, when the counter exists), cpu_mhz\|null (PDH Processor Frequency × % Processor Performance), gpu_w, gpu_mhz (NVML), gpu_hotspot_c:null}` | every 2 s while a client is connected |
| `perf.profiles` | `ProfilesState` (see `GET /perf/profiles`) | on change and every 30 s when the active profile / override changes |
| `power` | `{supported, actions[], scheduled:{action,at_ms,in_s,delay_s,scheduled_ms,require_idle_s,wake_at_ms}\|null (`delay_s` = original delay, for progress; `at_ms` moves 15 min at a time while an idle-gated action waits), keep_awake:{active,until_ms,display,since_ms,until:{kind:'process',app,title}\|{kind:'job',job_id,app,title}\|null}, wake: WakeInfo\|null (see `GET /power/wake`), reboot:{pending, reasons:['windows_update'\|'cbs'\|'file_rename'\|'packages'], since_ms, updates:[title]}\|null, mem_trend:{pct_per_day, since_ms, now_pct, top:[{name, grew_mb}]}\|null (least-squares fit of memory % since boot; null until ≥ 6 h of samples)}`. Wake/reboot/memory refresh every 5 min (reboot every 30 min) | on change |
| `network` | `{online, interfaces:[{name,description,kind:"ethernet\|wifi\|cellular\|vpn\|virtual\|loopback\|other",up,mac,ipv4[] (CIDR),ipv6[],gateway,dns[],speed_mbps,default}], default_interface, local_ip, gateway, dns[], wifi:{ssid,signal (0-100),bssid,radio,band,channel,rx_mbps,tx_mbps,auth,state,interface}\|null, ssid, signal, public_ip, public:{ip,country,colo,fetched_ms}\|null, latency_ms (TCP to 1.1.1.1:443), ts}` | 15 s with subscribers, 60 s idle. Public IP is cached 10 min |
| `lighting` | `GET /lighting` body | on change (set, battery rule) |
| `network.speedtest` | `{running, phase:"idle\|ping\|down\|up\|done\|error", ping_ms, jitter_ms, down_mbps, up_mbps, progress (0-1), server, error, started_ms, finished_ms, trigger}` (after a cancel: `phase:"idle", error:"cancelled"`, partial results kept) | ~4×/s during a test |

### Endpoints

| Method | Path | Body / query → response |
|---|---|---|
| GET | `/system` | → latest `SystemSample` (409 until the first sample, ~1 s after start) |
| GET | `/system/history?points=150&since=<ms>&window_ms=600000` | → `{window_ms, interval_ms, points:[{ts,cpu,mem,cpu_temp,gpu,gpu_temp,gpu_power,rx_bps,tx_bps,battery,battery_w,disk_read,disk_write,cpu_fan_rpm,gpu_fan_rpm,fan_cpu,fan_gpu}]}` (`fan_cpu`/`fan_gpu` = aliases of `cpu_fan_rpm`/`gpu_fan_rpm`; null where fans aren't readable or for points stored before fans were recorded). Also the read-only action `system.history {window_ms?, points?, since?}` (same body; used by automation estimates). `window_ms` ≤ 600000 reads the 2 s ring; up to 86400000 (24 h) reads per-minute averages kept in memory since agent start; up to 604800000 (7 days) reads 10-minute averages persisted in `system/history-week.json` (survives restarts) plus the current bucket. Points are downsampled (averaged) to ≤ `points` (1-1500); `interval_ms` is the mean spacing of the returned points |
| GET | `/system/static` | → `{hostname, os:{family,name,version,build,kernel,arch,wsl,runtime:{kind:"native\|wsl\|container", wsl_version:1\|2\|null, distro\|null}, host_os:null}, machine:{vendor,model,family,bios}, cpu:{name,vendor,cores,threads}, memory:{total,swap_total}, gpus:[{name,vram,vendor,source}], boot_time_ms, agent_pid}` |
| GET | `/perf` | → `PerfState` |
| POST | `/perf/mode` | `{mode:"silent\|balanced\|turbo"}` → `PerfState`. ASUS: ATKACPI DEVS 0x00120075 (also syncs the Windows power mode overlay); otherwise the OS power mode (Windows overlay / Linux `platform_profile`). Re-applies saved custom curves for that mode |
| POST | `/perf/charge-limit` | `{limit: 20-100}` → `PerfState` (ASUS 0x00120057; Linux `charge_control_end_threshold`). Setting a limit by hand ends "charge to 100% once" |
| GET | `/perf/charge-limit/once` | → `ChargeOnce` = `{active, previous (limit to restore)\|null, until_ms\|null, started_ms\|null, revert:"unplug_or_time"}` |
| POST | `/perf/charge-limit/once` | `{hours? (1-48, default 12)}` → `PerfState` (which includes `charge_once`). Raises the limit to 100 %, then restores the previous limit after the PC is unplugged following a charge, or after `hours`. The state survives agent restarts (`system/charge-once.json`). Topic `perf.charge_once` on every change. 400 if the limit is already 100 %, 501 without charge-limit support. Actions `perf.charge_once` {hours?} and `perf.charge_once_cancel` |
| DELETE | `/perf/charge-limit/once` | → `PerfState`: restores the previous limit now |
| GET | `/battery/health-history` | → `{points:[{ts, full_wh, design_wh, cycles\|null}] (≤ 120, oldest first), last_calibrated_ms\|null (last discharge to ≤ 5 % followed by a charge to ≥ 99 %), report_ms\|null, stats:{window_days:30, days_recorded, samples, docked_pct, time_at_full_pct (≥ 98 %), avg_temp_c, peak_temp_c}, pack:{chemistry, serial}, source:"samples\|battery_report+samples"}`. Merges the agent's own daily capacity samples (one per minute; stats kept 30 days, points persisted in `system/battery-health.json`) with the history from the Windows battery report (`powercfg /batteryreport /xml`, refreshed daily). Stats fields are null until enough samples exist. 501 with no battery |
| GET | `/battery/apps` | → `{session:{from_ms,to_ms,live,start_pct,end_pct,drained_wh,avg_w\|null}\|null, apps:[{exe,name,share_pct,wh,fg_min}] (≤ 8, ≥ 1 %), other_pct, estimated:true}`: per-app battery use in the current (`live`) or latest unplugged stretch. An agent-side **estimate** (Windows' SRUM data is admin-only): each process tick on battery adds CPU % + 1.5 × GPU % × time per app plus foreground time (Windows `GetForegroundWindow`; 0 elsewhere); discharge is integrated from the battery rate. The lowest discharge rate seen (idle floor: screen, Wi-Fi, OS) becomes `other_pct`; the rest is split by activity share. Persisted in `system/battery-apps.json`. `session:null` until the PC has run on battery while the agent was up. Cap `battery_apps` |
| GET | `/lighting` | → `{supported, zones:1, mode:"static\|off", modes:["static","off"], color:"#ffffff", color_supported:false, brightness:0-3, speed:"medium", battery_off, lid:null}`. Keyboard backlight **level** only: Windows ASUS ATKACPI device `0x00050021` (DSTS presence bit 0x10000, level = low 7 bits; DEVS `0x80\|level`), Linux `/sys/class/leds/*::kbd_backlight` (scaled to 0-3), macOS unsupported. Aura colours/effects on Zephyrus models use the Aura USB HID protocol, which isn't implemented. Cap `lighting` |
| POST | `/lighting` | `{mode?:"static\|off", brightness?:0-3, battery_off?, color?, speed?}` → GET body. `static` restores the last non-zero level. `battery_off` = agent rule: backlight off when unplugged (level remembered and restored on AC; a manual change cancels the restore; persisted in `system/lighting.json`). Any colour other than `#ffffff`, `speed`, and effect modes (`breathing`/`cycle`/`rainbow`/`strobe`) → **501**; 501 when the backlight isn't controllable |
| POST | `/lighting/lid` | → **501** (Slash / AniMe lid lighting needs the ASUS USB protocol). Cap `lid_lighting` = false |
| GET | `/perf/curves?mode=` | → `{mode, cpu:FanCurve, gpu:FanCurve, limits:{points,min_temp,max_temp,min_last_pct,hot_temp,hot_min_pct}, rpm:{cpu?:[[pct,rpm]], gpu?:[[pct,rpm]]}\|null}`. `rpm` is learned on this PC: every 10 s, while the temperature is steady, the duty the active curve asks for is paired with the measured fan RPM (5 % buckets, ≥ 3 samples each; persisted in `system/perf-extra.json`) |
| POST | `/perf/curves` | `{fan:"cpu\|gpu", points:[{temp,pct}×8], mode?}` and/or `{cpu:[[temp,pct]×8], gpu:[[temp,pct]×8], mode?}` → `PerfState + {applied}`. Saved for the mode (default: current); written to hardware right away only when that mode is active. All curves are validated before anything is written |
| POST | `/perf/curves/reset` | `{fan?:"cpu\|gpu\|all", mode?}` → `PerfState` (the BIOS default is restored by re-selecting the mode) |
| POST | `/perf/gpu-mode` | `{mode:"eco\|standard\|ultimate", force?, close?:[process name], on_restart?, when_free?, cancel_deferred?}` → `PerfState` (+ `pending_restart:true` when a MUX change was queued). **Eco ↔ Standard** switch live (ASUS 0x00090020). Eco while apps hold the dGPU → `409 {error, code:"conflict", apps:[DgpuApp]}` unless `force` (they may crash); `close` first closes those processes gracefully (only names that hold the dGPU), waits 1.5 s and re-checks; `when_free:true` instead queues Eco until nothing holds the dGPU (checked every 5 s; `gpu_mode_deferred` / `gpu_mode_deferred_waiting` in `perf`), `cancel_deferred:true` cancels it. **Ultimate** (MUX, ASUS 0x00090016) needs a restart: without `on_restart` → `409 {error, code:"conflict", restart_required:true}`; with it the MUX is written (Eco is turned off first when going Eco → Ultimate), `gpu_mode_pending` is set until the next boot (re-selecting the current mode undoes it), and after an Ultimate → Eco restart Eco is switched on automatically. `when_free` with Ultimate → 400; 501 without the MUX device. The agent never restarts the PC itself |
| GET | `/perf/dgpu-apps` | → `{apps:[DgpuApp]}`, `DgpuApp = {name, pid, label, kind:"miner"\|"game"\|"app", hint, icon_url}` (processes with a compute/graphics context on the NVIDIA GPU, NVML); empty in Eco |
| GET | `/perf/limits?mode=` | → `{mode, active, cpu_boost:"disabled\|efficient\|aggressive"\|null, cpu_boost_default, cpu_boost_modes[], cpu_boost_supported, limits:[{id:"spl\|sppt\|fppt\|gpu_boost", label, short, hint, min, max, step:1, unit:"W", value, default, overridden}], limits_supported, defaults:"nominal", tuning:[], presets:[{id:"quiet\|stock\|max", label, hint, limits:{id:W}, tuning:{}}], guard:{enabled, last_revert:{ts, reason}\|null}}`. ASUS power-limit devices (SPL 0x001200A3, sPPT 0x001200A0, fPPT 0x001200C1, GPU Dynamic Boost 0x001200C0) are write-only, so `default` is a nominal per-mode figure. CPU boost = the power plan's PERFBOOSTMODE (AC+DC). `tuning` (CPU undervolt / GPU clock offsets) is always empty: that needs an SMU driver / NVAPI. 501 when neither limits nor boost are available |
| POST | `/perf/limits` | `{mode?, preset?:"quiet\|stock\|max", spl?, sppt?, fppt?, gpu_boost?}` → same as GET. Saved per mode and re-applied after every mode switch (the BIOS resets them); written now when that mode is active. Validated: ranges and SPL ≤ sPPT ≤ fPPT. `stock` (or dropping overrides) re-selects the mode so the BIOS reloads its own limits. Any non-zero tuning value → 501. Persisted in `system/perf-extra.json` |
| POST | `/perf/cpu-boost` | `{mode:"disabled\|efficient\|aggressive", mode_for?: perf mode}` → same as GET `/perf/limits`. The plan's original value is remembered and restored for modes without their own setting |
| POST | `/perf/guard` | `{enabled}` → `{enabled, last_revert}`. Stability Guard (default on): at agent start, if a Kernel-Power 41 (unexpected shutdown) or WHEA-Logger error happened since non-stock limits were applied, the limits go back to stock and a timeline warning explains why |
| GET | `/perf/sessions` | → `{sessions:[{id, label, app, icon_url, kind:"game\|browse\|work\|app\|mining\|idle", hours, cpu_temp, gpu_temp}] (≤ 8, busiest first; ≥ 15 min each), window_days:7}`. Once a minute the agent records what the PC is mostly doing (top process by CPU + GPU) with the CPU/GPU temperatures (`system/perf-sessions.json`) |
| GET | `/perf/profiles` | → `ProfilesState = {profiles:[PerfProfile], active:{profile_id, source:"app"\|"schedule"\|null, reason, until (ms, end of the schedule block)\|null}, base_mode, override:{until, profile_id, mode}\|null}`. `PerfProfile = {id, name, icon, mode, curve:"quiet\|balanced\|cool\|max\|custom"\|null, curves:{cpu:[[t,pct]×8], gpu:[[t,pct]×8]}\|null (for custom), gpu_mode:"eco\|standard"\|null, limits:"quiet\|stock\|max"\|null, apps:[{exe, name, icon_url?}], schedule:[{id, start, end (minutes from midnight; end < start wraps), days:[0=Sun…] (empty = every day)}], when_mining, enabled}`. Every 30 s (and after each change) a profile whose app is running wins, then the first schedule block covering now (`when_mining`: only while a miner process runs). The mode you had is remembered (`base_mode`) and restored when nothing matches. The profile's curves and limits preset are written to the hardware without replacing the mode's saved ones; GPU mode is never forced (Eco waits for apps to close). A manual `POST /perf/mode` while a profile is in control pauses profiles for 60 min (or keeps a running pause). Persisted in `system/perf-profiles.json` |
| POST | `/perf/profiles` | `ProfileInput` (PerfProfile without id) → `PerfProfile`. 400: empty name, unknown mode / curve / limits preset, Ultimate, invalid custom curve, a block starting and ending at the same minute. Max 50 |
| PUT | `/perf/profiles/{id}` | partial `ProfileInput` → `PerfProfile` (re-applied if it is the active one); 404 unknown id |
| DELETE | `/perf/profiles/{id}` | → `{ok:true}` (if it was active, the base mode comes back) |
| POST | `/perf/profiles/override` | `{minutes (1-720, default 60), mode?}` → `ProfilesState`: pause profiles until `override.until`; the PC stays on `mode` (or the current/base mode) |
| DELETE | `/perf/profiles/override` | → `ProfilesState`: hand control back to the profiles now |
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
| GET | `/processes/icons?names=chrome.exe,code.exe` | → `{icons:{<name as requested, lower-case>: "data:image/png;base64,…"\|null}}` (≤ 64 names; `.exe` optional). Each name is mapped to a running process's exe; the exe's main icon is extracted at 48×48 (`SHDefExtractIconW` → PNG) and cached in memory per exe path. `null` = not running / no icon. 501 off Windows. Cap `process_icons` |
| GET | `/processes/icon?exe=<full path>` | → `image/png` (48×48, `Cache-Control: private, max-age=86400`); 404 if the file is missing or has no icon; 501 off Windows. (No `icon_url` on `/processes` entries: an `<img>` can't send the bearer token, so the client uses the batched endpoint above.) |
| GET | `/startup` | → `{items:[{id, name, publisher\|null, command, location:"registry\|folder\|task", enabled, impact:"none", delay_ms:null, scope:"user\|machine"}]}`. Windows sources: HKCU/HKLM `…\CurrentVersion\Run` (+ HKLM WOW6432Node), the user and all-users Startup folders (`.lnk` targets are read), and non-`\Microsoft\` scheduled tasks with a logon trigger. Enabled state for Run/folder entries = Task Manager's `Explorer\StartupApproved\{Run,Run32,StartupFolder}` blobs (byte 0 even = enabled). `publisher` = Authenticode signer of the exe (task author as a fallback). `impact` is always `none` ("Not measured") and `delay_ms` null: Windows keeps Task Manager's impact numbers in a private diagnostics store with no supported API. `id` is stable (`<source>-<slug>-<hash>`). 501 off Windows. Cap `startup` |
| POST | `/startup/{id}` | `{enabled}` → the updated item. Run/folder entries: writes the `StartupApproved` value like Task Manager (`02…` / `03…`+FILETIME). Tasks: `Enable-/Disable-ScheduledTask`. `scope:"machine"` entries (HKLM, all-users folder, system tasks) need an elevated agent → 400 with an explanation. Disabling the AlwaysOn agent's own entry → 400; unknown id → 404. Action `startup.set_enabled` |
| GET | `/power` | → `power` topic payload |
| GET | `/power/plans` | OS power plans → `{plans:[{id, name, active}], active: id\|null}`. Windows: `powercfg /list` (id = scheme GUID); Linux: power-profiles-daemon (id = profile name); 501 elsewhere. Cap `power_plans` |
| POST | `/power/plan` | `{id}` (id or plan name, case-insensitive) → same as GET after switching; 404 unknown plan. Action `power.set_plan` |
| POST | `/power/{lock\|sleep\|hibernate\|restart\|shutdown\|logout\|display_off}` | `{delay_s?, require_idle_s?, wake_at_ms?}` (delay ≤ 7 days) → `{ok, action, scheduled:false}`, or with a delay / idle gate the `power` payload + `ok`. A new schedule replaces the old one. Sleep/restart/… run ~0.6 s after the reply. The PC gets a desktop toast when scheduling and 1 min before. `require_idle_s` (1-86400; 400 if the OS can't report idle time): when due, the action is postponed 15 min at a time until the user has been idle that long (gives up after a day with a timeline warning). `wake_at_ms` (sleep/hibernate only, 1 min-7 days after the action; else 400 "Pick a wake time between 1 minute and 7 days from now"): arms the AlwaysOn wake timer right before sleeping; if arming fails the sleep is cancelled (timeline error) |
| POST | `/power/cancel` | → `power` payload (also runs `shutdown /a` on Windows) |
| POST | `/power/keep-awake` | `{enabled, minutes? (≤ 10080), display?, until?}` → `power` payload. `until: {kind:'process', app, title}` ends keep-awake once the process has been gone ~20 s (400 if it isn't running); `{kind:'job', job_id, app, title}` (a `GET /power/jobs` id) ends it after the job has been undetected for 3 checks 30 s apart. `until` replaces `minutes`; timeline "Keep awake ended — {title} finished" |
| GET | `/power/wake` | Refreshes and returns WakeInfo `{last_wake:{ts, source:'power_button'\|'wake_timer'\|'wol'\|'keyboard'\|'mouse'\|'lid'\|'usb'\|'scheduled_task'\|'unknown', detail}\|null, last_sleep_ms, wol:{supported, armed, iface, mac, from_off, relay:null}, timers_allowed, timer:{at_ms,label}\|null (ours), others:[{at_ms,label}]}`. Windows: `powercfg /lastwake`, Power-Troubleshooter event 1, Kernel-Power 42, `/devicequery wake_armed`, RTCWAKE plan setting, `Get-NetAdapter(PowerManagement)`, Fast Startup registry, `/waketimers`. `from_off` = wired NIC armed + Fast Startup on (wake from full S5 depends on BIOS settings Windows can't read). Linux: sysfs/ethtool/rtc0. 501 on macOS. Cap `power_wake` |
| POST | `/power/wake-timer` | `{at_ms\|null}` (1 min-7 days ahead) → `power` payload. One AlwaysOn wake timer at a time (`CreateWaitableTimer` + `SetWaitableTimer(fResume)`; Linux `/sys/class/rtc/rtc0/wakealarm`). 501 if the firmware can't resume from timers or on macOS. Note: the plan's "Allow wake timers" must be on (`wake.timers_allowed`). Action `power.wake_timer` |
| GET | `/power/jobs` | → `{jobs:[{id:'proc:<group>', kind:'render'\|'download'\|'encode'\|'build'\|'other', app, title, detail, progress:null, eta_s:null}]}`: long-running work detected from known process names (Blender, Resolve, ffmpeg, HandBrake, cargo/MSBuild, Steam/Epic/… downloads, Windows Update, installers) that are actually busy (CPU ≥ 5 % / GPU ≥ 15 %, downloads ≥ 0.5 MB/s rx or 2 MB/s disk writes). No progress/ETA (no honest source) |
| POST | `/power/wol/test` | → `{ok, checks:[{id:'nic'\|'armed'\|'fast_startup'\|'from_off'\|'relay'\|'packet', label, ok:bool\|null, detail}], packet:{sent_via, received, ms}\|null, ts}`. Sends a real magic packet for this PC's wired MAC to the broadcast address while listening on UDP 9. 501 where wake info isn't available |
| GET | `/network` | → `network` payload (fresh) |
| POST | `/network/ping` | `{host, count? (1-20, default 4)}` → `{host,sent,received,loss_pct,times_ms[],min_ms,avg_ms,max_ms,ip}` |
| GET | `/network/devices` | → `{devices:[{ip,mac,kind,iface,hostname,vendor,wakeable}]}` (ARP/neighbour table; multicast and broadcast are filtered out). `hostname` = reverse lookup (Windows resolver incl. NetBIOS/LLMNR, Linux `getent hosts`, macOS `host`), cached 10 min, ≤ 2.5 s wait (slow lookups fill the cache for next time). `vendor` from a small built-in OUI table; locally administered (randomised) MACs → `"Private"`; otherwise null. `wakeable`: `false` for randomised/locally administered or multicast MACs (a magic packet can't target an address that changes), otherwise `null` — whether a NIC answers Wake-on-LAN can't be read over the network |
| POST | `/network/wol` | `{mac, broadcast? (IPv4, default 255.255.255.255), port? (9)}` → `{ok,mac,broadcast,port}` |
| POST | `/network/speedtest` | body `{trigger?: "manual"\|"scheduled"}` (default manual; the `network.speedtest` action defaults to `scheduled` since actions are usually run by automations) → `{ok, started:true, topic:"network.speedtest"}` (409 if one is already running). The test uses Cloudflare: 10 pings, 10 s download (6 streams), 8 s upload (4 streams) |
| GET | `/network/speedtest` | → current/last `SpeedState` |
| POST | `/network/speedtest/cancel` | → `{ok, cancelled}` (`cancelled:false` when nothing was running) |
| GET | `/network/speedtest/history` | → `{results:[{ts, down_mbps, up_mbps, ping_ms, jitter_ms, server, trigger}]}` (`trigger` = `scheduled`\|`manual`; older entries `manual`): the last 20 finished tests, oldest first (50 kept in `system/speedtest-history.json`) |
| GET | `/network/usage` | → `{today:{rx_bytes,tx_bytes}, month:{rx_bytes,tx_bytes,start:"YYYY-MM-01"}, days:[{date,rx_bytes,tx_bytes}]×30 (oldest first, zero-filled), cap_bytes\|null}`. Counted by the agent every 30 s over physical/VPN adapters (virtual adapters skipped), by local date; data before the agent was installed isn't known. 400 days kept in `system/net-usage.json` |
| PUT | `/network/usage` | `{cap_bytes\|null}` (monthly data cap for the UI) → the usage payload |
| GET | `/network/apps` | → `{apps:[{name (no .exe), pid (busiest pid), rx_bps, tx_bps (bits/s, smoothed over ~2 s), today_bytes (rx+tx since local midnight), paused, limit_bps\|null}], limit_scope:"upload"}`, busiest first (≤ 60). Windows only: Microsoft-Windows-Kernel-Network ETW session, needs the agent elevated; otherwise 501 with the reason and cap `network_apps` false |
| POST | `/network/apps/{pause\|resume\|limit}` | `{name, limit_bps?}`: same as the `network.app_*` actions |
| POST | `/network/dns` | `{host}` → `{host, results:[{server, label:"Router\|System\|Cloudflare\|Google", ms\|null, addresses[], error\|null}]}`: one A query to each of the default interface's IPv4 DNS servers (≤ 2; "Router" when it is the gateway), 1.1.1.1 and 8.8.8.8, 2 s timeout each. IP literals → 400 |
| POST | `/network/traceroute` | `{host}` → `{host, ip, hops:[{hop, ip\|null, host\|null, rtt_ms:[…]\|null}]}` (Windows `tracert -d -h 20 -w 800`, Unix `traceroute -n -q 3 -w 1 -m 20`; can take up to ~60 s). `host` = cached reverse DNS (≤ 2 s); `<1 ms` reads as 0.5. Timed-out hops have `ip:null, rtt_ms:null` |
| GET | `/network/blocked` | → `{devices:[{ip, mac\|null, name\|null, since_ms}]}`: LAN devices blocked from reaching this PC |
| POST | `/network/block` | `{mac?, ip?, name?}` (one of mac/ip; a MAC is resolved through the ARP table, 404 when it isn't on the network) → `{ok, devices}`. Windows Firewall rule pair (in + out) `AlwaysOn block device <ip>`; needs an elevated agent. When a blocked MAC shows up at a new IP (DHCP), the rule follows it. Loopback/multicast → 400. 501 on Linux/macOS. Cap `network_block_device` |
| POST | `/network/unblock` | `{mac?, ip?}` → `{ok, devices}`; 404 when nothing matches |
| GET | `/network/wifi` | → `{enabled, prefer_ethernet: bool\|null (null = no Ethernet adapter / not offered), interface, current:{ssid, bssid, signal_pct, band:"2.4 GHz\|5 GHz\|6 GHz", channel, link_mbps, secure, auth}\|null, networks:[{ssid, signal_pct, secure, known, band, auth, current}] (one per SSID, strongest first; hidden networks skipped), scanned_ms, scan_error?}`. Windows: `netsh wlan show interfaces / networks mode=bssid / profiles` (English output) + `Get-NetAdapter`/`Get-NetIPInterface`; Windows 11 24H2 refuses WLAN queries without Location access → `networks:[]` and `scan_error` says how to allow it. Linux: `nmcli`. macOS: `networksetup` (no nearby-network scan → `scan_error`). 501 when there is no Wi-Fi adapter / NetworkManager. Cap `wifi` |
| POST | `/network/wifi/connect` | `{ssid, password?}` → `{ok, ssid, changed}` (`changed:false` = already on it). Errors: 400 `ssid is required`, 404 `Can't see a network called X`, 409 `Turn Wi-Fi on first`, 400 `X needs a password`, 400 `Wrong password for X…` (Windows: the new profile is removed again), 400 for enterprise/WEP networks. Windows: a saved profile → `netsh wlan connect`; otherwise a WLAN profile XML (WPA2PSK/WPA3SAE/WPAPSK/open, from the scan's authentication) is written to a temp file, added with `netsh wlan add profile` (then deleted) and connected; waits ≤ 20 s for the association. Linux: `nmcli connection up` / `nmcli dev wifi connect`. Action `wifi.connect` ⚠️. Cap `wifi_control` |
| POST | `/network/wifi/enabled` | `{on}` → `{ok, enabled}`. 409 when turning off would leave the PC without another link (or when that can't be determined). Windows: `netsh interface set interface admin=…` (needs an elevated agent → 400; a radio switched off in Quick Settings → 409). Linux: `nmcli radio wifi`. macOS: `networksetup -setairportpower`. Action `wifi.set_enabled` ⚠️ |
| POST | `/network/wifi/prefs` | `{prefer_ethernet}` → `{ok, prefer_ethernet}`. Windows: pins interface metrics (`Set-NetIPInterface`: Ethernet 5, Wi-Fi 50, automatic metric off; `false` restores automatic metrics). Needs an elevated agent (→ 400); no Ethernet adapter → 409; 501 on Linux/macOS. Action `network.prefer_ethernet` |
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
| POST | `/files/restore` | `{paths[]}` (original locations of trashed items) → `{ok, restored, entries: Entry[]}`. Restores the newest matching Recycle Bin / XDG Trash item per path (case-insensitive on Windows). 404 when none of them are in the bin any more, 409 when something already exists at the original location. macOS → 501 (no public API) |
| POST | `/files/move` | `{paths[], dest}` → `{ok, moved: Entry[]}`. `dest` must be a folder; name clashes get ` (1)`; moving a folder into itself → 400; protected folders are refused like `/files/delete`. Falls back to copy + delete across volumes |
| POST | `/files/copy` | `{paths[], dest}` → `{ok, copied: Entry[]}` (recursive; symlinks are skipped) |
| POST | `/files/share` | `{path, ttl_s}` → always **501**: every agent route requires sign-in and there's no unauthenticated signed-download route yet |
| GET | `/files/preview?path=&size=512` | → `image/jpeg` poster (64-1600 px, cached) for images, HEIC/RAW/AVIF, PDF (first page) and videos (frame). Headers `x-page-count` / `x-duration-s` when known. Windows: shell thumbnail handlers (`IShellItemImageFactory`; PDF needs a handler such as Acrobat/PowerToys, HEIC the HEIF extension); Linux: `pdftoppm`/`pdfinfo`, `ffmpeg`/`ffprobe`, `heif-convert`; macOS: `qlmanage` + `mdls`. No poster → 415 `{error, code:"unsupported"}`. No text previews (use `/files/download?inline=true` with `Range`) |
| GET | `/files/duplicates?path=&min_size=1048576&hidden=false` | → `{path, groups:[{size, keep, entries: Entry[], wasted}], wasted, scanned, elapsed_ms, truncated}`. Default root = home (not every drive). Groups by size, then SHA-256 of the first+last 64 KiB, then the full file; `keep` = the original-looking copy (no "(1)"/"copy" suffix, shortest path, oldest). Bounded: 50 s, 500k files, 300 groups (`truncated`) |
| GET | `/files/usage?path=&refresh=false` | → `{path, total, free, used, categories:[{id:"games\|apps\|media\|system\|docs\|other", label, size}], folders:[{name, path, size, items}] (top 12), scanned_ms, elapsed_ms, partial}`. Default = the volume holding home; at a volume root the space the walk couldn't see counts as System. 40 s budget (`partial` = lower bounds), cached 10 min unless `refresh` |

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
| `perf.set_gpu_mode` | `{mode:"eco\|standard\|ultimate", force?, close?, on_restart?, when_free?, cancel_deferred?}` (a 409 becomes an error message) | ⚠️ |
| `perf.set_limits` | `{mode?, preset?, spl?, sppt?, fppt?, gpu_boost?}` | ⚠️ |
| `perf.set_cpu_boost` | `{mode:"disabled\|efficient\|aggressive", mode_for?}` | |
| `perf.pause_profiles` | `{minutes?, mode?}` | |
| `perf.resume_profiles` | — | |
| `process.kill` | `{pid, force?}` | ⚠️ |
| `process.kill_by_name` | `{name, force?}` | ⚠️ |
| `process.set_priority` | `{pid, priority}` | |
| `process.suspend` · `process.resume` | `{pid}` | |
| `process.set_efficiency` | `{pid, on}` | |
| `process.restart` | `{pid}` | ⚠️ |
| `power.lock` · `power.sleep` · `power.hibernate` · `power.display_off` | `{delay_s?, require_idle_s?, wake_at_ms? (sleep/hibernate)}` | |
| `power.restart` · `power.shutdown` · `power.logout` | `{delay_s?, require_idle_s?}` | ⚠️ |
| `power.cancel` | — | |
| `power.keep_awake` | `{enabled, minutes?, display?, until?}` | |
| `power.wake_timer` | `{at_ms\|null}` | |
| `network.ping` | `{host, count?}` | |
| `network.speedtest` | `{trigger?: scheduled\|manual}` (default scheduled) | |
| `system.history` | `{window_ms?, points?, since?}` → GET /system/history body (read-only) | |
| `lighting.set` | `{mode?, brightness?, battery_off?}` (see `POST /lighting`) | |
| `network.speedtest_cancel` | — | |
| `network.wol` | `{mac, broadcast?, port?}` | |
| `network.dns` · `network.traceroute` | `{host}` | |
| `network.app_pause` | `{name}`: Windows Firewall block rule pair (in + out) for the app's exe, named `AlwaysOn block <name>`; persists until resumed. The app must have used the network since the agent started | |
| `network.app_resume` | `{name}`: removes the block rule and any limit | |
| `network.app_limit` | `{name, limit_bps\|null}`: Windows QoS policy `AlwaysOn <name>` (`New-NetQosPolicy -ThrottleRateActionBitsPerSecond`); Windows can only throttle **upload**. Also un-pauses | |
| `network.restart_adapter` | `{name}` (an adapter from `/network`): `netsh interface set interface … admin=disabled/enabled` (Windows only) | ⚠️ |
| `network.block_device` | `{mac?, ip?, name?}` (see `POST /network/block`) | |
| `network.unblock_device` | `{mac?, ip?}` | |
| `startup.set_enabled` | `{id, enabled}` (see `POST /startup/{id}`) | |
| `wifi.connect` | `{ssid, password?}` (see `POST /network/wifi/connect`) | ⚠️ |
| `wifi.set_enabled` | `{on}` | ⚠️ |
| `network.prefer_ethernet` | `{on}` (alias `prefer_ethernet`) | |
| `files.open` | `{path}` | |
| `files.delete` | `{paths[], permanent?}` | ⚠️ |
| `files.restore` | `{paths[]}` | |
| `files.move` / `files.copy` | `{paths[], dest}` | |

### Fan-curve safety rules (enforced server-side)

8 points; temps 20-100 °C strictly increasing; pct 0-100 non-decreasing; every point ≥ 80 °C must be ≥ 40 %;
last point ≥ 50 %. Curves are stored per mode in config and re-applied when the mode is selected (and on agent
start when `apply_on_start`). ASUS encoding (G-Helper compatible): 16 bytes, 8 temps then 8 pct, DEVS 0x00110024 (CPU) /
0x00110025 (GPU); defaults read via DSTS with the mode index.

### Caps

`system` (always), `gpu` (NVML or nvidia-smi found), `battery`, `fans` (ATKACPI RPM / Linux hwmon / sysinfo),
`perf` (ASUS ATKACPI or OS power mode), `fan_curves` (ASUS, curve readable), `charge_limit`, `gpu_mode` (ASUS Eco
device present), `perf_limits` (ASUS power-limit devices present), `cpu_boost` (Windows power plan exposes PERFBOOSTMODE), `perf_sensors`, `processes`, `process_gpu` (Windows), `process_suspend`, `process_efficiency` (Windows), `power` (false
inside WSL), `files`, `network`, `speedtest`, `wol`, `network_dns`, `traceroute`, `network_usage`, `network_apps` (ETW
session running), `network_app_control` (Windows + `network_apps`), `eventlog` (Windows, Linux), `startup` (Windows), `process_icons`
(Windows), `wifi` / `wifi_control` (Windows, Linux, macOS; the endpoints still 501 without a Wi-Fi adapter), `power_wake` (Windows; Linux with
`/sys/class/rtc/rtc0/wakealarm`), `network_block_device` (Windows), `battery_apps` (battery present; estimates), `lighting` (keyboard backlight level
readable), `lid_lighting` (always false).

New-device watch: every 5 min the ARP table is compared with `system/lan-known.json` (the first run records
everything silently; static/multicast entries skipped; devices unseen for 90 days are forgotten). A new MAC adds a
`network` timeline entry `New device: <hostname> (<vendor>)` with detail `<ip> · <MAC>`.

## Workflows

Choose **Automations → New workflow**. Type or dictate a request and tap **Draft with Gemini**, or write the [workflow language](../web/public/workflow.txt) directly. Review the resulting commands and select a destination. All online uses the paired computers online at review time. Each copy follows its own computer's clock, events, pause state and cooldown. Later edits, deletions and run histories are local to each computer. Offline and newly paired devices do not automatically receive copies.

API clients can use an automation grant on each target. POST the source to `/automations/compile`. Check the returned `automation` and `dangerous` list. POST the automation object to `/automations` with `enabled: true` and only set `allow_dangerous: true` after approving the listed commands. A saved workflow survives token expiry. Disable or delete it explicitly to stop future runs.

Use GET `/actions` for machine-specific IDs and arguments. Local POST, PUT and DELETE steps use the API policy for device control, files, terminal, software, media, weather, calendar, notifications and related commands. All such steps require approval. Account administration, streaming, nested workflow requests and external URLs are unavailable. Compilation checks syntax, registered action IDs and API route patterns. Hardware support, request bodies and current resource IDs are checked at execution. Keep credentials out of prompts and workflow bodies, which can appear in saved automations.
