//! Web Push (RFC 8030 / 8291 / 8292) for the phone PWA: VAPID-signed, `aes128gcm`-encrypted
//! pushes of hub `alert`s and important timeline entries, honouring each subscription's
//! categories, quiet hours and the timeline mute rules, plus optional daily recaps (~08:00 /
//! ~21:00 in the subscriber's time zone, built deterministically from the timeline).
//!
//! State: `<data>/push.json` (subscriptions, bound to the paired device that created them) and
//! `<data>/push_vapid.key` (base64url PKCS#8 of the VAPID P-256 key, created on first use).
//! Crypto: `ring` (already in the dependency tree via rustls).
//!
//! Payload handed to the service worker (JSON): `{title, body, tag, url, level, source,
//! category, ts}`.

use crate::auth::AuthedDevice;
use crate::timeline_ext;
use ao_core::actions::spec;
use ao_core::timeline::{Level, TimelineEntry};
use ao_core::{now_ms, ApiError, ApiResult, Ctx};
use axum::extract::{Query, State};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use chrono::{DateTime, Datelike, NaiveTime, Timelike, Utc};
use parking_lot::Mutex;
use ring::rand::{SecureRandom, SystemRandom};
use ring::{aead, agreement, hkdf, signature};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, VecDeque};
use std::sync::OnceLock;
use std::time::Duration;

const MAX_SUBS: usize = 20;
const RECORD_SIZE: u32 = 4096;
/// Keep payloads well inside one 4096-byte record (minus tag, delimiter, push-service limits).
const MAX_PAYLOAD: usize = 3000;
/// Per subscription, rolling hour.
const MAX_PER_HOUR: usize = 30;
const MORNING: (u32, u32) = (8, 0);
const EVENING: (u32, u32) = (21, 0);
/// A recap still goes out this long after its slot (agent was asleep / just started).
const RECAP_GRACE_MIN: i64 = 90;
/// Categories the PWA lets you toggle; anything else is "other" (always delivered for alerts).
const KNOWN_CATEGORIES: [&str; 5] = ["temps", "miner", "updates", "camera", "offline"];

// ------------------------------------------------------------------ model

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Quiet {
    pub from: String,
    pub to: String,
    #[serde(default)]
    pub tz: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Recap {
    #[serde(default)]
    pub morning: bool,
    #[serde(default)]
    pub evening: bool,
    #[serde(default)]
    pub tz: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Sub {
    pub id: String,
    pub device: String,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    #[serde(default)]
    pub categories: Vec<String>,
    #[serde(default)]
    pub quiet: Option<Quiet>,
    #[serde(default)]
    pub recap: Recap,
    #[serde(default)]
    pub created_ms: i64,
    #[serde(default)]
    pub last_ok_ms: Option<i64>,
    #[serde(default)]
    pub failures: u32,
    /// "YYYY-MM-DD/morning" etc. of recaps already sent.
    #[serde(default)]
    pub recaps_sent: Vec<String>,
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    subs: Vec<Sub>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PushConfig {
    /// VAPID `sub` claim (push services want a contact URL / mailto).
    pub subject: String,
    /// Seconds a push service keeps an undelivered message.
    pub ttl_s: u32,
}

impl Default for PushConfig {
    fn default() -> Self {
        Self { subject: "mailto:alwayson-agent@users.noreply.github.com".into(), ttl_s: 4 * 3600 }
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Message {
    pub title: String,
    pub body: String,
    pub tag: String,
    pub url: String,
    pub level: String,
    pub source: String,
    pub category: String,
    pub ts: i64,
}

// ------------------------------------------------------------------ crypto (pure)

fn hkdf_fill(prk: &hkdf::Prk, info: &[u8], out: &mut [u8]) -> Result<(), ring::error::Unspecified> {
    struct Len(usize);
    impl hkdf::KeyType for Len {
        fn len(&self) -> usize {
            self.0
        }
    }
    prk.expand(&[info], Len(out.len()))?.fill(out)
}

/// RFC 8291 §3.3/3.4: content-encryption key + nonce from the ECDH secret.
pub fn derive(ecdh: &[u8], auth: &[u8], ua_pub: &[u8], as_pub: &[u8], salt: &[u8]) -> Result<([u8; 16], [u8; 12]), ring::error::Unspecified> {
    let prk_key = hkdf::Salt::new(hkdf::HKDF_SHA256, auth).extract(ecdh);
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_pub);
    key_info.extend_from_slice(as_pub);
    let mut ikm = [0u8; 32];
    hkdf_fill(&prk_key, &key_info, &mut ikm)?;
    let prk = hkdf::Salt::new(hkdf::HKDF_SHA256, salt).extract(&ikm);
    let mut cek = [0u8; 16];
    let mut nonce = [0u8; 12];
    hkdf_fill(&prk, b"Content-Encoding: aes128gcm\0", &mut cek)?;
    hkdf_fill(&prk, b"Content-Encoding: nonce\0", &mut nonce)?;
    Ok((cek, nonce))
}

/// One-record aes128gcm body (RFC 8188): salt ‖ rs ‖ idlen ‖ keyid(as_pub) ‖ ciphertext.
pub fn seal(cek: [u8; 16], nonce: [u8; 12], salt: &[u8; 16], as_pub: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, ring::error::Unspecified> {
    let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &cek)?);
    let mut buf = plaintext.to_vec();
    buf.push(0x02); // last-record delimiter, no padding
    key.seal_in_place_append_tag(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::empty(), &mut buf)?;
    let mut out = Vec::with_capacity(21 + as_pub.len() + buf.len());
    out.extend_from_slice(salt);
    out.extend_from_slice(&RECORD_SIZE.to_be_bytes());
    out.push(as_pub.len() as u8);
    out.extend_from_slice(as_pub);
    out.extend_from_slice(&buf);
    Ok(out)
}

/// Encrypt `plaintext` for a subscription (`ua_pub` = p256dh, 65 bytes; `auth` = 16 bytes).
pub fn encrypt(ua_pub: &[u8], auth: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, ring::error::Unspecified> {
    let rng = SystemRandom::new();
    let eph = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng)?;
    let as_pub = eph.compute_public_key()?.as_ref().to_vec();
    let mut salt = [0u8; 16];
    rng.fill(&mut salt)?;
    let peer = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, ua_pub);
    let (cek, nonce) = agreement::agree_ephemeral(eph, &peer, |ecdh| derive(ecdh, auth, ua_pub, &as_pub, &salt))??;
    seal(cek, nonce, &salt, &as_pub, plaintext)
}

/// ES256 VAPID JWT (RFC 8292).
pub fn vapid_jwt(key: &signature::EcdsaKeyPair, aud: &str, sub: &str, exp_s: i64) -> Result<String, ring::error::Unspecified> {
    let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
    let claims = B64.encode(json!({ "aud": aud, "exp": exp_s, "sub": sub }).to_string());
    let input = format!("{header}.{claims}");
    let sig = key.sign(&SystemRandom::new(), input.as_bytes())?;
    Ok(format!("{input}.{}", B64.encode(sig.as_ref())))
}

// ------------------------------------------------------------------ pure helpers

/// `https://host[:port]` of an endpoint (the VAPID `aud`). None unless https with a host.
pub fn origin(endpoint: &str) -> Option<String> {
    let rest = endpoint.strip_prefix("https://")?;
    let auth = rest.split(['/', '?', '#']).next()?;
    if auth.is_empty() || auth.contains('@') {
        return None;
    }
    Some(format!("https://{auth}"))
}

/// Push endpoints must be public https URLs (no IP literals / localhost — no SSRF via the agent).
pub fn valid_endpoint(endpoint: &str) -> bool {
    if endpoint.len() > 1024 || endpoint.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return false;
    }
    let Some(o) = origin(endpoint) else { return false };
    let hostport = &o["https://".len()..];
    let host = match hostport.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => h,
        _ => hostport,
    }
    .to_ascii_lowercase();
    !(host.is_empty()
        || host.starts_with('[')
        || host.contains(':')
        || host.parse::<std::net::Ipv4Addr>().is_ok()
        || host == "localhost"
        || host.ends_with(".localhost")
        || host.ends_with(".local")
        || host.ends_with(".internal")
        || !host.contains('.'))
}

