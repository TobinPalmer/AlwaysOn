//! User-initiated Codex window starts, via CLIProxyAPI v8 on this computer.
//! The proxy's verification operation sends "ping" to exactly one credential.
//! Never read Codex auth files or forward the management response to the phone.
use ao_core::{now_ms, ApiError, ApiResult};
use axum::Json;
use futures::future::join_all;
use reqwest::{header::HeaderValue, Client, StatusCode};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    hash::{BuildHasher, RandomState},
    path::PathBuf,
    sync::LazyLock,
    time::Duration,
};
use tokio::sync::Mutex;

static RUN: Mutex<()> = Mutex::const_new(());

struct Proxy {
    client: Client,
    base: String,
    auth: HeaderValue,
}

#[derive(Deserialize)]
struct Inventory {
    files: Vec<Credential>,
}

// Deserialize only the metadata needed for selection and display.
#[derive(Default, Deserialize)]
#[serde(default)]
struct Credential {
    provider: String,
    #[serde(rename = "type")]
    kind: String,
    account_type: String,
    auth_index: String,
    name: String,
    email: String,
    id_token: Option<AccountId>,
    disabled: bool,
    status: String,
    status_code: Option<u16>,
    status_message: String,
    last_error: Option<serde_json::Value>,
    requires_sign_in: bool,
    quota_blocked: bool,
    unavailable: bool,
    quota: Option<Quota>,
}

#[derive(Deserialize)]
struct AccountId {
    chatgpt_account_id: Option<String>,
}

#[derive(Deserialize)]
struct Quota {
    signals: Option<HashMap<String, String>>,
}

#[derive(Deserialize)]
struct Verification {
    status: String,
    verified: bool,
    credential: Option<Credential>,
}

#[derive(Serialize)]
pub(super) struct Report {
    accounts: Vec<Account>,
    checked_ms: i64,
    attempted: usize,
}

#[derive(Serialize)]
struct Account {
    label: String,
    state: &'static str,
    reset_ms: Option<i64>,
    handle: Option<String>,
    #[serde(skip)]
    index: String,
    #[serde(skip)]
    name: String,
}

impl Credential {
    fn unauthorized(&self) -> bool {
        self.status_code == Some(401)
            || (self.status == "error"
                && (self
                    .last_error
                    .as_ref()
                    .and_then(|e| e["status_code"].as_u64())
                    == Some(401)
                    || ["HTTP ", "HTTP/1.1 ", "HTTP/2 "].iter().any(|prefix| {
                        self.status_message
                            .trim()
                            .strip_prefix(prefix)
                            .and_then(|s| s.split_whitespace().next())
                            .is_some_and(|s| s.trim_end_matches(':') == "401")
                    })))
    }

    fn state(&self) -> &'static str {
        if self.disabled || self.status.eq_ignore_ascii_case("disabled") {
            "disabled"
        } else if self.unauthorized() {
            "http_401"
        } else if self.requires_sign_in {
            "sign_in"
        } else if self.quota_blocked {
            "limited"
        } else if self.unavailable || self.auth_index.trim().is_empty() {
            "unavailable"
        } else {
            "ready"
        }
    }

    fn reset_ms(&self) -> Option<i64> {
        let signals = self.quota.as_ref()?.signals.as_ref()?;
        let get = |name: &str| {
            signals
                .iter()
                .find(|(k, _)| k.eq_ignore_ascii_case(name))?
                .1
                .parse::<i64>()
                .ok()
        };
        for period in ["Primary", "Secondary"] {
            if get(&format!("X-Codex-{period}-Window-Minutes")) == Some(300) {
                let timestamp = get(&format!("X-Codex-{period}-Reset-At"))?.checked_mul(1000)?;
                return (timestamp > now_ms()).then_some(timestamp);
            }
        }
        None
    }
}

fn select(inventory: Inventory) -> Vec<Account> {
    let mut seen = HashSet::new();
    let mut indices = HashSet::new();
    let mut rows = Vec::new();
    let mut files = inventory.files;
    // Prefer a usable registration if an account has multiple saved logins.
    files.sort_by_key(|f| f.state() != "ready");
    for f in files {
        let provider = if f.provider.is_empty() {
            &f.kind
        } else {
            &f.provider
        };
        if !provider.eq_ignore_ascii_case("codex") || f.account_type.eq_ignore_ascii_case("api_key")
        {
            continue;
        }
        let email = f.email.trim().to_lowercase();
        let id = f
            .id_token
            .as_ref()
            .and_then(|t| t.chatgpt_account_id.as_deref())
            .unwrap_or("");
        if !f.auth_index.is_empty() && !indices.insert(f.auth_index.clone()) {
            continue;
        }
        if (!id.is_empty() || !email.is_empty()) && !seen.insert((email.clone(), id.to_owned())) {
            continue;
        }
        let number = rows.len() + 1;
        let label = match email.split_once('@') {
            Some((local, domain)) if !local.is_empty() && !domain.contains('@') => format!(
                "{number} · {}…@{domain}",
                local
                    .chars()
                    .take(local.chars().count().saturating_sub(1).min(3))
                    .collect::<String>()
            ),
            _ => format!("Account {number}"),
        };
        // Bind the control to this registration, never a mutable list position or masked label.
        static SALT: LazyLock<RandomState> = LazyLock::new(RandomState::new);
        let handle = (!f.auth_index.is_empty() && f.state() != "disabled")
            .then(|| format!("{:016x}", SALT.hash_one((&f.auth_index, &email, id))));
        rows.push(Account {
            handle,
            label,
            state: f.state(),
            reset_ms: f.reset_ms(),
            index: f.auth_index,
            name: f.name,
        });
    }
    rows
}

