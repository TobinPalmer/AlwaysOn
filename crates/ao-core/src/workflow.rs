//! The same operation catalog drives drafting, compilation and dispatch.
use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

pub const GUIDE: &str = include_str!("../../../web/public/workflow.txt");

#[derive(Deserialize)]
struct Policy {
    operations: BTreeMap<String, String>,
}

pub static OPERATIONS: LazyLock<Vec<String>> = LazyLock::new(|| {
    let policy: Policy =
        serde_json::from_str(include_str!("../../../web/api-policy.json")).unwrap();
    policy
        .operations
        .into_iter()
        .filter_map(|(operation, scope)| {
            let (method, path) = operation.split_once(' ')?;
            // Only JSON commands. No nested automation calls, credential management or streams.
            (matches!(method, "POST" | "PUT" | "DELETE")
                && matches!(
                    scope.as_str(),
                    "media"
                        | "calendar"
                        | "network"
                        | "power"
                        | "miner"
                        | "terminal"
                        | "files"
                        | "desktop"
                        | "android"
                        | "software"
                        | "notifications"
                        | "weather"
                        | "activity"
                        | "audio"
                )
                && !path.starts_with("/push/"))
            .then_some(operation)
        })
        .collect()
});

static ROUTES: LazyLock<BTreeMap<String, matchit::Router<String>>> = LazyLock::new(|| {
    let mut routes = BTreeMap::new();
    for op in OPERATIONS.iter() {
        let (method, path) = op.split_once(' ').unwrap();
        routes
            .entry(method.to_string())
            .or_insert_with(matchit::Router::new)
            .insert(path, path.to_string())
            .unwrap();
    }
    routes
});

pub fn route(method: &str, path: &str) -> Result<&'static str, String> {
    if !path.starts_with('/')
        || path.starts_with("//")
        || path.contains(['?', '#', '\\', '{', '}'])
        || path.split('/').any(|v| matches!(v, "." | ".."))
        || path.parse::<axum::http::uri::PathAndQuery>().is_err()
    {
        return Err("Use a local API path without a host, query or placeholders".into());
    }
    ROUTES
        .get(method)
        .and_then(|r| r.at(path).ok())
        .map(|m| m.value.as_str())
        .ok_or_else(|| format!("Unsupported workflow command: {method} {path}"))
}

#[test]
fn restricted_routes() {
    assert_eq!(route("POST", "/media/pause").unwrap(), "/media/{cmd}");
    for path in [
        "/tokens",
        "/automations",
        "/actions/workflow.request",
        "//host/path",
        "/power/lock?token=x",
        "/power/{op}",
        "/auth/logout",
    ] {
        assert!(route("POST", path).is_err());
    }
}
