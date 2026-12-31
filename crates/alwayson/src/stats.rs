//! Account creation history comes from the ledger, including archived entries.
//! Return only aggregates. Reading stats never refreshes a merchant session.
use ao_core::Ctx;
use axum::{extract::State, Json};
use chrono::{DateTime, Datelike, Local};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeMap;

#[derive(Default, Serialize)]
pub(crate) struct Counts {
    total: usize,
    years: BTreeMap<i32, usize>,
}

pub(crate) fn counts<'a>(dates: impl Iterator<Item = &'a str>) -> Counts {
    let mut result = Counts::default();
    for date in dates {
        result.total += 1;
        // Undated legacy entries contribute only to lifetime totals.
        if let Ok(created) = DateTime::parse_from_rfc3339(date) {
            *result
                .years
                .entry(created.with_timezone(&Local).year())
                .or_default() += 1;
        }
    }
    result
}

pub(crate) async fn summary(State(ctx): State<Ctx>) -> Json<Value> {
    Json(json!({
        "coffeebean": crate::coffeebean::counts(&ctx),
        "saltstraw": crate::saltstraw::counts(&ctx),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn archived_and_legacy_accounts_count_once() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&dir).unwrap();
        let ctx = Ctx::new(ao_core::paths::Paths { data: dir.clone() });
        let row = |email: &str, date: &str| {
            json!({
                "email": email, "created_at": date, "mailbox_token": "", "password": "",
                "first_name": "", "last_name": "", "birthday": ""
            })
        };
        ctx.save_module_config(
            "coffeebean",
            &json!({
                "accounts": [row("current", "2026-10-04T12:00:00Z")],
                "deleted_accounts": [row("deleted", "2025-10-04T12:00:00Z"), row("undated", "")]
            }),
        )
        .unwrap();
        ctx.save_module_config("saltstraw", &json!({"email": "legacy"}))
            .unwrap();
        let coffee = crate::coffeebean::counts(&ctx);
        assert_eq!(coffee.total, 3);
        assert_eq!(coffee.years, BTreeMap::from([(2025, 1), (2026, 1)]));
        assert_eq!(crate::saltstraw::counts(&ctx).total, 1);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