impl Proxy {
    fn new(port: u16, key: &str) -> ApiResult<Self> {
        if key.trim().is_empty() {
            return Err(ApiError::bad("Missing CLIProxyAPI management key."));
        }
        let mut auth = HeaderValue::from_str(&format!("Bearer {}", key.trim()))
            .map_err(|_| ApiError::bad("Invalid CLIProxyAPI management key."))?;
        auth.set_sensitive(true);
        let client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(3))
            .timeout(Duration::from_secs(45))
            .build()
            .map_err(|_| ApiError::internal("Could not configure the local proxy client."))?;
        Ok(Self {
            client,
            auth,
            base: format!("http://127.0.0.1:{port}/v8/management/credentials"),
        })
    }

    async fn local() -> ApiResult<Self> {
        let path = std::env::var_os("ALWAYSON_CLIPROXY_KEY_FILE")
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|home| home.join("cliproxyapi/.management-key")))
            .ok_or_else(|| ApiError::unsupported("CLIProxyAPI is not configured"))?;
        let key = tokio::fs::read_to_string(path)
            .await
            .map_err(|_| ApiError::unsupported("CLIProxyAPI is not configured"))?;
        let port = std::env::var("ALWAYSON_CLIPROXY_PORT")
            .unwrap_or_else(|_| "8317".into())
            .parse()
            .map_err(|_| ApiError::bad("Invalid CLIProxyAPI port."))?;
        Self::new(port, &key)
    }

    async fn list(&self) -> ApiResult<Vec<Account>> {
        let res = self
            .client
            .get(&self.base)
            .header(reqwest::header::AUTHORIZATION, self.auth.clone())
            .timeout(Duration::from_secs(7))
            .send()
            .await
            .map_err(|_| ApiError::bad("CLIProxyAPI is offline on this computer."))?;
        match res.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err(ApiError::bad("Check the local CLIProxyAPI management key."))
            }
            StatusCode::OK => {}
            _ => return Err(ApiError::bad("CLIProxyAPI v8 could not list accounts.")),
        }
        let inventory = res
            .json::<Inventory>()
            .await
            .map_err(|_| ApiError::bad("Unexpected CLIProxyAPI account list."))?;
        Ok(select(inventory))
    }

    async fn reconnect(&self, handle: &str) -> ApiResult<()> {
        let _guard = RUN
            .try_lock()
            .map_err(|_| ApiError::Conflict("Another Codex request is in progress.".into()))?;
        let row = self
            .list()
            .await?
            .into_iter()
            .find(|a| a.handle.as_deref() == Some(handle))
            .ok_or_else(|| {
                ApiError::Conflict("Account changed. Refresh the account list.".into())
            })?;
        let mut payload = serde_json::json!({"auth_index":row.index});
        if !row.name.is_empty() {
            payload["name"] = row.name.into();
        }
        let res = self
            .client
            .post(format!("{}/refresh", self.base))
            .header(reqwest::header::AUTHORIZATION, self.auth.clone())
            .json(&payload)
            .send()
            .await
            .map_err(|_| {
                ApiError::bad("Couldn’t confirm the refresh. Check the account before retrying.")
            })?;
        if !res.status().is_success() {
            return Err(ApiError::bad(
                "Session refresh failed. Sign in again with CPX.",
            ));
        }
        Ok(())
    }

    async fn verify(&self, mut a: Account) -> Account {
        if a.state != "ready" {
            return a;
        }
        let response = self
            .client
            .post(format!("{}/verify", self.base))
            .header(reqwest::header::AUTHORIZATION, self.auth.clone())
            .json(&serde_json::json!({"auth_index":a.index}))
            .send()
            .await;
        a.state = match response {
            Err(_) => "unknown",
            Ok(res) if res.status() == StatusCode::UNAUTHORIZED => "http_401",
            Ok(res) if res.status() == StatusCode::TOO_MANY_REQUESTS => "limited",
            Ok(res) if res.status().is_success() => match res.json::<Verification>().await {
                Ok(v) if v.status == "ok" && v.verified => match v.credential {
                    Some(credential) if credential.auth_index == a.index => {
                        a.reset_ms = credential.reset_ms().or(a.reset_ms);
                        "sent"
                    }
                    _ => "unknown",
                },
                _ => "unknown",
            },
            Ok(_) => "failed",
        };
        a
    }

    async fn run(&self) -> ApiResult<Report> {
        let _guard = RUN
            .try_lock()
            .map_err(|_| ApiError::Conflict("Codex pings are already running.".into()))?;
        let rows = self.list().await?;
        let attempted = rows.iter().filter(|a| a.state == "ready").count();
        let accounts = join_all(rows.into_iter().map(|row| self.verify(row))).await;
        Ok(Report {
            attempted,
            accounts,
            checked_ms: now_ms(),
        })
    }
}

