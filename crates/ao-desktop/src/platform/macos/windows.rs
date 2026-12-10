//! Top-level windows (CoreGraphics window list + Accessibility), app icons (NSWorkspace) and
//! installed-app discovery.
//!
//! Window ids are CoreGraphics `CGWindowID`s. Listing works without any permission (titles fall
//! back to the app name); minimized state, real titles and all window actions need the
//! Accessibility permission (System Settings → Privacy & Security → Accessibility).

use super::{app_name, bundle_of, pid_path};
use crate::platform::{WindowAction, WindowInfo};
use ao_core::{ApiError, ApiResult};
use objc2::rc::{autoreleasepool, Retained};
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_app_kit::{NSApplicationActivationOptions, NSApplicationActivationPolicy, NSBitmapImageFileType, NSBitmapImageRep, NSRunningApplication, NSWorkspace};
use objc2_core_foundation::{CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{CGDisplayBounds, CGGetActiveDisplayList, CGWindowListCopyWindowInfo, CGWindowListOption};
use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSSize, NSString};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::ffi::c_void;

type CFTypeRef = *const c_void;

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXIsProcessTrusted() -> u8;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementCopyAttributeValue(el: CFTypeRef, attr: CFTypeRef, out: *mut CFTypeRef) -> i32;
    fn AXUIElementSetAttributeValue(el: CFTypeRef, attr: CFTypeRef, value: CFTypeRef) -> i32;
    fn AXUIElementPerformAction(el: CFTypeRef, action: CFTypeRef) -> i32;
    fn AXUIElementSetMessagingTimeout(el: CFTypeRef, timeout: f32) -> i32;
    fn AXValueCreate(kind: u32, value: *const c_void) -> CFTypeRef;
    /// Private but long-stable (used by every window manager): AX window → CGWindowID.
    fn _AXUIElementGetWindow(el: CFTypeRef, out: *mut u32) -> i32;
}

const AX_VALUE_CGPOINT: u32 = 1;
const AX_VALUE_CGSIZE: u32 = 2;

pub(crate) fn ax_trusted() -> bool {
    unsafe { AXIsProcessTrusted() != 0 }
}

fn ns_ptr<T: objc2::Message>(o: &T) -> CFTypeRef {
    (o as *const T).cast()
}

/// An owned AX / CF object. CF types are toll-free bridged, so retain/release go through objc.
struct Ax(Retained<AnyObject>);

impl Ax {
    /// Takes ownership of a +1 reference (Create / Copy rule).
    fn owned(p: CFTypeRef) -> Option<Ax> {
        unsafe { Retained::from_raw(p as *mut AnyObject) }.map(Ax)
    }

    fn app(pid: i32) -> Option<Ax> {
        let a = Ax::owned(unsafe { AXUIElementCreateApplication(pid) })?;
        unsafe { AXUIElementSetMessagingTimeout(a.ptr(), 0.25) };
        Some(a)
    }

    fn ptr(&self) -> CFTypeRef {
        ns_ptr(&*self.0)
    }

    fn attr(&self, name: &str) -> Option<Retained<AnyObject>> {
        self.attr_res(name).ok()
    }

    /// Attribute value or the raw AXError code.
    fn attr_res(&self, name: &str) -> Result<Retained<AnyObject>, i32> {
        let key = NSString::from_str(name);
        let mut out: CFTypeRef = std::ptr::null();
        let err = unsafe { AXUIElementCopyAttributeValue(self.ptr(), ns_ptr(&*key), &mut out) };
        if err != 0 {
            return Err(err);
        }
        unsafe { Retained::from_raw(out as *mut AnyObject) }.ok_or(-25212)
    }

    fn attr_el(&self, name: &str) -> Option<Ax> {
        self.attr(name).map(Ax)
    }

    fn attr_str(&self, name: &str) -> Option<String> {
        self.attr(name)?.downcast::<NSString>().ok().map(|s| s.to_string())
    }

    fn attr_bool(&self, name: &str) -> Option<bool> {
        self.attr(name)?.downcast::<NSNumber>().ok().map(|n| n.as_bool())
    }

    fn list(&self, name: &str) -> Vec<Ax> {
        let Some(a) = self.attr(name).and_then(|a| a.downcast::<NSArray>().ok()) else {
            return Vec::new();
        };
        a.iter().map(Ax).collect()
    }

