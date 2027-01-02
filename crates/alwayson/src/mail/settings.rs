use super::*;
use axum::{extract::State, routing::get, Json, Router};

#[derive(Debug, Default, Copy, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Provider {
    #[default]
    DuckMail,
    DropMail,
    AgentMail,
}

#[derive(Default, Serialize, Deserialize)]
struct Settings {
    provider: Provider,
}

fn selected(ctx: &Ctx) -> Provider {
    ctx.module_config::<Settings>("mail_settings").provider
}

pub fn domain(ctx: &Ctx) -> &'static str {
    match selected(ctx) {
        Provider::DuckMail => hydra::DEFAULT_DOMAIN,
        Provider::AgentMail => agentmail::DEFAULT_DOMAIN,
        Provider::DropMail => "",
    }
}

pub fn suggestion(ctx: &Ctx, generate: impl FnOnce() -> String) -> Option<String> {
    (selected(ctx) == Provider::DuckMail).then(generate)
}

pub async fn create(ctx: &Ctx, requested: Option<&str>) -> ApiResult<(String, Mailbox)> {
    match selected(ctx) {
        Provider::DuckMail => hydra::create(ctx, requested).await,
        Provider::AgentMail => agentmail::create(ctx, requested).await,
        Provider::DropMail => dropmail::create(ctx, requested).await,
    }
}

async fn read(State(ctx): State<Ctx>) -> Json<Settings> {
    Json(ctx.module_config("mail_settings"))
}

async fn save(State(ctx): State<Ctx>, Json(settings): Json<Settings>) -> ApiResult<Json<Settings>> {
    match settings.provider {
        Provider::DuckMail => hydra::check(&ctx).await?,
        Provider::AgentMail => agentmail::check(&ctx).await?,
        Provider::DropMail => dropmail::check(&ctx).await?,
    }
    ctx.save_module_config("mail_settings", &settings)
        .map_err(ApiError::internal)?;
    Ok(Json(settings))
}

pub fn routes() -> Router<Ctx> {
    Router::new().route("/mail/settings", get(read).put(save))
}

#[test]
fn provider_is_local_and_persistent() {
    let fixture = crate::test_data::TestData::new();
    let ctx = fixture.open();
    assert_eq!(selected(&ctx), Provider::DuckMail);
    let catalog: Value = serde_json::from_str(include_str!(
        "../../../../web/src/lib/core/mail-providers.json"
    ))
    .unwrap();
    for id in catalog.as_object().unwrap().keys() {
        let provider: Provider = serde_json::from_value(json!(id)).unwrap();
        ctx.save_module_config("mail_settings", &Settings { provider })
            .unwrap();
        assert_eq!(selected(&fixture.open()), provider);
    }
    assert!(serde_json::from_value::<Settings>(json!({"provider":"other"})).is_err());
}
