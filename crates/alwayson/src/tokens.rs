//! Machine-local grants. The cleartext secret exists only in the creation response.
use crate::auth::{self, AuthedDevice};
use ao_core::{now_ms, ApiError, ApiResult, Ctx};
use axum::{
    extract::{MatchedPath, Path, Request, State},
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{delete, get},
    Extension, Json, Router,
};
use parking_lot::Mutex;
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    sync::{Arc, LazyLock},
};
use uuid::Uuid;

static LOCK: Mutex<()> = Mutex::new(());
#[derive(Deserialize)]
struct Policy {
    scopes: BTreeMap<String, String>,
    operations: BTreeMap<String, String>,
}
static POLICY: LazyLock<Policy> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../web/api-policy.json"))
        .expect("checked-in API policy")
});

#[derive(Serialize, Deserialize, Clone)]
struct Grant {
    id: String,
    name: String,
    issuer: String,
    created: i64,
    expires: i64,
    scopes: Vec<String>,
}
#[derive(Serialize, Deserialize)]
struct Record {
    hash: String,
    grant: Grant,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    name: String,
    duration_seconds: i64,
    scopes: Vec<String>,
}

fn read(ctx: &Ctx) -> ApiResult<Vec<Record>> {
    match fs::read(ctx.paths().data.join("api-tokens.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(ApiError::internal),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.into()),
    }
}
fn save(ctx: &Ctx, rows: &[Record]) -> ApiResult<()> {
    let path = ctx.paths().data.join("api-tokens.json");
    let tmp = path.with_extension(Uuid::new_v4().to_string());
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
    let mut file = opts.open(&tmp)?;
    file.write_all(&serde_json::to_vec(rows)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(tmp, path)?;
    Ok(())
}
fn digest(token: &str) -> String {
    hex::encode(Sha256::digest(token.as_bytes()))
}
fn lookup(ctx: &Ctx, hash: &str) -> ApiResult<Grant> {
    let grant = read(ctx)?
        .into_iter()
        .find(|r| r.hash == hash && r.grant.expires > now_ms())
        .ok_or(ApiError::Unauthorized)?
        .grant;
    if !auth::can_issue(ctx, &grant.issuer) {
        return Err(ApiError::Unauthorized);
    }
    Ok(grant)
}
pub fn push_allowed(ctx: &Ctx, id: &str) -> bool {
    read(ctx).is_ok_and(|rows| {
        rows.into_iter().any(|r| {
            r.grant.id == id
                && r.grant.expires > now_ms()
                && r.grant.scopes.iter().any(|s| s == "notifications")
                && auth::can_issue(ctx, &r.grant.issuer)
        })
    })
}

fn denied(scope: &str) -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({"code":"forbidden","error":"Insufficient permissions","required":scope})),
    )
        .into_response()
}

#[derive(Clone)]
pub struct TokenScopes(pub Vec<String>);

pub async fn authorize(ctx: Ctx, mut req: Request, next: Next, token: &str) -> ApiResult<Response> {
    if req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .map(str::trim)
        != Some(token)
    {
        return Err(ApiError::Unauthorized);
    }
    let hash = digest(token);
    let grant = lookup(&ctx, &hash)?;
    // Authorize the exact Axum route pattern, never an untrusted URL prefix.
    let path = req
        .extensions()
        .get::<MatchedPath>()
        .and_then(|m| m.as_str().strip_prefix("/api/v1"))
        .ok_or(ApiError::Unauthorized)?;
    let method = if req.method() == "HEAD" {
        "GET"
    } else {
        req.method().as_str()
    };
    let operation = format!("{method} {path}");
    let Some(scope) = POLICY.operations.get(&operation) else {
        return Ok(denied("device"));
    };
    if !grant.scopes.contains(scope) {
        return Ok(denied(scope));
    }
    if req.headers().contains_key(header::UPGRADE) {
        req.extensions_mut()
            .insert(ao_core::upgrade::GrantCheck(Arc::new(move || {
                lookup(&ctx, &hash).is_ok()
            })));
    }
    req.extensions_mut().insert(TokenScopes(grant.scopes));
    req.extensions_mut().insert(AuthedDevice {
        id: grant.id,
        name: grant.name,
    });
    let mut response = next.run(req).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    Ok(response)
}

