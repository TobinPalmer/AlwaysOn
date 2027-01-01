//! Dispatch protected workflow commands in-process. Never forward tokens or follow redirects.
use ao_core::{actions::spec, workflow::route, ApiError, Ctx, ModRouter};
use axum::{
    body::{to_bytes, Body},
    extract::{MatchedPath, Request},
    middleware::{self, Next},
    response::Response,
};
use serde_json::{json, Value};
use tower::ServiceExt;

async fn guard(path: MatchedPath, req: Request, next: Next) -> Result<Response, ApiError> {
    let expected = route(req.method().as_str(), req.uri().path()).map_err(ApiError::bad)?;
    if expected != path.as_str() {
        return Err(ApiError::Unauthorized);
    }
    Ok(next.run(req).await)
}

pub fn register(ctx: &Ctx, routes: ModRouter) {
    let router = routes.route_layer(middleware::from_fn(guard));
    let command = spec("workflow.request", "Run a local API command")
        .danger()
        .args(json!({"method":"POST|PUT|DELETE","path":"local path without /api/v1","body":"JSON object"}));
    ctx.actions().register(command, move |ctx, args| {
        dispatch(router.clone(), ctx, args)
    });
}

async fn dispatch(router: ModRouter, ctx: Ctx, args: Value) -> Result<Value, ApiError> {
    let method = args["method"].as_str().unwrap_or("");
    let path = args["path"].as_str().unwrap_or("");
    route(method, path).map_err(ApiError::bad)?;
    let body = args.get("body").cloned().unwrap_or(json!({}));
    if !body.is_object() {
        return Err(ApiError::bad("Expected a JSON object"));
    }
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("Content-Type", "application/json")
        .body(Body::from(body.to_string()))
        .map_err(|e| ApiError::bad(e.to_string()))?;
    let response = router.with_state(ctx).oneshot(req).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 2 * 1024 * 1024)
        .await
        .map_err(ApiError::internal)?;
    let result: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    if !status.is_success() || result["ok"] == false {
        let reason = result["error"]
            .as_str()
            .or(result["message"].as_str())
            .unwrap_or("Command failed");
        return Err(ApiError::bad(format!(
            "{method} {path} ({status}): {reason}"
        )));
    }
    // Keep private response data out of the shared automation history.
    Ok(json!({"ok":true,"status":status.as_u16()}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Json};
    #[tokio::test]
    async fn compiled_commands_require_consent_and_use_local_routes() {
        let data = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let ctx = Ctx::new(ao_core::paths::Paths { data });
        let routes = ModRouter::new().route(
            "/media/{cmd}",
            post(|Json(body): Json<Value>| async move {
                Json(json!({"ok":body["test"]==true,"private":"hidden"}))
            }),
        );
        register(&ctx, routes);
        let request = Request::post("/automations/compile")
            .header("Content-Type", "application/json")
            .body(Body::from(
                json!({"source":"name Test\nmanual\nPOST /media/pause {\"test\":true}"})
                    .to_string(),
            ))
            .unwrap();
        let preview = ao_extras::automations::router()
            .with_state(ctx.clone())
            .oneshot(request)
            .await
            .unwrap();
        let bytes = to_bytes(preview.into_body(), 16384).await.unwrap();
        let plan: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(plan["dangerous"], json!(["workflow.request"]));
        let steps: Vec<ao_extras::steps::Step> =
            serde_json::from_value(plan["automation"]["actions"].clone()).unwrap();
        assert!(
            !ao_extras::steps::run_steps(&ctx, &steps, false, "test", &[])
                .await
                .ok
        );
        let result = ao_extras::steps::run_steps(&ctx, &steps, true, "test", &[]).await;
        assert!(result.ok);
        assert_eq!(
            result.steps[0].result,
            Some(json!({"ok":true,"status":200}))
        );
        assert!(ctx
            .actions()
            .run(
                ctx.clone(),
                "workflow.request",
                json!({"method":"POST","path":"/tokens"})
            )
            .await
            .is_err());
    }
}
