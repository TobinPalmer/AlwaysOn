/// Desktop toast notifications (Windows toast / macOS Notification Center / Linux D-Bus).
pub struct DesktopNotifier;

impl ao_core::ctx::Notifier for DesktopNotifier {
    #[cfg(target_os = "macos")]
    fn submit(&self, title: &str, body: &str) -> anyhow::Result<()> {
        crate::mac_permissions::notification("send", title, body).map(|_| ())
    }
    #[cfg(target_os = "macos")]
    fn notify(&self, title: &str, body: &str) {
        let (title, body) = (title.to_owned(), body.to_owned());
        std::thread::spawn(move || {
            if let Err(e) = DesktopNotifier.submit(&title, &body) {
                tracing::warn!("Notification Center: {e}");
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    fn notify(&self, title: &str, body: &str) {
        let (title, body) = (title.to_string(), body.to_string());
        // notify-rust is blocking on some platforms; never stall the runtime.
        std::thread::spawn(move || {
            let mut n = notify_rust::Notification::new();
            // Windows: an unregistered AUMID silently drops toasts, so we keep notify-rust's
            // default (PowerShell's registered id) until an installer registers "AlwaysOn".
            n.summary(&title).body(&body);
            if let Err(e) = n.show() {
                tracing::debug!("desktop notification failed: {e}");
            }
        });
    }
}
