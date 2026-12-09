/// Desktop toast notifications (Windows toast / macOS Notification Center / Linux D-Bus).
pub struct DesktopNotifier;

impl ao_core::ctx::Notifier for DesktopNotifier {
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