    fn set(&self, name: &str, value: CFTypeRef) -> bool {
        let key = NSString::from_str(name);
        unsafe { AXUIElementSetAttributeValue(self.ptr(), ns_ptr(&*key), value) == 0 }
    }

    fn set_bool(&self, name: &str, v: bool) -> bool {
        let n = NSNumber::new_bool(v); // the kCFBooleanTrue/False singletons
        self.set(name, ns_ptr(&*n))
    }

    fn perform(&self, action: &str) -> bool {
        let a = NSString::from_str(action);
        unsafe { AXUIElementPerformAction(self.ptr(), ns_ptr(&*a)) == 0 }
    }

    fn window_id(&self) -> Option<u32> {
        let mut id = 0u32;
        (unsafe { _AXUIElementGetWindow(self.ptr(), &mut id) } == 0 && id != 0).then_some(id)
    }
}

// ----------------------------------------------------------------------- CoreGraphics list

#[derive(Debug, Clone)]
struct CgWin {
    id: u32,
    pid: i32,
    owner: String,
    name: String,
    bounds: CGRect,
    onscreen: bool,
}

fn get(d: &NSDictionary, key: &str) -> Option<Retained<AnyObject>> {
    let k = NSString::from_str(key);
    let k: &AnyObject = &k;
    d.objectForKey(k)
}

fn get_num(d: &NSDictionary, key: &str) -> Option<Retained<NSNumber>> {
    get(d, key)?.downcast::<NSNumber>().ok()
}

fn get_str(d: &NSDictionary, key: &str) -> String {
    get(d, key).and_then(|v| v.downcast::<NSString>().ok()).map(|s| s.to_string()).unwrap_or_default()
}

fn cf_array_to_ns(a: CFRetained<objc2_core_foundation::CFArray>) -> Option<Retained<NSArray>> {
    let p = CFRetained::into_raw(a);
    unsafe { Retained::from_raw(p.as_ptr().cast::<NSArray>()) }
}

/// Normal (layer 0) windows of other processes, front to back.
fn cg_windows(onscreen_only: bool) -> Vec<CgWin> {
    let mut opt = CGWindowListOption::ExcludeDesktopElements;
    if onscreen_only {
        opt |= CGWindowListOption::OptionOnScreenOnly;
    }
    let Some(arr) = CGWindowListCopyWindowInfo(opt, 0).and_then(cf_array_to_ns) else {
        return Vec::new();
    };
    let me = std::process::id() as i64;
    let mut out = Vec::new();
    for item in arr.iter() {
        let Ok(d) = item.downcast::<NSDictionary>() else { continue };
        let layer = get_num(&d, "kCGWindowLayer").map(|n| n.as_i64()).unwrap_or(-1);
        let pid = get_num(&d, "kCGWindowOwnerPID").map(|n| n.as_i64()).unwrap_or(0);
        let alpha = get_num(&d, "kCGWindowAlpha").map(|n| n.as_f64()).unwrap_or(1.0);
        if layer != 0 || pid == me || pid <= 0 || alpha <= 0.0 {
            continue;
        }
        let Some(id) = get_num(&d, "kCGWindowNumber").map(|n| n.as_i64() as u32) else { continue };
        let bounds = get(&d, "kCGWindowBounds").and_then(|b| b.downcast::<NSDictionary>().ok()).map(|b| {
            let f = |k: &str| get_num(&b, k).map(|n| n.as_f64()).unwrap_or(0.0);
            CGRect::new(CGPoint::new(f("X"), f("Y")), CGSize::new(f("Width"), f("Height")))
        });
        let Some(bounds) = bounds else { continue };
        if bounds.size.width < 50.0 || bounds.size.height < 50.0 {
            continue;
        }
        out.push(CgWin {
            id,
            pid: pid as i32,
            owner: get_str(&d, "kCGWindowOwnerName"),
            name: get_str(&d, "kCGWindowName"),
            bounds,
            onscreen: get_num(&d, "kCGWindowIsOnscreen").map(|n| n.as_bool()).unwrap_or(false),
        });
    }
    out
}

pub(crate) fn display_rects() -> Vec<(u32, CGRect)> {
    let mut ids = [0u32; 16];
    let mut n = 0u32;
    let err = unsafe { CGGetActiveDisplayList(ids.len() as u32, ids.as_mut_ptr(), &mut n) };
    if err != objc2_core_graphics::CGError::Success {
        return Vec::new();
    }
    ids[..n as usize].iter().map(|&id| (id, CGDisplayBounds(id))).collect()
}

