package app.alwayson.saltui;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.app.Instrumentation;
import android.app.UiAutomation;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;

/** Short-lived UI test for the selected emulator. No network or storage permissions. */
public final class SignInScreen extends Instrumentation {
    private static final String APP = "com.thanx.saltandstraw";
    private String email;
    private String mode;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        email = args.getString("email");
        mode = args.getString("mode");
        if (mode == null) mode = email == null ? "navigate" : "fill";
        start();
    }

    @Override public void onStart() {
        String status = "unavailable";
        try {
            UiAutomation ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            ui.setServiceInfo(info);
            status = runShortcut(ui);
        } catch (RuntimeException ignored) {
            // A transition may invalidate the active window. Return no view text.
        }
        Bundle result = new Bundle();
        result.putString("stream", "\nAO_RESULT " + status + "\n");
        finish(0, result);
    }

    private static final class Screen {
        AccessibilityNodeInfo close, more, login, field, next;
        boolean intro, drawer, loginForm;
        int remaining = 500;

        void visit(AccessibilityNodeInfo node, int depth) {
            if (node == null || depth > 48 || --remaining < 0 || !APP.equals(node.getPackageName())) return;
            if (node.isVisibleToUser() && node.isEnabled()) {
                String id = node.getViewIdResourceName();
                String label = String.valueOf(node.getContentDescription());
                if ("Slide.Controller".equals(id)) intro = true;
                if ("Close drawer".equals(label)) drawer = true;
                if ("Button.Signup.Next".equals(id) && "Continue to log in".equalsIgnoreCase(label)) {
                    loginForm = true;
                    next = node;
                }
                if ("TextInput.Signup.Email".equals(id) && "android.widget.EditText".equals(node.getClassName())
                        && node.isEditable() && !node.isPassword()) field = node;
                if (node.isClickable()) {
                    if ("Close".equals(label)) close = node;
                    if ("More".equals(label)) more = node;
                    if ("Log In".equalsIgnoreCase(label)) login = node;
                }
            }
            for (int i = 0; i < node.getChildCount() && remaining > 0; i++) visit(node.getChild(i), depth + 1);
        }
    }

    private String runShortcut(UiAutomation ui) {
        long budget = "auto".equals(mode) ? 15000 : email == null ? 12000 : 1800;
        long until = SystemClock.uptimeMillis() + budget;
        boolean closed = false, opened = false, selected = false;
        do {
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root == null) { SystemClock.sleep(90); continue; }
            if (!APP.equals(root.getPackageName())) return "other";
            Screen screen = new Screen();
            screen.visit(root, 0);
            if (screen.field != null && screen.loginForm) {
                AccessibilityNodeInfo field = screen.field;
                if (!field.refresh() || !field.isVisibleToUser()) continue;
                if (field.getText() != null && field.getText().length() != 0) return "occupied";
                if ("auto".equals(mode)) {
                    // Focus the empty field, fill it and submit without a human tap.
                    if (!field.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                    SystemClock.sleep(150);
                    if (!field.refresh() || !field.isFocused()) return "unavailable";
                    Bundle fill = new Bundle();
                    fill.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, email);
                    if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, fill)) return "unavailable";
                    AccessibilityNodeInfo next = screen.next;
                    if (next == null || !next.refresh() || !next.isVisibleToUser()
                            || !next.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                    return "auto";
                }
                if (email == null) {
                    Rect area = new Rect(), window = new Rect();
                    root.getBoundsInScreen(window);
                    field.getBoundsInScreen(area);
                    if (window.isEmpty() || area.isEmpty() || !window.contains(area)) return "unavailable";
                    return "ready " + area.left + " " + area.top + " " + area.right + " " + area.bottom
                        + " " + window.right + " " + window.bottom;
                }
                // The user's own tap must have focused this exact empty field.
                if (!field.isFocused()) { SystemClock.sleep(80); continue; }
                Bundle args = new Bundle();
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, email);
                return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) ? "filled" : "unavailable";
            }
            if (!"auto".equals(mode) && email != null) return "other";
            AccessibilityNodeInfo next = null;
            if (screen.intro && !closed) {
                next = screen.close;
                closed = next != null;
            } else if (screen.drawer && !selected && screen.login != null) {
                next = screen.login;
                selected = true;
            } else if (!screen.intro && !screen.drawer && !selected && !opened && screen.more != null) {
                next = screen.more;
                opened = true;
            } else if (screen.drawer && screen.login == null && screen.close != null && !selected) {
                return "menu";
            }
            if (next != null && next.refresh() && next.isVisibleToUser()) {
                if (!next.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                SystemClock.sleep(240);
            } else {
                SystemClock.sleep(120);
            }
        } while (SystemClock.uptimeMillis() < until);
        return "unavailable";
    }
}