fn hm(s: &str) -> Option<u32> {
    let t = NaiveTime::parse_from_str(s.trim(), "%H:%M").ok()?;
    Some(t.hour() * 60 + t.minute())
}

/// Is local minute-of-day `now_min` inside [from, to) (wrapping past midnight)?
pub fn in_quiet(q: &Quiet, now_min: u32) -> bool {
    let (Some(f), Some(t)) = (hm(&q.from), hm(&q.to)) else { return false };
    match f.cmp(&t) {
        std::cmp::Ordering::Equal => false,
        std::cmp::Ordering::Less => now_min >= f && now_min < t,
        std::cmp::Ordering::Greater => now_min >= f || now_min < t,
    }
}

/// Notification category for an alert / timeline entry (the PWA's toggles).
pub fn category_for(source: &str, title: &str) -> &'static str {
    let s = source.to_ascii_lowercase();
    let t = title.to_lowercase();
    if s.contains("miner") {
        "miner"
    } else if s == "packages" || s == "updates" || s == "update" {
        "updates"
    } else if s.contains("camera") || s == "motion" {
        "camera"
    } else if s == "thermal" || s == "temps" || ["temperature", "thermal", "overheat", "running hot", "°c"].iter().any(|k| t.contains(k)) {
        "temps"
    } else if s == "offline" || (s == "power" && ["sleep", "shut", "hibernat"].iter().any(|k| t.contains(k))) {
        "offline"
    } else {
        "other"
    }
}

/// Known categories follow the subscription's toggles; other alerts are always delivered.
pub fn wants(sub: &Sub, category: &str) -> bool {
    !KNOWN_CATEGORIES.contains(&category) || sub.categories.iter().any(|c| c == category)
}

fn local_now(tz: Option<&str>, now: DateTime<Utc>) -> chrono::NaiveDateTime {
    match tz.and_then(|t| t.parse::<chrono_tz::Tz>().ok()) {
        Some(z) => now.with_timezone(&z).naive_local(),
        None => now.with_timezone(&chrono::Local).naive_local(),
    }
}

/// Which recap (if any) is due for `sub` at `now`: (slot key, "morning" | "evening").
pub fn recap_due(sub: &Sub, now: DateTime<Utc>) -> Option<(String, &'static str)> {
    let local = local_now(sub.recap.tz.as_deref(), now);
    let min = (local.hour() * 60 + local.minute()) as i64;
    for (on, (h, m), name) in [(sub.recap.morning, MORNING, "morning"), (sub.recap.evening, EVENING, "evening")] {
        let slot = (h * 60 + m) as i64;
        if on && min >= slot && min < slot + RECAP_GRACE_MIN {
            let key = format!("{:04}-{:02}-{:02}/{name}", local.year(), local.month(), local.day());
            if !sub.recaps_sent.contains(&key) {
                return Some((key, name));
            }
        }
    }
    None
}

