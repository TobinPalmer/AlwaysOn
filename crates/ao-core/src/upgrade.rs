//! Bound API-token WebSockets to the lifetime of their grant.
use axum::{
    extract::{
        ws::{WebSocket, WebSocketUpgrade},
        FromRequestParts,
    },
    http::request::Parts,
    response::Response,
};
use std::{future::Future, sync::Arc, time::Duration};

#[derive(Clone)]
pub struct GrantCheck(pub Arc<dyn Fn() -> bool + Send + Sync>);

pub struct Upgrade(WebSocketUpgrade, Option<GrantCheck>);

impl<S: Send + Sync> FromRequestParts<S> for Upgrade {
    type Rejection = <WebSocketUpgrade as FromRequestParts<S>>::Rejection;
    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        let grant = parts.extensions.get::<GrantCheck>().cloned();
        Ok(Self(
            WebSocketUpgrade::from_request_parts(parts, state).await?,
            grant,
        ))
    }
}

impl Upgrade {
    pub fn max_message_size(self, max: usize) -> Self {
        Self(self.0.max_message_size(max), self.1)
    }
    pub fn on_upgrade<F, Fut>(self, callback: F) -> Response
    where
        F: FnOnce(WebSocket) -> Fut + Send + 'static,
        Fut: Future<Output = ()> + Send + 'static,
    {
        self.0.on_upgrade(move |socket| async move {
            let Some(check) = self.1 else {
                return callback(socket).await;
            };
            tokio::select! {
                _ = callback(socket) => (),
                _ = async {
                    while (check.0)() {
                        tokio::time::sleep(Duration::from_secs(1)).await;
                    }
                } => (),
            }
        })
    }
}