fn display_for(r: &CGRect, displays: &[(u32, CGRect)]) -> Option<CGRect> {
    let (cx, cy) = (r.origin.x + r.size.width / 2.0, r.origin.y + r.size.height / 2.0);
    displays
        .iter()
        .find(|(_, d)| cx >= d.origin.x && cx < d.origin.x + d.size.width && cy >= d.origin.y && cy < d.origin.y + d.size.height)
        .or(displays.first())
        .map(|(_, d)| *d)
}

/// "Zoomed": covers (almost) the whole display minus menu bar / dock.
fn looks_maximized(r: &CGRect, d: &CGRect) -> bool {
    r.size.width >= d.size.width * 0.97 && r.size.height >= d.size.height * 0.85
}

fn frontmost_pid() -> Option<i32> {
    autoreleasepool(|_| NSWorkspace::sharedWorkspace().frontmostApplication().map(|a| a.processIdentifier()))
}

/// kAXErrorCannotComplete: the app didn't answer (busy / hung) — not a definitive answer.
const AX_CANNOT_COMPLETE: i32 = -25204;

struct AxApp {
    app: Option<Ax>,
    wins: HashMap<u32, Ax>,
    /// The app answered AXWindows definitively, so CG windows missing from `wins` are not
    /// real app windows (overlays such as JankyBorders, drag images, tooltips).
    authoritative: bool,
}

/// A Dock app or menu-bar (accessory) app, as opposed to a plain background process.
fn is_ui_app(pid: i32) -> bool {
    NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
        .is_some_and(|a| a.activationPolicy() != NSApplicationActivationPolicy::Prohibited)
}

/// AX windows of `pid` keyed by CGWindowID.
fn ax_windows(pid: i32) -> AxApp {
    let Some(app) = Ax::app(pid) else { return AxApp { app: None, wins: HashMap::new(), authoritative: false } };
    let (wins, authoritative) = match app.attr_res("AXWindows") {
        Ok(v) => match v.downcast::<NSArray>() {
            Ok(a) => (a.iter().map(Ax).filter_map(|w| Some((w.window_id()?, w))).collect(), true),
            Err(_) => (HashMap::new(), false),
        },
        // Background-only processes (no Dock presence) usually never service AX at all.
        Err(e) => (HashMap::new(), e != AX_CANNOT_COMPLETE || !is_ui_app(pid)),
    };
    AxApp { app: Some(app), wins, authoritative }
}

pub fn list_windows() -> ApiResult<Vec<WindowInfo>> {
    autoreleasepool(|_| {
        let trusted = ax_trusted();
        let displays = display_rects();
        let all = cg_windows(false);
        let front = frontmost_pid();
        let mut pids: Vec<i32> = all.iter().map(|w| w.pid).collect();
        pids.sort_unstable();
        pids.dedup();

        let mut ax: HashMap<i32, AxApp> = HashMap::new();
        if trusted {
            for &pid in &pids {
                ax.insert(pid, ax_windows(pid));
            }
        }
        let focused_id: Option<u32> = front.and_then(|pid| {
            if let Some(AxApp { app: Some(app), .. }) = ax.get(&pid) {
                if let Some(id) = app.attr_el("AXFocusedWindow").and_then(|w| w.window_id()) {
                    return Some(id);
                }
            }
            all.iter().find(|w| w.pid == pid && w.onscreen).map(|w| w.id)
        });

        let mut exe_cache: HashMap<i32, String> = HashMap::new();
        let mut out = Vec::new();
        for w in &all {
            let entry = ax.get(&w.pid);
            let axw = entry.and_then(|e| e.wins.get(&w.id));
            // Off-screen windows are mostly helpers / other Spaces; keep only those AX knows
            // (minimized windows of the current Space).
            if !w.onscreen && axw.is_none() {
                continue;
            }
            // On-screen but unknown to an app that answered: overlay, not a window.
            if axw.is_none() && entry.is_some_and(|e| e.authoritative) {
                continue;
            }
            if let Some(a) = axw {
                // Skip AX non-standard windows (palettes, popovers, sheets).
                if let Some(sr) = a.attr_str("AXSubrole") {
                    if sr != "AXStandardWindow" && sr != "AXDialog" {
                        continue;
                    }
                }
            }
            let minimized = axw.and_then(|a| a.attr_bool("AXMinimized")).unwrap_or(false);
            let fullscreen = axw.and_then(|a| a.attr_bool("AXFullScreen")).unwrap_or(false);
            let title = axw.and_then(|a| a.attr_str("AXTitle")).filter(|t| !t.is_empty()).or_else(|| (!w.name.is_empty()).then(|| w.name.clone())).unwrap_or_else(|| w.owner.clone());
            if title.is_empty() {
                continue;
            }
            let exe = exe_cache.entry(w.pid).or_insert_with(|| pid_path(w.pid as u32).unwrap_or_default()).clone();
            let app = if w.owner.is_empty() { app_name(&exe) } else { w.owner.clone() };
            let maximized = !minimized && (fullscreen || display_for(&w.bounds, &displays).map(|d| looks_maximized(&w.bounds, &d)).unwrap_or(false));
            out.push(WindowInfo {
                id: w.id as i64,
                title,
                app,
                exe,
                pid: w.pid as u32,
                focused: Some(w.id) == focused_id && !minimized,
                minimized,
                maximized,
                icon_url: format!("/api/v1/windows/icon?pid={}", w.pid),
            });
        }
        Ok(out)
    })
}