/// Deterministic recap of the timeline since `since_ms`, e.g. title "Good morning — Zephyrus
/// overnight", body "2 warnings: miner ×2 · 14 events · 3 unread. Latest: Miner restarted".
pub fn recap_message(period: &str, pc: &str, entries: &[TimelineEntry], since_ms: i64, unread: usize, now: i64) -> Message {
    let win: Vec<&TimelineEntry> = entries.iter().filter(|e| e.ts >= since_ms).collect();
    let attention: Vec<&TimelineEntry> = win.iter().copied().filter(|e| timeline_ext::is_attention(e.level)).collect();
    let mut by_src: Vec<(String, usize)> = Vec::new();
    for e in &attention {
        match by_src.iter_mut().find(|(s, _)| *s == e.source) {
            Some((_, n)) => *n += 1,
            None => by_src.push((e.source.clone(), 1)),
        }
    }
    by_src.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    let errors = attention.iter().filter(|e| matches!(e.level, Level::Error)).count();
    let title = match period {
        "morning" => format!("Good morning — {pc} overnight"),
        "digest" => format!("Daily digest — {pc}"),
        _ => format!("{pc} today"),
    };
    let mut parts: Vec<String> = Vec::new();
    if attention.is_empty() {
        parts.push(if win.is_empty() { "All quiet, nothing happened".into() } else { format!("All good — {} events, no warnings", win.len()) });
    } else {
        let srcs = by_src.iter().take(3).map(|(s, n)| if *n > 1 { format!("{s} ×{n}") } else { s.clone() }).collect::<Vec<_>>().join(", ");
        let n = attention.len();
        let what = if errors > 0 {
            format!("{n} need attention ({errors} error{})", if errors == 1 { "" } else { "s" })
        } else {
            format!("{n} warning{}", if n == 1 { "" } else { "s" })
        };
        parts.push(format!("{what}: {srcs}"));
        parts.push(format!("{} events", win.len()));
    }
    if unread > 0 {
        parts.push(format!("{unread} unread"));
    }
    let mut body = parts.join(" · ");
    if let Some(last) = attention.last() {
        body.push_str(&format!(". Latest: {}", last.title));
    }
    Message {
        title,
        body: cut(&body, 400),
        tag: format!("ao-recap-{period}"),
        url: "/#/timeline".into(),
        level: if errors > 0 { "warning".into() } else { "info".into() },
        source: "recap".into(),
        category: "recap".into(),
        ts: now,
    }
}

fn cut(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        s.chars().take(n.saturating_sub(1)).collect::<String>() + "…"
    }
}

pub fn payload(m: &Message) -> Vec<u8> {
    let mut m = m.clone();
    m.title = cut(&m.title, 120);
    m.body = cut(&m.body, 600);
    let mut b = serde_json::to_vec(&m).unwrap_or_default();
    if b.len() > MAX_PAYLOAD {
        m.body = cut(&m.body, 150);
        b = serde_json::to_vec(&m).unwrap_or_default();
    }
    b
}

/// Same alert title twice within 2 minutes (alert + its timeline mirror) is pushed once.
fn first_time(seen: &mut VecDeque<(i64, u64)>, title: &str, now: i64) -> bool {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    title.trim().to_lowercase().hash(&mut h);
    let k = h.finish();
    while seen.front().is_some_and(|(t, _)| now - t > 120_000) {
        seen.pop_front();
    }
    if seen.iter().any(|(_, x)| *x == k) {
        return false;
    }
    seen.push_back((now, k));
    true
}

// ------------------------------------------------------------------ state

fn store_lock() -> &'static Mutex<Option<Store>> {
    static S: OnceLock<Mutex<Option<Store>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn store_file(ctx: &Ctx) -> std::path::PathBuf {
    ctx.paths().data.join("push.json")
}

