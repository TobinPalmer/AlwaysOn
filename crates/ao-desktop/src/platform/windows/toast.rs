//! Interactive toasts (WinRT `ToastNotification`) for Send to PC: quick-reply buttons, a reply
//! box, and the `Activated` / `Dismissed` events, which the agent receives in-process while it
//! runs (clicks on a toast left in Action Center after the agent restarted are not delivered).
//! Sent under PowerShell's registered AUMID, like the plain notifier (an unregistered AUMID
//! silently drops toasts).
use std::collections::VecDeque;

use crate::platform::{ToastCallback, ToastEvent};
use ao_core::{ApiError, ApiResult};
use parking_lot::Mutex;
use windows::core::{IInspectable, Interface, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::{IPropertyValue, TypedEventHandler};
use windows::UI::Notifications::{
    NotificationSetting, ToastActivatedEventArgs, ToastDismissalReason, ToastDismissedEventArgs, ToastNotification,
    ToastNotificationManager,
};

const APP_ID: &str = r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe";

/// Keep recent toast objects (and their event registrations) alive.
struct Kept(#[allow(dead_code)] ToastNotification);
// SAFETY: WinRT toast objects are agile (free-threaded); we only hold them to keep them alive.
unsafe impl Send for Kept {}
static KEEP: Mutex<VecDeque<Kept>> = Mutex::new(VecDeque::new());

pub fn toast_supported() -> bool {
    true
}

fn we(e: windows::core::Error) -> ApiError {
    ApiError::internal(format!("toast: {e}"))
}

fn activation(insp: &Option<IInspectable>) -> (String, Option<String>) {
    let Some(a) = insp.as_ref().and_then(|i| i.cast::<ToastActivatedEventArgs>().ok()) else {
        return (String::new(), None);
    };
    let args = a.Arguments().map(|h| h.to_string()).unwrap_or_default();
    let input = a
        .UserInput()
        .ok()
        .and_then(|set| set.Lookup(&HSTRING::from("reply")).ok())
        .and_then(|v| v.cast::<IPropertyValue>().ok())
        .and_then(|pv| pv.GetString().ok())
        .map(|h| h.to_string());
    (args, input)
}

pub fn toast_show(tag: &str, xml: &str, cb: ToastCallback) -> ApiResult<()> {
    let doc = XmlDocument::new().map_err(we)?;
    doc.LoadXml(&HSTRING::from(xml)).map_err(we)?;
    let toast = ToastNotification::CreateToastNotification(&doc).map_err(we)?;
    toast.SetTag(&HSTRING::from(tag)).map_err(we)?;
    toast.SetGroup(&HSTRING::from("alwayson")).map_err(we)?;

    let c = cb.clone();
    toast
        .Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, insp| {
            let insp: &Option<IInspectable> = &insp;
            let (args, input) = activation(insp);
            c(ToastEvent::Activated { args, input });
            Ok(())
        }))
        .map_err(we)?;
    let c = cb.clone();
    toast
        .Dismissed(&TypedEventHandler::<ToastNotification, ToastDismissedEventArgs>::new(move |_, a| {
            let a: &Option<ToastDismissedEventArgs> = &a;
            let reason = a.as_ref().and_then(|a| a.Reason().ok());
            c(ToastEvent::Dismissed { by_user: reason == Some(ToastDismissalReason::UserCanceled) });
            Ok(())
        }))
        .map_err(we)?;

    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID)).map_err(we)?;
    notifier.Show(&toast).map_err(we)?;
    // Only claim "delivered" when Windows will actually show it (not disabled for the app / by policy).
    if notifier.Setting().ok() == Some(NotificationSetting::Enabled) {
        cb(ToastEvent::Shown);
    }
    let mut k = KEEP.lock();
    k.push_back(Kept(toast));
    while k.len() > 30 {
        k.pop_front();
    }
    Ok(())
}
