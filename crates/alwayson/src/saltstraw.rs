use ao_core::{ApiError, ApiResult, Ctx};
use axum::{
    extract::{Query, State},
    routing::{delete, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

const API: &str = "https://api.thanx.com";
const DUCKMAIL: &str = "https://api.duckmail.sbs";
const CLIENT_ID: &str = "5f5e3f062fe08303328ea044cf2144137090030ce77dd6ef319dd3ea9baa1e3d";
const LOCATION_ID: &str = "qeyj4rqc57qxk8d";
const ORDER_LOCATION_ID: &str = "12659";
const MENU_URL: &str = "https://order.thanx.com/saltandstraw?location=12659";
const DEFAULT_DOMAIN: &str = "niceground.shop";
const DEFAULT_PASSWORD: &str = "Lmao123!";

#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawAccount {
    email: String,
    password: String,
    access_token: String,
    mailbox_token: String,
    first_name: String,
    last_name: String,
    created_at: String,
}
#[derive(Clone, Serialize, Deserialize, Default)]
struct SaltStrawConfig {
    #[serde(default)]
    accounts: Vec<SaltStrawAccount>,
    #[serde(default)]
    deleted_accounts: Vec<SaltStrawAccount>,
    #[serde(default = "default_next")]
    next_number: u64,
    #[serde(default = "default_domain")]
    domain: String,
    #[serde(default)]
    email: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    access_token: String,
    #[serde(default)]
    first_name: String,
    #[serde(default)]
    last_name: String,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    last_order_submitted_at: String,
}
fn default_next() -> u64 {
    3
}
fn default_domain() -> String {
    DEFAULT_DOMAIN.into()
}
#[derive(Deserialize)]
struct SignupRequest {
    first_name: String,
    last_name: String,
    email: Option<String>,
    password: Option<String>,
}
#[derive(Deserialize, Default)]
struct EmailQuery {
    email: Option<String>,
}
fn config(mut c: SaltStrawConfig) -> SaltStrawConfig {
    if c.accounts.is_empty() && !c.email.is_empty() {
        c.accounts.push(SaltStrawAccount {
            email: std::mem::take(&mut c.email),
            password: std::mem::take(&mut c.password),
            access_token: std::mem::take(&mut c.access_token),
            mailbox_token: String::new(),
            first_name: std::mem::take(&mut c.first_name),
            last_name: std::mem::take(&mut c.last_name),
            created_at: std::mem::take(&mut c.created_at),
        });
        c.next_number = c.next_number.max(4);
    }
    if c.domain.trim().is_empty() {
        c.domain = DEFAULT_DOMAIN.into();
    }
    c.next_number = c.next_number.max(3);
    c
}
fn public_account(a: &SaltStrawAccount) -> Value {
    json!({"email":a.email,"password":a.password,"first_name":a.first_name,"last_name":a.last_name,"created_at":a.created_at})
}
fn api(
    ctx: &Ctx,
    method: reqwest::Method,
    path: &str,
    token: Option<&str>,
) -> reqwest::RequestBuilder {
    let mut r = ctx
        .http()
        .request(method, format!("{API}{path}"))
        .header("X-ClientId", CLIENT_ID)
        .header("Accept-Version", "v4.0")
        .header("Accept", "application/json");
    if let Some(t) = token {
        r = r.bearer_auth(t)
    }
    r
}
async fn value(req: reqwest::RequestBuilder) -> ApiResult<Value> {
    let r = req.send().await.map_err(ApiError::from)?;
    let s = r.status();
    let t = r.text().await.map_err(ApiError::from)?;
    if !s.is_success() {
        return Err(ApiError::bad(format!(
            "Salt & Straw HTTP {s}: {}",
            t.chars().take(300).collect::<String>()
        )));
    }
    serde_json::from_str(&t).map_err(ApiError::from)
}
async fn duck<T: serde::de::DeserializeOwned>(
    ctx: &Ctx,
    method: reqwest::Method,
    path: &str,
    body: Option<Value>,
    token: Option<&str>,
) -> ApiResult<T> {
    let mut r = ctx
        .http()
        .request(method, format!("{DUCKMAIL}{path}"))
        .header("Accept", "application/json");
    if let Some(t) = token {
        r = r.bearer_auth(t)
    }
    if let Some(b) = body {
        r = r.json(&b)
    }
    let x = r.send().await.map_err(ApiError::from)?;
    let s = x.status();
    let t = x.text().await.map_err(ApiError::from)?;
    if !s.is_success() {
        return Err(ApiError::internal(format!("DuckMail HTTP {s}: {t}")));
    }
    serde_json::from_str(&t).map_err(ApiError::from)
}
async fn domains(ctx: &Ctx, p: &str) -> Vec<String> {
    let mut o = vec![p.into()];
    if let Ok(v) = duck::<Value>(ctx, reqwest::Method::GET, "/domains", None, None).await {
        if let Some(xs) = v.get("hydra:member").and_then(Value::as_array) {
            for x in xs {
                if let Some(d) = x.get("domain").and_then(Value::as_str) {
                    if !o.iter().any(|v| v == d) {
                        o.push(d.into())
                    }
                }
            }
        }
    }
    o
}
async fn mailbox(ctx: &Ctx, email: &str) -> ApiResult<String> {
    let l = email.split('@').next().unwrap_or("salt");
    let p = format!("{l}-mailbox");
    duck::<Value>(
        ctx,
        reqwest::Method::POST,
        "/accounts",
        Some(json!({"address":email,"password":p})),
        None,
    )
    .await?;
    let t: Value = duck(
        ctx,
        reqwest::Method::POST,
        "/token",
        Some(json!({"address":email,"password":p})),
        None,
    )
    .await?;
    Ok(t.get("token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail token missing"))?
        .into())
}
async fn signup(State(ctx): State<Ctx>, Json(i): Json<SignupRequest>) -> ApiResult<Json<Value>> {
    let pass = i
        .password
        .clone()
        .unwrap_or_else(|| DEFAULT_PASSWORD.into());
    if i.first_name.trim().is_empty() || i.last_name.trim().is_empty() || pass.len() < 8 {
        return Err(ApiError::bad(
            "First name, last name, and an 8-character password are required",
        ));
    }
    let mut c = config(ctx.module_config("saltstraw"));
    let explicit = i.email.clone().filter(|e| !e.trim().is_empty());
    let mut found = None;
    if let Some(e) = explicit {
        let m = mailbox(&ctx, e.trim()).await?;
        let b = json!({"user":{"email":e.trim(),"first_name":i.first_name.trim(),"last_name":i.last_name.trim(),"birth_date":{"year":2002,"month":1,"day":4}}});
        let out = value(
            api(&ctx, reqwest::Method::POST, "/users", None)
                .json(&b)
                .header("Content-Type", "application/json"),
        )
        .await?;
        found = Some((e, m, out));
    } else {
        for d in domains(&ctx, &c.domain).await {
            for n in c.next_number..c.next_number + 100 {
                let e = format!("salt{n}@{d}");
                if let Ok(m) = mailbox(&ctx, &e).await {
                    let b = json!({"user":{"email":e,"first_name":i.first_name.trim(),"last_name":i.last_name.trim(),"birth_date":{"year":2002,"month":1,"day":4}}});
                    if let Ok(out) = value(
                        api(&ctx, reqwest::Method::POST, "/users", None)
                            .json(&b)
                            .header("Content-Type", "application/json"),
                    )
                    .await
                    {
                        found = Some((e, m, out));
                        c.domain = d;
                        c.next_number = n + 1;
                        break;
                    }
                }
            }
            if found.is_some() {
                break;
            }
        }
    }
    let (e, m, out) = found.ok_or_else(|| {
        ApiError::bad("Could not create a Salt & Straw inbox/account on available domains")
    })?;
    let tok = out
        .pointer("/authorization/access_token")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("Thanx signup returned no access token"))?
        .into();
    let a = SaltStrawAccount {
        email: e,
        password: pass,
        access_token: tok,
        mailbox_token: m,
        first_name: i.first_name,
        last_name: i.last_name,
        created_at: chrono::Utc::now().to_rfc3339(),
    };
    c.accounts.push(a.clone());
    c.next_number = c.next_number.max(3);
    ctx.save_module_config("saltstraw", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"account":public_account(&a),"message":"Salt & Straw account created. Select it to view rewards and inbox."}),
    ))
}
async fn delete_account(
    State(ctx): State<Ctx>,
    axum::extract::Path(email): axum::extract::Path<String>,
) -> ApiResult<Json<Value>> {
    let mut c = config(ctx.module_config("saltstraw"));
    let i = c
        .accounts
        .iter()
        .position(|a| a.email.eq_ignore_ascii_case(&email))
        .ok_or_else(|| ApiError::NotFound("Salt & Straw account not found".into()))?;
    let removed = c.accounts.remove(i);
    c.deleted_accounts.push(removed);
    ctx.save_module_config("saltstraw", &c)
        .map_err(ApiError::internal)?;
    Ok(Json(
        json!({"ok": true, "email": email, "backup_count": c.deleted_accounts.len()}),
    ))
}