fn with_store<T>(ctx: &Ctx, f: impl FnOnce(&mut Store) -> (T, bool)) -> T {
    let mut g = store_lock().lock();
    let s = g.get_or_insert_with(|| std::fs::read(store_file(ctx)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    let (out, save) = f(s);
    if save {
        let path = store_file(ctx);
        let tmp = path.with_extension("json.tmp");
        if let Ok(b) = serde_json::to_vec_pretty(&*s) {
            if std::fs::write(&tmp, b).is_ok() {
                let _ = std::fs::rename(&tmp, &path);
            }
        }
    }
    out
}

fn subs(ctx: &Ctx) -> Vec<Sub> {
    with_store(ctx, |s| (s.subs.clone(), false))
}

fn subs_empty(ctx: &Ctx) -> bool {
    with_store(ctx, |s| (s.subs.is_empty(), false))
}

/// VAPID key pair + its base64url public key (created and persisted on first use).
fn vapid(ctx: &Ctx) -> ApiResult<&'static (signature::EcdsaKeyPair, String)> {
    static K: OnceLock<(signature::EcdsaKeyPair, String)> = OnceLock::new();
    static INIT: Mutex<()> = Mutex::new(());
    if let Some(k) = K.get() {
        return Ok(k);
    }
    let _g = INIT.lock();
    if let Some(k) = K.get() {
        return Ok(k);
    }
    let alg = &signature::ECDSA_P256_SHA256_FIXED_SIGNING;
    let rng = SystemRandom::new();
    let path = ctx.paths().data.join("push_vapid.key");
    let existing = std::fs::read_to_string(&path).ok().and_then(|t| B64.decode(t.trim()).ok()).and_then(|der| signature::EcdsaKeyPair::from_pkcs8(alg, &der, &rng).ok());
    let kp = match existing {
        Some(k) => k,
        None => {
            let der = signature::EcdsaKeyPair::generate_pkcs8(alg, &rng).map_err(|_| ApiError::internal("VAPID key generation failed"))?;
            std::fs::write(&path, B64.encode(der.as_ref())).map_err(|e| ApiError::internal(format!("saving VAPID key: {e}")))?;
            tracing::info!("created Web Push VAPID key");
            signature::EcdsaKeyPair::from_pkcs8(alg, der.as_ref(), &rng).map_err(|_| ApiError::internal("VAPID key unreadable"))?
        }
    };
    use signature::KeyPair;
    let public = B64.encode(kp.public_key().as_ref());
    Ok(K.get_or_init(|| (kp, public)))
}

/// Recent send times per subscription id (rate limit).
fn rate_ok(id: &str, now: i64) -> bool {
    static L: OnceLock<Mutex<HashMap<String, VecDeque<i64>>>> = OnceLock::new();
    let mut l = L.get_or_init(Default::default).lock();
    let q = l.entry(id.to_string()).or_default();
    while q.front().is_some_and(|t| now - t > 3_600_000) {
        q.pop_front();
    }
    if q.len() >= MAX_PER_HOUR {
        return false;
    }
    q.push_back(now);
    true
}

fn pc_name(ctx: &Ctx) -> String {
    ctx.config().name.filter(|n| !n.trim().is_empty()).unwrap_or_else(ao_core::os::hostname)
}

// ------------------------------------------------------------------ sending

enum Outcome {
    Ok,
    Gone,
    Failed(String),
}

async fn send_one(ctx: &Ctx, sub: &Sub, m: &Message, urgency: &str) -> Outcome {
    if sub.device.starts_with("grant-") && !crate::tokens::push_allowed(ctx, &sub.device) {
        return Outcome::Gone;
    }
    let res: ApiResult<Outcome> = async {
        let (kp, public) = vapid(ctx)?;
        let ua_pub = B64.decode(sub.p256dh.trim_end_matches('=')).map_err(|_| ApiError::bad("bad p256dh"))?;
        let auth = B64.decode(sub.auth.trim_end_matches('=')).map_err(|_| ApiError::bad("bad auth"))?;
        let body = encrypt(&ua_pub, &auth, &payload(m)).map_err(|_| ApiError::bad("encryption failed (bad subscription keys?)"))?;
        let aud = origin(&sub.endpoint).ok_or_else(|| ApiError::bad("bad endpoint"))?;
        let cfg: PushConfig = ctx.module_config("push");
        let jwt = vapid_jwt(kp, &aud, &cfg.subject, now_ms() / 1000 + 12 * 3600).map_err(|_| ApiError::internal("VAPID signing failed"))?;
        // RFC 8030 Topic (collapses a pending older push with the same tag): ≤32 url-safe chars.
        let topic: String = m.tag.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(32).collect();
        let mut req = ctx
            .http()
            .post(&sub.endpoint)
            .header("TTL", cfg.ttl_s.to_string())
            .header("Urgency", urgency)
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("Authorization", format!("vapid t={jwt}, k={public}"))
            .timeout(Duration::from_secs(15))
            .body(body);
        if !topic.is_empty() {
            req = req.header("Topic", topic);
        }
        let resp = req.send().await.map_err(|e| ApiError::internal(e.to_string()))?;
        let status = resp.status().as_u16();
        Ok(match status {
            200..=299 => Outcome::Ok,
            404 | 410 => Outcome::Gone,
            _ => {
                let text = resp.text().await.unwrap_or_default();
                Outcome::Failed(format!("HTTP {status}: {}", cut(text.trim(), 200)))
            }
        })
    }
    .await;
    res.unwrap_or_else(|e| Outcome::Failed(e.to_string()))
}

/// Sends `m` to `targets`; prunes expired subscriptions. Returns how many succeeded.
async fn deliver(ctx: &Ctx, targets: Vec<Sub>, m: &Message, urgency: &str) -> usize {
    let results = futures::future::join_all(targets.iter().map(|s| async move { (s.id.clone(), send_one(ctx, s, m, urgency).await) })).await;
    let now = now_ms();
    let mut ok = 0;
    let mut gone: Vec<String> = Vec::new();
    with_store(ctx, |st| {
        for (id, r) in &results {
            let Some(s) = st.subs.iter_mut().find(|s| &s.id == id) else { continue };
            match r {
                Outcome::Ok => {
                    ok += 1;
                    s.last_ok_ms = Some(now);
                    s.failures = 0;
                }
                Outcome::Gone => gone.push(id.clone()),
                Outcome::Failed(e) => {
                    s.failures += 1;
                    tracing::warn!("web push to {} failed: {e}", origin(&s.endpoint).unwrap_or_default());
                    // Persistently broken (keys rotated without a 410, …).
                    if s.failures >= 50 {
                        gone.push(id.clone());
                    }
                }
            }
        }
        st.subs.retain(|s| !gone.contains(&s.id));
        ((), true)
    });
    if !gone.is_empty() {
        tracing::info!("dropped {} expired push subscription(s)", gone.len());
        ctx.set_cap("push_subscribed", !subs_empty(ctx));
    }
    ok
}

fn quiet_now(sub: &Sub, now: DateTime<Utc>) -> bool {
    sub.quiet.as_ref().is_some_and(|q| {
        let l = local_now(q.tz.as_deref(), now);
        in_quiet(q, l.hour() * 60 + l.minute())
    })
}

/// Forward one alert to every subscription that wants it.
async fn forward(ctx: &Ctx, level: &str, title: &str, body: &str, source: &str) {
    if title.trim().is_empty() || timeline_ext::is_muted(&timeline_ext::mutes(ctx), source, title) {
        return;
    }
    let category = category_for(source, title);
    let now = Utc::now();
    let ms = now.timestamp_millis();
    let targets: Vec<Sub> = subs(ctx).into_iter().filter(|s| wants(s, category) && !quiet_now(s, now) && rate_ok(&s.id, ms)).collect();
    if targets.is_empty() {
        return;
    }
    let m = Message {
        title: title.to_string(),
        body: body.to_string(),
        tag: format!("ao-{source}"),
        url: "/#/timeline".into(),
        level: level.to_string(),
        source: source.to_string(),
        category: category.to_string(),
        ts: ms,
    };
    let urgency = if level == "error" || level == "warning" { "high" } else { "normal" };
    deliver(ctx, targets, &m, urgency).await;
}

async fn forward_loop(ctx: Ctx) {
    let mut rx = ctx.hub().subscribe();
    let mut seen: VecDeque<(i64, u64)> = VecDeque::new();
    loop {
        let ev = match rx.recv().await {
            Ok(ev) => ev,
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
            Err(_) => return,
        };
        let d = &*ev.data;
        let s = |k: &str| d.get(k).and_then(|v| v.as_str()).unwrap_or_default().to_string();
        let (level, title, body, source) = match ev.topic.as_str() {
            "alert" => (s("level"), s("title"), s("body"), s("source")),
            // Timeline warnings/errors only for the categories the PWA offers (anything else a
            // module wants pushed arrives as an explicit `alert`).
            "timeline" => {
                let lv = s("level");
                let (src, title) = (s("source"), s("title"));
                if (lv != "warning" && lv != "error") || !KNOWN_CATEGORIES.contains(&category_for(&src, &title)) {
                    continue;
                }
                (lv, title, s("detail"), src)
            }
            _ => continue,
        };
        if subs_empty(&ctx) || !first_time(&mut seen, &title, ev.ts) {
            continue;
        }
        let c = ctx.clone();
        tokio::spawn(async move { forward(&c, &level, &title, &body, &source).await });
    }
}

/// `hours` overrides the window (default: 11 h for the morning recap, 13 h for the evening one).
fn recap_for(ctx: &Ctx, sub: &Sub, period: &str, hours: Option<i64>) -> Message {
    let now = now_ms();
    let since = now - hours.unwrap_or(if period == "morning" { 11 } else { 13 }) * 3_600_000;
    let mutes = timeline_ext::mutes(ctx);
    let visible: Vec<TimelineEntry> = ctx.timeline().recent(100_000).into_iter().filter(|e| !timeline_ext::is_muted(&mutes, &e.source, &e.title)).collect();
    let unread = timeline_ext::unread(&visible, &timeline_ext::ack_state(ctx, &sub.device), &mutes);
    recap_message(period, &pc_name(ctx), &visible, since, unread, now)
}

async fn recap_loop(ctx: Ctx) {
    loop {
        tokio::time::sleep(Duration::from_secs(60)).await;
        let now = Utc::now();
        for sub in subs(&ctx) {
            let Some((key, period)) = recap_due(&sub, now) else { continue };
            // Mark first so a slow / failing push service can't cause repeats.
            with_store(&ctx, |st| {
                if let Some(s) = st.subs.iter_mut().find(|s| s.id == sub.id) {
                    s.recaps_sent.push(key.clone());
                    let n = s.recaps_sent.len();
                    if n > 6 {
                        s.recaps_sent.drain(..n - 6);
                    }
                }
                ((), true)
            });
            let m = recap_for(&ctx, &sub, period, None);
            deliver(&ctx, vec![sub], &m, "normal").await;
        }
    }
}

// ------------------------------------------------------------------ routes

async fn get_vapid(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let (_, public) = vapid(&ctx)?;
    Ok(Json(json!({ "public_key": public })))
}

#[derive(Deserialize)]
struct SubKeys {
    p256dh: String,
    auth: String,
}

#[derive(Deserialize)]
struct SubJson {
    endpoint: String,
    keys: SubKeys,
}

#[derive(Deserialize)]
struct SubscribeBody {
    subscription: SubJson,
    #[serde(default)]
    categories: Option<Vec<String>>,
    #[serde(default)]
    quiet: Option<Quiet>,
    #[serde(default)]
    recap: Option<Recap>,
}

fn valid_tz(tz: &Option<String>) -> bool {
    tz.as_deref().is_none_or(|t| t.parse::<chrono_tz::Tz>().is_ok())
}

async fn post_subscribe(State(ctx): State<Ctx>, Extension(dev): Extension<AuthedDevice>, Json(b): Json<SubscribeBody>) -> ApiResult<Json<Value>> {
    let s = b.subscription;
    if !valid_endpoint(&s.endpoint) {
        return Err(ApiError::bad("subscription endpoint must be a public https URL"));
    }
    let ua = B64.decode(s.keys.p256dh.trim_end_matches('=')).map_err(|_| ApiError::bad("keys.p256dh must be base64url"))?;
    let auth = B64.decode(s.keys.auth.trim_end_matches('=')).map_err(|_| ApiError::bad("keys.auth must be base64url"))?;
    if ua.len() != 65 || ua[0] != 4 || auth.len() != 16 {
        return Err(ApiError::bad("keys must be a P-256 public key (65 bytes) and a 16-byte auth secret"));
    }
    if let Some(q) = &b.quiet {
        if hm(&q.from).is_none() || hm(&q.to).is_none() || !valid_tz(&q.tz) {
            return Err(ApiError::bad("quiet must be {from:\"HH:MM\", to:\"HH:MM\", tz}"));
        }
    }
    if b.recap.as_ref().is_some_and(|r| !valid_tz(&r.tz)) {
        return Err(ApiError::bad("unknown recap time zone"));
    }
    let categories: Vec<String> = b.categories.unwrap_or_else(|| KNOWN_CATEGORIES.iter().map(|c| c.to_string()).collect()).into_iter().filter(|c| c.len() <= 32).take(32).collect();
    let recap = b.recap.unwrap_or_default();
    let id = with_store(&ctx, |st| {
        if let Some(x) = st.subs.iter_mut().find(|x| x.endpoint == s.endpoint) {
            x.device = dev.id.clone();
            x.p256dh = s.keys.p256dh.clone();
            x.auth = s.keys.auth.clone();
            x.categories = categories;
            x.quiet = b.quiet;
            x.recap = recap;
            x.failures = 0;
            return (Ok(x.id.clone()), true);
        }
        if st.subs.len() >= MAX_SUBS {
            return (Err(ApiError::bad(format!("at most {MAX_SUBS} push subscriptions"))), false);
        }
        let id = format!("ps_{}", &uuid::Uuid::new_v4().simple().to_string()[..12]);
        st.subs.push(Sub {
            id: id.clone(),
            device: dev.id.clone(),
            endpoint: s.endpoint.clone(),
            p256dh: s.keys.p256dh.clone(),
            auth: s.keys.auth.clone(),
            categories,
            quiet: b.quiet,
            recap,
            created_ms: now_ms(),
            last_ok_ms: None,
            failures: 0,
            recaps_sent: Vec::new(),
        });
        (Ok(id), true)
    })?;
    ctx.set_cap("push_subscribed", true);
    Ok(Json(json!({ "ok": true, "id": id })))
}

#[derive(Deserialize, Default)]
struct UnsubQuery {
    endpoint: Option<String>,
}

async fn delete_subscribe(State(ctx): State<Ctx>, Extension(dev): Extension<AuthedDevice>, Query(q): Query<UnsubQuery>) -> Json<Value> {
    let endpoint = q.endpoint.filter(|e| !e.is_empty());
    let removed = with_store(&ctx, |st| {
        let n = st.subs.len();
        // Only the caller's own subscriptions.
        st.subs.retain(|s| s.device != dev.id || endpoint.as_ref().is_some_and(|e| &s.endpoint != e));
        (n - st.subs.len(), n != st.subs.len())
    });
    ctx.set_cap("push_subscribed", !subs_empty(&ctx));
    Json(json!({ "ok": true, "removed": removed }))
}

/// Send the review prompt only to the paired client that prepared this cart.
pub(crate) async fn salt_straw_ready(ctx: Ctx, device: String) {
    let targets: Vec<_> = subs(&ctx).into_iter().filter(|s| s.device == device).collect();
    if targets.is_empty() {
        return;
    }
    let message = Message {
        title: "Salt & Straw · Review cart".into(),
        body: "Your pickup cart is ready to review. Confirm payment in the app.".into(),
        tag: "ao-saltstraw-order".into(),
        url: "/#/saltstraw".into(),
        level: "info".into(),
        source: "saltstraw".into(),
        category: "order".into(),
        ts: now_ms(),
    };
    deliver(&ctx, targets, &message, "high").await;
}

async fn test_push(ctx: &Ctx, device: Option<&str>) -> ApiResult<Value> {
    let targets: Vec<Sub> = subs(ctx).into_iter().filter(|s| device.is_none_or(|d| s.device == d)).collect();
    if targets.is_empty() {
        return Err(ApiError::bad("no push subscription for this device — turn notifications on first"));
    }
    let m = Message {
        title: "Test notification".into(),
        body: format!("Notifications from {} are working.", pc_name(ctx)),
        tag: "ao-test".into(),
        url: "/#/settings".into(),
        level: "info".into(),
        source: "push".into(),
        category: "test".into(),
        ts: now_ms(),
    };
    let n = targets.len();
    let sent = deliver(ctx, targets, &m, "high").await;
    if sent == 0 {
        return Err(ApiError::internal(format!("the push service rejected {n} subscription(s) — see the agent log")));
    }
    Ok(json!({ "ok": true, "sent": sent }))
}

async fn post_test(State(ctx): State<Ctx>, Extension(dev): Extension<AuthedDevice>) -> ApiResult<Json<Value>> {
    Ok(Json(test_push(&ctx, Some(&dev.id)).await?))
}

async fn get_subs(State(ctx): State<Ctx>, Extension(dev): Extension<AuthedDevice>) -> Json<Value> {
    let list: Vec<Value> = subs(&ctx)
        .iter()
        .map(|s| {
            json!({
                "id": s.id, "device": s.device, "mine": s.device == dev.id, "service": origin(&s.endpoint),
                "categories": s.categories, "quiet": s.quiet, "recap": s.recap,
                "created_ms": s.created_ms, "last_ok_ms": s.last_ok_ms, "failures": s.failures,
            })
        })
        .collect();
    Json(json!({ "subscriptions": list }))
}

/// Drop a device's push subscriptions (on unpair).
pub fn forget_device(ctx: &Ctx, device: &str) {
    with_store(ctx, |st| {
        let n = st.subs.len();
        st.subs.retain(|s| s.device != device);
        ((), n != st.subs.len())
    });
}

pub fn start(ctx: &Ctx) {
    ctx.set_cap("push", true);
    ctx.set_cap("push_recap", true);
    ctx.set_cap("push_subscribed", !subs_empty(ctx));
    tokio::spawn(forward_loop(ctx.clone()));
    tokio::spawn(recap_loop(ctx.clone()));
    let a = ctx.actions();
    a.register(spec("push.test", "Send a test push notification to every subscribed phone"), |c, _a| async move { test_push(&c, None).await });
    a.register(
        spec("push.recap", "Send the daily recap push now").args(json!({ "period": "morning | evening (default: by time of day)" })),
        |c, a: Value| async move {
            let period = match a.get("period").and_then(|p| p.as_str()) {
                Some("morning") => "morning",
                Some("evening") => "evening",
                Some(_) => return Err(ApiError::bad("period must be morning or evening")),
                None if chrono::Local::now().hour() < 15 => "morning",
                None => "evening",
            };
            let sent = recap_all(&c, period, None).await?;
            Ok(json!({ "ok": true, "sent": sent }))
        },
    );
    a.register(
        spec("timeline.digest.send", "Send the daily digest to your devices").args(json!({ "hours": "number? (1-168, default 24)" })),
        |c, a: Value| async move {
            let hours = match a.get("hours") {
                None | Some(Value::Null) => 24,
                Some(h) => h.as_f64().filter(|h| (1.0..=168.0).contains(h)).ok_or_else(|| ApiError::bad("hours must be 1-168"))?.round() as i64,
            };
            let sent = recap_all(&c, "digest", Some(hours)).await?;
            Ok(json!({ "ok": true, "sent": sent, "hours": hours }))
        },
    );
}

/// Push a recap / digest (personalised unread count) to every subscription. Explicit sends ignore
/// the per-subscription recap toggles and quiet hours.
async fn recap_all(ctx: &Ctx, period: &str, hours: Option<i64>) -> ApiResult<usize> {
    let targets = subs(ctx);
    if targets.is_empty() {
        return Err(ApiError::bad("no push subscriptions — turn notifications on in the app first"));
    }
    let n = targets.len();
    let mut sent = 0;
    for s in targets {
        let m = recap_for(ctx, &s, period, hours);
        sent += deliver(ctx, vec![s], &m, "normal").await;
    }
    if sent == 0 {
        return Err(ApiError::internal(format!("the push service rejected {n} subscription(s) — see the agent log")));
    }
    Ok(sent)
}

pub fn routes() -> Router<Ctx> {
    Router::new()
        .route("/push/vapid", get(get_vapid))
        .route("/push/subscribe", post(post_subscribe).delete(delete_subscribe))
        .route("/push/subscriptions", get(get_subs))
        .route("/push/test", post(post_test))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn d(s: &str) -> Vec<u8> {
        B64.decode(s).unwrap()
    }

    /// RFC 8291 Appendix A (key derivation + record layout + ciphertext).
    #[test]
    fn rfc8291_vector() {
        let as_pub = d("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        let ua_pub = d("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        let auth = d("BTBZMqHH6r4Tts7J_aSIgg");
        let salt: [u8; 16] = d("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let ecdh = d("kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs");
        let (cek, nonce) = derive(&ecdh, &auth, &ua_pub, &as_pub, &salt).unwrap();
        assert_eq!(B64.encode(cek), "oIhVW04MRdy2XN9CiKLxTg");
        assert_eq!(B64.encode(nonce), "4h_95klXJ5E_qnoN");
        let body = seal(cek, nonce, &salt, &as_pub, b"When I grow up, I want to be a watermelon").unwrap();
        let header = d("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8");
        assert_eq!(&body[..header.len()], &header[..]);
        assert_eq!(B64.encode(&body[header.len()..]), "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ");
    }

    /// Encrypt with a fresh ephemeral key, decrypt as the browser would.
    #[test]
    fn encrypt_roundtrip() {
        let rng = SystemRandom::new();
        let ua_priv = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &rng).unwrap();
        let ua_pub = ua_priv.compute_public_key().unwrap().as_ref().to_vec();
        let auth = [7u8; 16];
        let msg = br#"{"title":"Hello"}"#;
        let body = encrypt(&ua_pub, &auth, msg).unwrap();
        let salt = &body[..16];
        assert_eq!(u32::from_be_bytes(body[16..20].try_into().unwrap()), 4096);
        let idlen = body[20] as usize;
        assert_eq!(idlen, 65);
        let as_pub = &body[21..21 + idlen];
        let peer = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, as_pub);
        let (cek, nonce) = agreement::agree_ephemeral(ua_priv, &peer, |ecdh| derive(ecdh, &auth, &ua_pub, as_pub, salt)).unwrap().unwrap();
        let key = aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &cek).unwrap());
        let mut ct = body[21 + idlen..].to_vec();
        let pt = key.open_in_place(aead::Nonce::assume_unique_for_key(nonce), aead::Aad::empty(), &mut ct).unwrap();
        assert_eq!(pt.last(), Some(&0x02));
        assert_eq!(&pt[..pt.len() - 1], msg);
    }

    #[test]
    fn vapid_jwt_verifies() {
        let rng = SystemRandom::new();
        let alg = &signature::ECDSA_P256_SHA256_FIXED_SIGNING;
        let der = signature::EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        let kp = signature::EcdsaKeyPair::from_pkcs8(alg, der.as_ref(), &rng).unwrap();
        let jwt = vapid_jwt(&kp, "https://web.push.apple.com", "mailto:a@b.c", 1_900_000_000).unwrap();
        let parts: Vec<&str> = jwt.split('.').collect();
        assert_eq!(parts.len(), 3);
        let claims: Value = serde_json::from_slice(&d(parts[1])).unwrap();
        assert_eq!(claims["aud"], "https://web.push.apple.com");
        assert_eq!(claims["exp"], 1_900_000_000);
        use signature::KeyPair;
        let pk = signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, kp.public_key().as_ref());
        pk.verify(format!("{}.{}", parts[0], parts[1]).as_bytes(), &d(parts[2])).unwrap();
    }

    #[test]
    fn endpoints() {
        assert_eq!(origin("https://fcm.googleapis.com/fcm/send/abc").as_deref(), Some("https://fcm.googleapis.com"));
        assert_eq!(origin("https://push.example.org:8443/x?y").as_deref(), Some("https://push.example.org:8443"));
        assert_eq!(origin("http://fcm.googleapis.com/x"), None);
        assert!(valid_endpoint("https://web.push.apple.com/QGx1"));
        assert!(valid_endpoint("https://updates.push.services.mozilla.com:443/wpush/v2/gAAA"));
        for bad in ["https://127.0.0.1/x", "https://localhost/x", "https://[::1]/x", "https://router/x", "https://nas.local/x", "https://u@evil.com/x", "https://a.com/x y", "ftp://a.com"] {
            assert!(!valid_endpoint(bad), "{bad}");
        }
    }

    #[test]
    fn quiet_hours() {
        let q = |f: &str, t: &str| Quiet { from: f.into(), to: t.into(), tz: None };
        let night = q("22:00", "07:00");
        assert!(in_quiet(&night, 23 * 60));
        assert!(in_quiet(&night, 3 * 60));
        assert!(!in_quiet(&night, 7 * 60));
        assert!(!in_quiet(&night, 12 * 60));
        let day = q("09:30", "17:00");
        assert!(in_quiet(&day, 10 * 60));
        assert!(!in_quiet(&day, 9 * 60));
        assert!(!in_quiet(&q("08:00", "08:00"), 8 * 60));
        assert!(!in_quiet(&q("bad", "07:00"), 3 * 60));
    }

    fn sub(cats: &[&str], recap: Recap) -> Sub {
        Sub {
            id: "ps_1".into(),
            device: "d".into(),
            endpoint: String::new(),
            p256dh: String::new(),
            auth: String::new(),
            categories: cats.iter().map(|c| c.to_string()).collect(),
            quiet: None,
            recap,
            created_ms: 0,
            last_ok_ms: None,
            failures: 0,
            recaps_sent: vec![],
        }
    }

    #[test]
    fn categories() {
        assert_eq!(category_for("miner", "Miner stopped"), "miner");
        assert_eq!(category_for("packages", "3 updates available"), "updates");
        assert_eq!(category_for("camera", "Camera turned on"), "camera");
        assert_eq!(category_for("ai", "GPU temperature unusually high"), "temps");
        assert_eq!(category_for("power", "Going to sleep"), "offline");
        assert_eq!(category_for("automations", "Backup done"), "other");
        let s = sub(&["miner"], Recap::default());
        assert!(wants(&s, "miner"));
        assert!(!wants(&s, "temps"));
        assert!(wants(&s, "other"));
    }

    #[test]
    fn recap_schedule() {
        let r = Recap { morning: true, evening: false, tz: Some("America/Los_Angeles".into()) };
        let mut s = sub(&[], r);
        // 16:10 UTC = 08:10 PST
        let t = Utc.with_ymd_and_hms(2026, 12, 10, 16, 10, 0).unwrap();
        assert_eq!(recap_due(&s, t), Some(("2026-12-10/morning".into(), "morning")));
        s.recaps_sent.push("2026-12-10/morning".into());
        assert_eq!(recap_due(&s, t), None);
        // 15:50 UTC = 07:50 → not yet; 18:00 UTC = 10:00 → grace passed
        s.recaps_sent.clear();
        assert_eq!(recap_due(&s, Utc.with_ymd_and_hms(2026, 12, 10, 15, 50, 0).unwrap()), None);
        assert_eq!(recap_due(&s, Utc.with_ymd_and_hms(2026, 12, 10, 18, 0, 0).unwrap()), None);
        // evening off
        assert_eq!(recap_due(&s, Utc.with_ymd_and_hms(2026, 12, 11, 5, 5, 0).unwrap()), None);
        s.recap.evening = true;
        assert_eq!(recap_due(&s, Utc.with_ymd_and_hms(2026, 12, 11, 5, 5, 0).unwrap()).map(|x| x.1), Some("evening"));
    }

    fn entry(ts: i64, source: &str, level: Level, title: &str) -> TimelineEntry {
        TimelineEntry { id: ts.to_string(), ts, source: source.into(), level, title: title.into(), detail: None }
    }

    #[test]
    fn recap_text() {
        let es = vec![
            entry(10, "miner", Level::Warning, "Miner restarted"),
            entry(100, "packages", Level::Info, "Updated 3 apps"),
            entry(200, "miner", Level::Error, "Miner crashed"),
            entry(300, "network", Level::Warning, "Wi-Fi dropped"),
        ];
        let m = recap_message("morning", "Zephyrus", &es, 50, 2, 1000);
        assert_eq!(m.title, "Good morning — Zephyrus overnight");
        assert_eq!(m.body, "2 need attention (1 error): miner, network · 3 events · 2 unread. Latest: Wi-Fi dropped");
        assert_eq!(m.level, "warning");
        let quiet = recap_message("evening", "PC", &es[1..2], 0, 0, 1000);
        assert_eq!(quiet.title, "PC today");
        assert_eq!(quiet.body, "All good — 1 events, no warnings");
        assert_eq!(recap_message("evening", "PC", &[], 0, 0, 0).body, "All quiet, nothing happened");
        let d = recap_message("digest", "PC", &es, 0, 0, 1000);
        assert_eq!((d.title.as_str(), d.tag.as_str()), ("Daily digest — PC", "ao-recap-digest"));
    }

    #[test]
    fn dedupe_and_payload() {
        let mut seen = VecDeque::new();
        assert!(first_time(&mut seen, "Miner stopped", 0));
        assert!(!first_time(&mut seen, "miner stopped ", 60_000));
        assert!(first_time(&mut seen, "Miner stopped", 200_000));
        let m = Message { title: "t".repeat(500), body: "b".repeat(10_000), tag: "x".into(), url: "/".into(), level: "info".into(), source: "s".into(), category: "other".into(), ts: 0 };
        assert!(payload(&m).len() <= MAX_PAYLOAD);
    }
}
