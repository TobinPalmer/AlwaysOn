use ao_core::{ApiError, ApiResult, Ctx};
use axum::{extract::State, routing::get, Json, Router};
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
pub struct AccountDefaults {
    pub first_name: String,
    pub last_name: String,
    pub birthday: NaiveDate,
    username: String,
    use_birthday: bool,
    birthday_days: u16,
    rent: bool,
    country_code: String,
    newsletter: bool,
}

impl Default for AccountDefaults {
    fn default() -> Self {
        serde_json::from_str(include_str!(
            "../../../web/src/lib/core/account-defaults.json"
        ))
        .unwrap()
    }
}

impl AccountDefaults {
    pub fn load(ctx: &Ctx) -> Self {
        ctx.module_config("account_defaults")
    }

    pub fn prefix(&self) -> String {
        if !self.username.is_empty() {
            return self.username.clone();
        }
        self.first_name
            .chars()
            .chain(self.last_name.chars())
            .filter(char::is_ascii_alphanumeric)
            .take(48)
            .collect()
    }

    pub fn insomnia_birthday(&self) -> NaiveDate {
        if self.use_birthday {
            self.birthday
        } else {
            chrono::Local::now().date_naive() + chrono::Duration::days(self.birthday_days.into())
        }
    }

    fn validate(&mut self) -> ApiResult<()> {
        for name in [&mut self.first_name, &mut self.last_name] {
            *name = name.trim().to_owned();
            if name.is_empty() || name.len() > 160 || name.contains(char::is_control) {
                return Err(ApiError::bad("Enter a first and last name."));
            }
        }
        self.username = self.username.trim().to_owned();
        if self.prefix().is_empty()
            || self.username.len() > 48
            || !self
                .username
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
        {
            return Err(ApiError::bad(
                "Choose a username with up to 48 letters, numbers, hyphens or underscores.",
            ));
        }
        if self.birthday_days > 365
            || self.birthday > chrono::Local::now().date_naive()
            || self.birthday < NaiveDate::from_ymd_opt(1900, 1, 1).unwrap()
        {
            return Err(ApiError::bad("Check your birthday and day offset."));
        }
        if !matches!(
            self.country_code.as_str(),
            "+1" | "+33" | "+44" | "+49" | "+52" | "+61" | "+81" | "+91"
        ) {
            return Err(ApiError::bad("Choose a supported calling code."));
        }
        Ok(())
    }
}

async fn read(State(ctx): State<Ctx>) -> Json<AccountDefaults> {
    Json(AccountDefaults::load(&ctx))
}

async fn save(
    State(ctx): State<Ctx>,
    Json(mut data): Json<AccountDefaults>,
) -> ApiResult<Json<AccountDefaults>> {
    data.validate()?;
    ctx.save_module_config("account_defaults", &data)
        .map_err(ApiError::internal)?;
    Ok(Json(data))
}

pub fn routes() -> Router<Ctx> {
    Router::new().route("/account-defaults", get(read).put(save))
}

#[test]
fn account_defaults_round_trip() {
    let fixture = crate::test_data::TestData::new();
    let ctx = fixture.open();
    let mut data = AccountDefaults::load(&ctx);
    assert_eq!(data.prefix(), "TobinP");
    data.first_name = " Ana Maria ".into();
    data.last_name = "Lee".into();
    data.use_birthday = true;
    data.validate().unwrap();
    assert_eq!(data.prefix(), "AnaMariaLee");
    assert_eq!(data.insomnia_birthday(), data.birthday);
    data.username = "custom_name".into();
    ctx.save_module_config("account_defaults", &data).unwrap();
    assert_eq!(
        AccountDefaults::load(&fixture.open()).prefix(),
        "custom_name"
    );
    data.username = "bad@domain".into();
    assert!(data.validate().is_err());
}