async fn status(State(ctx): State<Ctx>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    let mut reward = Value::Null;
    let mut profile = Value::Null;
    if let Some(a) = c.accounts.first() {
        profile = value(api(
            &ctx,
            reqwest::Method::GET,
            "/users/me",
            Some(&a.access_token),
        ))
        .await?;
        reward = value(api(
            &ctx,
            reqwest::Method::GET,
            "/rewards",
            Some(&a.access_token),
        ))
        .await?
    }
    Ok(Json(
        json!({"accounts":c.accounts.iter().map(public_account).collect::<Vec<_>>(),"account":c.accounts.first().map(public_account),"profile":profile,"reward":reward,"domain":c.domain,"next_number":c.next_number,"menu_url":MENU_URL,"location":{"id":LOCATION_ID,"order_id":ORDER_LOCATION_ID,"name":"Abbot Kinney","address":"1357 Abbot Kinney Blvd, Venice, CA 90291"}}),
    ))
}
fn text(v: &Value) -> String {
    v.get("text")
        .and_then(Value::as_str)
        .or_else(|| v.get("intro").and_then(Value::as_str))
        .unwrap_or_default()
        .into()
}
async fn latest(State(ctx): State<Ctx>, Query(q): Query<EmailQuery>) -> ApiResult<Json<Value>> {
    let c = config(ctx.module_config("saltstraw"));
    let a = q
        .email
        .as_deref()
        .and_then(|e| c.accounts.iter().find(|a| a.email == e))
        .or_else(|| c.accounts.first())
        .ok_or_else(|| ApiError::bad("Create a Salt & Straw account first"))?;
    if a.mailbox_token.is_empty() {
        return Err(ApiError::bad("This account has no saved inbox"));
    }
    let l: Value = duck(
        &ctx,
        reqwest::Method::GET,
        "/messages",
        None,
        Some(&a.mailbox_token),
    )
    .await?;
    let xs = l
        .get("hydra:member")
        .and_then(Value::as_array)
        .ok_or_else(|| ApiError::internal("DuckMail returned no message list"))?;
    let s = xs
        .iter()
        .max_by_key(|x| {
            x.get("createdAt")
                .or_else(|| x.get("created_at"))
                .and_then(Value::as_str)
                .unwrap_or("")
        })
        .ok_or_else(|| ApiError::NotFound("No email has arrived yet".into()))?;
    let id = s
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::internal("DuckMail message id missing"))?;
    let d: Value = duck(
        &ctx,
        reqwest::Method::GET,
        &format!("/messages/{id}"),
        None,
        Some(&a.mailbox_token),
    )
    .await?;
    let t = text(&d);
    Ok(Json(
        json!({"account_email":a.email,"id":id,"subject":d.get("subject").cloned().unwrap_or(Value::Null),"text":t,"received_at":d.get("createdAt").or_else(||d.get("created_at")).cloned().unwrap_or(Value::Null)}),
    ))
}