async fn list(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let grants: Vec<_> = read(&ctx)?.into_iter().map(|r| r.grant).collect();
    Ok(Json(json!({"tokens":grants,"scopes":POLICY.scopes})))
}
async fn create(
    State(ctx): State<Ctx>,
    Extension(me): Extension<AuthedDevice>,
    Json(mut body): Json<Create>,
) -> ApiResult<Response> {
    let name = auth::valid_device_name(&body.name).map_err(ApiError::bad)?;
    if !(60..=31_536_000).contains(&body.duration_seconds) {
        return Err(ApiError::bad("Choose between one minute and 365 days"));
    }
    body.scopes.sort();
    body.scopes.dedup();
    if body.scopes.is_empty() || body.scopes.iter().any(|s| !POLICY.scopes.contains_key(s)) {
        return Err(ApiError::bad("Select at least one valid scope"));
    }
    let _lock = LOCK.lock();
    let mut rows = read(&ctx)?;
    let created = now_ms();
    rows.retain(|r| r.grant.expires > created);
    if rows.len() >= 100 {
        return Err(ApiError::Conflict("Revoke an existing token first".into()));
    }
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    let token = format!("ao_{}", hex::encode(bytes));
    let grant = Grant {
        id: format!("grant-{}", Uuid::new_v4()),
        name,
        created,
        expires: created + body.duration_seconds * 1000,
        scopes: body.scopes,
        issuer: me.id,
    };
    rows.push(Record {
        hash: digest(&token),
        grant: grant.clone(),
    });
    save(&ctx, &rows)?;
    ctx.timeline().info(
        "auth",
        format!(
            "{} created API token {} ({})",
            me.name,
            grant.name,
            grant.scopes.join(", ")
        ),
    );
    Ok((
        StatusCode::CREATED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"token":token,"grant":grant})),
    )
        .into_response())
}
async fn revoke(
    State(ctx): State<Ctx>,
    Extension(me): Extension<AuthedDevice>,
    Path(id): Path<String>,
) -> ApiResult<Json<Value>> {
    let _lock = LOCK.lock();
    let mut rows = read(&ctx)?;
    let index = rows
        .iter()
        .position(|r| r.grant.id == id)
        .ok_or_else(|| ApiError::NotFound("No such API token".into()))?;
    let removed = rows.remove(index);
    save(&ctx, &rows)?;
    crate::push::forget_device(&ctx, &id);
    ctx.timeline().info(
        "auth",
        format!("{} revoked API token {}", me.name, removed.grant.name),
    );
    Ok(Json(json!({"ok":true})))
}
pub fn routes() -> Router<Ctx> {
    Router::new()
        .route("/tokens", get(list).post(create))
        .route("/tokens/{id}", delete(revoke))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{to_bytes, Body},
        middleware,
    };
    use tower::ServiceExt;

    async fn call(
        app: &Router,
        method: &str,
        path: &str,
        token: &str,
        body: Value,
        status: u16,
    ) -> Value {
        let req = axum::http::Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"))
            .header("Authorization", format!("Bearer {token}"))
            .header("Content-Type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = app.clone().oneshot(req).await.unwrap();
        assert_eq!(res.status(), status, "{method} {path}");
        serde_json::from_slice(&to_bytes(res.into_body(), 100000).await.unwrap()).unwrap()
    }

    #[tokio::test]
    async fn lifecycle() {
        let data = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&data).unwrap();
        let ctx = Ctx::new(ao_core::paths::Paths { data: data.clone() });
        let device = |denied: Vec<&str>| {
            fs::write(ctx.paths().devices_file(),json!({"devices":[{
            "id":"test","name":"phone","created":0,"last_seen":0,"token_hash":digest("paired"),"denied":denied
        }]}).to_string()).unwrap()
        };
        device(vec![]);
        let ok = || async { Json(json!({"ok":true})) };
        let protected = routes()
            .route("/info", get(ok))
            .route("/shell/run", axum::routing::post(ok))
            .route("/unknown", get(ok))
            .route("/saltstraw/menu", get(ok))
            .route("/saltstraw/inbox", get(ok))
            .route_layer(middleware::from_fn_with_state(
                ctx.clone(),
                auth::require_auth,
            ));
        let app = Router::new()
            .nest("/api/v1", protected)
            .with_state(ctx.clone());
        let body = json!({"name":"dashboard","duration_seconds":3600,"scopes":["monitor","menu"]});
        for invalid in [
            json!({"scopes":["*"]}),
            json!({"scopes":[]}),
            json!({"duration_seconds":-1}),
            json!({"duration_seconds":31536001}),
        ] {
            let mut b = body.clone();
            b.as_object_mut()
                .unwrap()
                .extend(invalid.as_object().unwrap().clone());
            call(&app, "POST", "/tokens", "paired", b, 400).await;
        }
        let result = call(&app, "POST", "/tokens", "paired", body.clone(), 201).await;
        let key = result["token"].as_str().unwrap();
        let id = result["grant"]["id"].as_str().unwrap();
        assert!(!fs::read_to_string(data.join("api-tokens.json"))
            .unwrap()
            .contains(key));
        let list = call(&app, "GET", "/tokens", "paired", Value::Null, 200)
            .await
            .to_string();
        assert!(!list.contains(key) && !list.contains(&digest(key)));
        for (path, status) in [
            ("/info", 200),
            ("/saltstraw/menu", 200),
            ("/saltstraw/inbox", 403),
            ("/unknown", 403),
            ("/tokens", 403),
        ] {
            call(&app, "GET", path, key, Value::Null, status).await;
        }
        call(&app, "POST", "/shell/run", key, Value::Null, 403).await;
        call(&app, "POST", "/tokens", key, body.clone(), 403).await;
        device(vec!["screen"]);
        call(&app, "POST", "/tokens", "paired", body.clone(), 403).await;
        call(&app, "GET", "/info", key, Value::Null, 401).await;
        device(vec![]);
        call(
            &app,
            "DELETE",
            &format!("/tokens/{id}"),
            "paired",
            Value::Null,
            200,
        )
        .await;
        call(&app, "GET", "/info", key, Value::Null, 401).await;
        let result = call(&app, "POST", "/tokens", "paired", body, 201).await;
        let mut rows = read(&ctx).unwrap();
        rows[0].grant.expires = now_ms();
        save(&ctx, &rows).unwrap();
        call(
            &app,
            "GET",
            "/info",
            result["token"].as_str().unwrap(),
            Value::Null,
            401,
        )
        .await;
        fs::remove_dir_all(data).unwrap();
    }
}