/// Frames saved by `Maximize` so `Restore` can put the window back.
static SAVED: Mutex<Option<HashMap<u32, CGRect>>> = Mutex::new(None);

fn set_frame(w: &Ax, r: &CGRect) -> bool {
    let pos = Ax::owned(unsafe { AXValueCreate(AX_VALUE_CGPOINT, (&r.origin as *const CGPoint).cast()) });
    let size = Ax::owned(unsafe { AXValueCreate(AX_VALUE_CGSIZE, (&r.size as *const CGSize).cast()) });
    let (Some(pos), Some(size)) = (pos, size) else { return false };
    // size, position, size: lets the window shrink/grow across display edges.
    w.set("AXSize", size.ptr());
    let a = w.set("AXPosition", pos.ptr());
    let b = w.set("AXSize", size.ptr());
    a && b
}

fn activate(pid: i32, app: Option<&Ax>) {
    if let Some(app) = app {
        app.set_bool("AXFrontmost", true);
    }
    if let Some(ra) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
        ra.activateWithOptions(NSApplicationActivationOptions::empty());
    }
}

pub fn window_action(id: i64, a: WindowAction) -> ApiResult<()> {
    autoreleasepool(|_| {
        let id = u32::try_from(id).map_err(|_| ApiError::bad("bad window id"))?;
        let all = cg_windows(false);
        let w = all.iter().find(|w| w.id == id).ok_or_else(|| ApiError::NotFound("window not found".into()))?;
        if !ax_trusted() {
            if matches!(a, WindowAction::Focus) {
                activate(w.pid, None);
                return Ok(());
            }
            return Err(ApiError::unsupported("window control needs the Accessibility permission (System Settings → Privacy & Security → Accessibility)"));
        }
        let AxApp { app, wins: mut map, .. } = ax_windows(w.pid);
        let axw = map.remove(&id).ok_or_else(|| ApiError::internal("window isn't reachable through Accessibility"))?;
        let ok = match a {
            WindowAction::Focus => {
                if axw.attr_bool("AXMinimized") == Some(true) {
                    axw.set_bool("AXMinimized", false);
                }
                axw.perform("AXRaise");
                axw.set_bool("AXMain", true);
                activate(w.pid, app.as_ref());
                true
            }
            WindowAction::Close => axw.attr_el("AXCloseButton").map(|b| b.perform("AXPress")).unwrap_or(false),
            WindowAction::Minimize => axw.set_bool("AXMinimized", true),
            WindowAction::Maximize => {
                let d = display_for(&w.bounds, &display_rects()).ok_or_else(|| ApiError::internal("no display"))?;
                SAVED.lock().get_or_insert_with(HashMap::new).insert(id, w.bounds);
                // The window server keeps windows below the menu bar; apps clamp to their limits.
                set_frame(&axw, &d)
            }
            WindowAction::Restore => {
                if axw.attr_bool("AXMinimized") == Some(true) {
                    axw.set_bool("AXMinimized", false)
                } else if axw.attr_bool("AXFullScreen") == Some(true) {
                    axw.set_bool("AXFullScreen", false)
                } else if let Some(r) = SAVED.lock().as_mut().and_then(|m| m.remove(&id)) {
                    set_frame(&axw, &r)
                } else {
                    true
                }
            }
        };
        if ok {
            Ok(())
        } else {
            Err(ApiError::internal("the app rejected the window action"))
        }
    })
}