// Only the public flavor preview is fetched here. Store inventory, cart and
// payment stay in the customer's browser on the merchant's ordering page.
fn best_sellers(html: &str) -> Vec<String> {
    let Some((_, section)) = html.split_once(r#"class="productDisplayTitle">Best Sellers</h2>"#)
    else {
        return vec![];
    };
    let mut names = Vec::new();
    for link in section
        .split("</section>")
        .next()
        .unwrap_or_default()
        .split(r#"class="productDisplaySwiperItemLink" href="/products/"#)
        .skip(1)
        .take(12)
    {
        let Some((slug, _)) = link.split_once('"') else {
            continue;
        };
        if slug.is_empty()
            || slug.len() > 90
            || !slug
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b == b'-' || b.is_ascii_digit())
        {
            continue;
        }
        let name = slug.trim_end_matches("-ice-cream").replace('-', " ");
        if !name.is_empty() && !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

async fn menu(State(ctx): State<Ctx>) -> Json<Value> {
    let mut flavors = Vec::new();
    if let Ok(response) = ctx
        .http()
        .get("https://saltandstraw.com/")
        .timeout(std::time::Duration::from_secs(6))
        .send()
        .await
        .and_then(|r| r.error_for_status())
    {
        if let Ok(html) = response.text().await {
            flavors = best_sellers(&html);
        }
    }
    Json(json!({"best_sellers": flavors, "menu_url": MENU_URL}))
}

pub fn router() -> Router<Ctx> {
    Router::new()
        .route("/saltstraw", get(status))
        .route("/saltstraw/signup", post(signup))
        .route("/saltstraw/latest-email", get(latest))
        .route("/saltstraw/menu", get(menu))
        .route("/saltstraw/accounts/{email}", delete(delete_account))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_preview_excludes_other_sections_and_invalid_handles() {
        let html = r#"<h2 class="productDisplayTitle">Best Sellers</h2>
            <a class="productDisplaySwiperItemLink" href="/products/vanilla-ice-cream">
            <a class="productDisplaySwiperItemLink" href="/products/vanilla">
            <a class="productDisplaySwiperItemLink" href="/products/other?bad">
            <a class="productDisplaySwiperItemLink" href="/products/mint-chip">
            </section><a class="productDisplaySwiperItemLink" href="/products/bundle">"#;
        assert_eq!(best_sellers(html), ["vanilla", "mint chip"]);
        assert!(best_sellers("Unavailable").is_empty());
    }
}