#[derive(Deserialize)]
pub(super) struct ReconnectRequest {
    handle: String,
}

pub(super) async fn reconnect(Json(request): Json<ReconnectRequest>) -> ApiResult<StatusCode> {
    let proxy = Proxy::local().await?;
    tokio::spawn(async move { proxy.reconnect(&request.handle).await })
        .await
        .map_err(|_| ApiError::internal("Session refresh interrupted."))??;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn resolve_cpx_account(handle: &str) -> Option<String> {
    Proxy::local()
        .await
        .ok()?
        .list()
        .await
        .ok()?
        .into_iter()
        .find(|row| row.handle.as_deref() == Some(handle))
        .map(|row| row.name)
}

pub(super) async fn accounts() -> ApiResult<Json<Report>> {
    let accounts = Proxy::local().await?.list().await?;
    Ok(Json(Report {
        attempted: 0,
        accounts,
        checked_ms: now_ms(),
    }))
}

#[derive(Deserialize)]
pub(super) struct PingRequest {
    confirm: bool,
}

pub(super) async fn ping(Json(request): Json<PingRequest>) -> ApiResult<Json<Report>> {
    if !request.confirm {
        return Err(ApiError::bad("Confirm the Codex ping first."));
    }
    // Keep the lock until all replies arrive, even if the PWA disconnects.
    let proxy = Proxy::local().await?;
    tokio::spawn(async move { proxy.run().await })
        .await
        .map_err(|_| ApiError::internal("Codex ping was interrupted."))?
        .map(Json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        http::HeaderMap,
        routing::{get, post},
        Router,
    };
    use serde_json::{json, Value};
    use std::sync::Arc;
    use tokio::sync::Barrier;

    #[test]
    fn only_distinct_codex_accounts_are_eligible() {
        let data = json!({"files":[
            {"provider":"codex","auth_index":"old","email":"demo@example.test","disabled":true},
            {"provider":"codex","auth_index":"current","email":"demo@example.test"},
            {"provider":"codex","auth_index":"current"},
            {"provider":"claude","auth_index":"different"},
            {"type":"codex","auth_index":"disabled","disabled":true,"email":"ab@example.test"},
            {"provider":"codex","auth_index":"blocked","quota_blocked":true},
            {"provider":"codex","auth_index":"login","requires_sign_in":true},
            {"provider":"codex","auth_index":"offline","unavailable":true},
            {"provider":"codex","account_type":"api_key","auth_index":"other"},
            {"provider":"codex"}
        ]});
        let rows = select(serde_json::from_value(data).unwrap());
        assert_eq!(rows[0].index, "current");
        assert_eq!(
            rows.iter().map(|a| a.state).collect::<Vec<_>>(),
            vec![
                "ready",
                "disabled",
                "limited",
                "sign_in",
                "unavailable",
                "unavailable"
            ]
        );
        let json = serde_json::to_string(&rows).unwrap();
        assert!(!json.contains("demo@") && !json.contains("current") && !json.contains("ab…"));
    }

    #[test]
    fn identifies_401_without_forwarding_private_details() {
        let rows = select(serde_json::from_value(json!({"files":[
            {"provider":"codex","auth_index":"private1","status_code":401},
            {"provider":"codex","auth_index":"private2","status":"error","status_message":"HTTP/2 401: private"},
            {"provider":"codex","auth_index":"private3","status":"error","last_error":{"status_code":401}},
            {"provider":"codex","auth_index":"private4","status_code":401,"disabled":true}
        ]})).unwrap());
        assert!(rows[..3]
            .iter()
            .all(|a| a.state == "http_401" && a.handle.is_some()));
        assert_eq!(rows[3].state, "disabled");
        assert!(rows[3].handle.is_none());
        assert!(!serde_json::to_string(&rows).unwrap().contains("private"));
    }

    #[tokio::test]
    async fn requires_confirmation() {
        assert!(ping(Json(PingRequest { confirm: false })).await.is_err());
        assert!(serde_json::from_value::<PingRequest>(json!({})).is_err());
    }

    #[tokio::test]
    async fn rate_limits_and_unmatched_responses_are_not_successes() {
        let router = Router::new().route(
            "/v8/management/credentials/verify",
            post(|Json(input): Json<Value>| async move {
                if input["auth_index"] == "busy" {
                    (StatusCode::TOO_MANY_REQUESTS, Json(json!({})))
                } else {
                    (
                        StatusCode::OK,
                        Json(json!({"status":"ok","verified":true,
                        "credential":{"auth_index":"other"}})),
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = Proxy::new(listener.local_addr().unwrap().port(), "fixture").unwrap();
        let service = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        for (index, expected) in [("busy", "limited"), ("unmatched", "unknown")] {
            let account = Account {
                label: "Example".into(),
                handle: None,
                index: index.into(),
                name: String::new(),
                state: "ready",
                reset_ms: None,
            };
            assert_eq!(proxy.verify(account).await.state, expected);
        }
        service.abort();
    }

    #[tokio::test]
    async fn pinned_checks_start_together_and_return_individual_results() {
        let arrived = Arc::new(Barrier::new(3));
        let release = Arc::new(Barrier::new(3));
        let hits = Arc::new(Mutex::new(Vec::new()));
        let (a, b, h) = (arrived.clone(), release.clone(), hits.clone());
        let router = Router::new()
            .route("/v8/management/credentials", get(|| async { Json(json!({"files":[
                {"provider":"codex","auth_index":"first"},
                {"provider":"codex","auth_index":"second","name":"second.json"},
                {"provider":"codex","auth_index":"third","quota_blocked":true}
            ]})) }))
            .route("/v8/management/credentials/refresh", post(|Json(body):Json<Value>| async move {
                assert_eq!(body,json!({"auth_index":"second","name":"second.json"}));
                StatusCode::NO_CONTENT
            }))
            .route("/v8/management/credentials/verify",post(move |headers: HeaderMap, Json(input): Json<Value>| {
                let (a,b,h) = (a.clone(),b.clone(),h.clone());
                async move {
                    assert_eq!(headers["authorization"],"Bearer fixture");
                    let id = input["auth_index"].as_str().unwrap().to_owned();
                    assert_eq!(input, json!({"auth_index":id}));
                    h.lock().await.push(id.clone());
                    a.wait().await;
                    b.wait().await;
                    if id == "first" {
                        (StatusCode::OK, Json(json!({"status":"ok","verified":true,
                            "credential":{"auth_index":id,"quota":{"signals":{"X-Codex-Primary-Window-Minutes":"300","X-Codex-Primary-Reset-At":"4102444800"}}}})))
                    } else {
                        (StatusCode::BAD_GATEWAY, Json(json!({"error":"private upstream body"})))
                    }
                }
            }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let proxy = Arc::new(Proxy::new(listener.local_addr().unwrap().port(), "fixture").unwrap());
        let service = tokio::spawn(async move {
            axum::serve(listener, router).await.unwrap();
        });
        let rows = proxy.list().await.unwrap();
        assert_eq!(rows.len(), 3);
        assert!(proxy.reconnect("second").await.is_err());
        proxy
            .reconnect(rows[1].handle.as_deref().unwrap())
            .await
            .unwrap();
        assert!(hits.lock().await.is_empty());
        let running = proxy.clone();
        let task = tokio::spawn(async move { running.run().await.unwrap() });
        tokio::time::timeout(Duration::from_secs(5), arrived.wait())
            .await
            .unwrap();
        assert!(matches!(proxy.run().await, Err(ApiError::Conflict(_))));
        release.wait().await;
        let report = task.await.unwrap();
        let mut sent = hits.lock().await.clone();
        sent.sort();
        assert_eq!(sent, vec!["first", "second"]);
        assert_eq!(report.attempted, 2);
        assert_eq!(report.accounts[0].state, "sent");
        assert_eq!(report.accounts[0].reset_ms, Some(4102444800000));
        assert_eq!(report.accounts[1].state, "failed");
        assert_eq!(report.accounts[2].state, "limited");
        assert!(!serde_json::to_string(&report).unwrap().contains("private"));
        service.abort();
    }

    #[tokio::test]
    #[ignore = "requires a local CLIProxyAPI v8 instance, reads metadata only"]
    async fn local_inventory() {
        let Json(report) = accounts().await.unwrap();
        eprintln!(
            "Codex accounts: {}, ready: {}, with 5-hour reset data: {}",
            report.accounts.len(),
            report
                .accounts
                .iter()
                .filter(|row| row.state == "ready")
                .count(),
            report
                .accounts
                .iter()
                .filter(|row| row.reset_ms.is_some())
                .count()
        );
    }
}