// ----------------------------------------------------------------------------------- icons

pub fn exe_for_pid(pid: u32) -> Option<String> {
    pid_path(pid)
}

/// Icon of an app bundle / file path (also accepts the Windows-style `shell:AppsFolder\` prefix
/// the apps module adds) as PNG, `size` points.
pub fn icon_png(parsing_name: &str, size: i32) -> ApiResult<Vec<u8>> {
    let p = parsing_name.strip_prefix("shell:AppsFolder\\").unwrap_or(parsing_name);
    let path = bundle_of(p).unwrap_or(p).to_string();
    if !path.starts_with('/') || !std::path::Path::new(&path).exists() {
        return Err(ApiError::NotFound("no such app".into()));
    }
    autoreleasepool(|_| {
        let img = NSWorkspace::sharedWorkspace().iconForFile(&NSString::from_str(&path));
        let s = size.clamp(16, 512) as f64;
        img.setSize(NSSize::new(s, s));
        let mut rect = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(s, s));
        let cg = unsafe { img.CGImageForProposedRect_context_hints(&mut rect, None, None) }.ok_or_else(|| ApiError::internal("icon render failed"))?;
        let rep = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg);
        let data = unsafe { rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) }.ok_or_else(|| ApiError::internal("png encode failed"))?;
        Ok(data.to_vec())
    })
}

// ------------------------------------------------------------------------------- app list

/// Installed `.app` bundles: `(bundle path, display name)`, sorted by name.
pub fn installed_apps() -> Vec<(String, String)> {
    let home = std::env::var("HOME").unwrap_or_default();
    let roots = [
        "/Applications".to_string(),
        "/Applications/Utilities".to_string(),
        "/System/Applications".to_string(),
        "/System/Applications/Utilities".to_string(),
        format!("{home}/Applications"),
    ];
    let mut out: Vec<(String, String)> = Vec::new();
    for root in &roots {
        scan_apps(std::path::Path::new(root), 1, &mut out);
    }
    out.push(("/System/Library/CoreServices/Finder.app".into(), "Finder".into()));
    out.sort_by_key(|(_, n)| n.to_lowercase());
    out.dedup_by(|a, b| a.0 == b.0);
    out
}

fn scan_apps(dir: &std::path::Path, depth: u32, out: &mut Vec<(String, String)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') {
            continue;
        }
        if let Some(stem) = name.strip_suffix(".app") {
            out.push((p.to_string_lossy().into_owned(), stem.to_string()));
        } else if depth > 0 && p.is_dir() && name != "Utilities" {
            // e.g. /Applications/Adobe Photoshop 2025/Adobe Photoshop 2025.app
            scan_apps(&p, depth - 1, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maximized_heuristic() {
        let d = CGRect::new(CGPoint::new(0.0, 0.0), CGSize::new(1512.0, 982.0));
        let full = CGRect::new(CGPoint::new(0.0, 33.0), CGSize::new(1512.0, 900.0));
        let small = CGRect::new(CGPoint::new(100.0, 100.0), CGSize::new(800.0, 600.0));
        assert!(looks_maximized(&full, &d));
        assert!(!looks_maximized(&small, &d));
        assert_eq!(display_for(&small, &[(1, d)]).unwrap().size.width, 1512.0);
    }

    #[test]
    fn finds_apps() {
        let apps = installed_apps();
        assert!(apps.iter().any(|(p, n)| n == "Finder" && p.ends_with("Finder.app")));
    }

    #[test]
    fn icon_renders() {
        let png = icon_png("/System/Library/CoreServices/Finder.app", 64).unwrap();
        assert_eq!(&png[1..4], b"PNG");
        assert!(icon_png("/nope/Nothing.app", 64).is_err());
    }

    #[test]
    #[ignore = "live: needs a GUI session"]
    fn live_windows() {
        for w in list_windows().unwrap() {
            println!("{w:?}");
        }
    }
}

/// Window placement for saved layouts — not implemented on macOS yet (candidate: AX
/// kAXPositionAttribute / kAXSizeAttribute on the matching AXWindow).
pub fn window_rect(_id: i64) -> ApiResult<crate::platform::WindowRect> {
    Err(ApiError::unsupported("window placement isn't implemented on macOS yet"))
}
pub fn set_window_rect(_id: i64, _r: &crate::platform::WindowRect) -> ApiResult<()> {
    Err(ApiError::unsupported("window placement isn't implemented on macOS yet"))
}
