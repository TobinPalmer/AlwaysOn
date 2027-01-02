//! Shared storage for merchants that archive accounts by email. The legacy
//! fields stay at the top level so existing TOML files still round-trip.
use ao_core::{ApiError, ApiResult, Ctx};
use axum::Json;
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};

pub trait Account: Serialize + DeserializeOwned + Default {
    const SERVICE: &'static str;
    const NAME: &'static str;
    type Legacy: Serialize + DeserializeOwned + Default;

    fn migrate(old: &mut Self::Legacy) -> Option<Self>;
    fn email(&self) -> &str;
    fn created_at(&self) -> &str;
    fn mailbox(&self) -> &crate::mail::Mailbox;
    fn public(&self) -> Value;
}

#[derive(Default, Serialize, Deserialize)]
#[serde(default, bound = "")]
pub struct Ledger<A: Account> {
    pub accounts: Vec<A>,
    pub deleted_accounts: Vec<A>,
    pub next_number: u64,
    #[serde(flatten)]
    pub legacy: A::Legacy,
}

impl<A: Account> Ledger<A> {
    pub fn load(ctx: &Ctx) -> Self {
        let mut store: Self = ctx.module_config(A::SERVICE);
        store.next_number = store.next_number.max(3);
        if store.accounts.is_empty() {
            if let Some(account) = A::migrate(&mut store.legacy) {
                store.accounts.push(account);
                store.next_number = store.next_number.max(4);
            }
        }
        store
    }

    pub fn save(&self, ctx: &Ctx) -> ApiResult<()> {
        ctx.save_module_config(A::SERVICE, self)
            .map_err(ApiError::internal)
    }

    pub fn history(&self) -> impl Iterator<Item = &A> {
        self.accounts.iter().chain(&self.deleted_accounts)
    }

    pub fn counts(&self) -> crate::stats::Counts {
        crate::stats::counts(self.history().map(Account::created_at))
    }

    pub fn record(&mut self, ctx: &Ctx, account: A) -> ApiResult<Json<Value>> {
        let public = account.public();
        self.accounts.push(account);
        self.next_number = self.next_number.saturating_add(1);
        self.save(ctx)?;
        Ok(Json(
            json!({"account":public,"domain":crate::mail::domain(ctx),"next_number":self.next_number}),
        ))
    }

    pub fn archive(&mut self, ctx: &Ctx, email: &str) -> ApiResult<Json<Value>> {
        let index = self
            .accounts
            .iter()
            .position(|a| a.email().eq_ignore_ascii_case(email))
            .ok_or_else(|| ApiError::NotFound(format!("{} account not found", A::NAME)))?;
        self.deleted_accounts.push(self.accounts.remove(index));
        self.save(ctx)?;
        Ok(Json(
            json!({"ok":true,"email":email,"backup_count":self.deleted_accounts.len()}),
        ))
    }

    pub fn status(&self, ctx: &Ctx) -> Value {
        let defaults = crate::account_defaults::AccountDefaults::load(ctx);
        json!({
            "accounts": self.accounts.iter().map(Account::public).collect::<Vec<_>>(),
            "defaults": {"first_name": defaults.first_name, "last_name": defaults.last_name, "birthday": defaults.birthday},
            "domain": crate::mail::domain(ctx),
            "next_number": self.next_number,
        })
    }

    pub async fn mail(
        &self,
        ctx: &Ctx,
        q: &crate::inbox::MailQuery,
        latest: bool,
    ) -> ApiResult<(&A, Value)> {
        let account = match q.email.as_deref() {
            Some(email) => self.accounts.iter().find(|a| a.email() == email),
            None => self.accounts.first(),
        }
        .ok_or_else(|| ApiError::NotFound("Account not found".into()))?;
        let Json(data) = crate::inbox::inbox(
            ctx,
            A::SERVICE,
            account.email(),
            account.mailbox(),
            q.id.as_deref(),
            latest,
        )
        .await?;
        Ok((account, data))
    }
}
