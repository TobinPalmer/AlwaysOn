//! UI Automation: the element under a screen point (used to outline vision click targets).

use super::WinRes;
use crate::platform::UiElement;
use ao_core::ApiResult;
use windows::Win32::Foundation::POINT;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation, IUIAutomationElement};

/// UIA control type id → short lowercase name (`UIA_ButtonControlTypeId` = 50000 …).
fn control_name(id: i32) -> &'static str {
    const NAMES: [&str; 41] = [
        "button", "calendar", "checkbox", "combobox", "edit", "hyperlink", "image", "listitem", "list", "menu", "menubar", "menuitem", "progressbar", "radiobutton", "scrollbar",
        "slider", "spinner", "statusbar", "tab", "tabitem", "text", "toolbar", "tooltip", "tree", "treeitem", "custom", "group", "thumb", "datagrid", "dataitem", "document",
        "splitbutton", "window", "pane", "header", "headeritem", "table", "titlebar", "separator", "semanticzoom", "appbar",
    ];
    usize::try_from(id - 50_000).ok().and_then(|i| NAMES.get(i).copied()).unwrap_or("unknown")
}

/// Things a click "means": when the hit element is a label/icon inside one of these, outline the parent.
fn clickable(c: &str) -> bool {
    matches!(
        c,
        "button" | "checkbox" | "combobox" | "hyperlink" | "listitem" | "menuitem" | "radiobutton" | "tabitem" | "treeitem" | "splitbutton" | "dataitem" | "headeritem" | "edit"
    )
}

fn describe(el: &IUIAutomationElement) -> ApiResult<UiElement> {
    unsafe {
        let r = el.CurrentBoundingRectangle().ae()?;
        let name = el.CurrentName().map(|b| b.to_string()).unwrap_or_default();
        let control = el.CurrentControlType().map(|c| control_name(c.0)).unwrap_or("unknown");
        Ok(UiElement { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, name, control: control.into() })
    }
}

/// Element at virtual-desktop physical pixel `(x, y)` (the process is per-monitor DPI aware,
/// so UIA rects use the same space as `monitors()`).
pub fn element_at(x: i32, y: i32) -> ApiResult<Option<UiElement>> {
    super::com();
    unsafe {
        let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ae()?;
        let Ok(el) = uia.ElementFromPoint(POINT { x, y }) else { return Ok(None) };
        let mut best = describe(&el)?;
        if !clickable(&best.control) {
            // Label or icon inside a button / list item: walk up (at most two levels).
            if let Ok(walker) = uia.ControlViewWalker() {
                let mut cur = el;
                for _ in 0..2 {
                    let Ok(p) = walker.GetParentElement(&cur) else { break };
                    let Ok(d) = describe(&p) else { break };
                    if clickable(&d.control) {
                        best = d;
                        break;
                    }
                    cur = p;
                }
            }
        }
        Ok(Some(best))
    }
}
