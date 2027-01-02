package app.alwayson.saltui;

import android.app.UiAutomation;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.HashMap;
import java.util.Map;

/** Insomnia's Compose screen tags. Only the requested account may receive a code. */
final class InsomniaLogin {
    static final String APP = "com.insomniacookies.insomnia";
    private final String email;
    private final String code;
    private final boolean switchAccount;

    InsomniaLogin(String email, String code, boolean switchAccount) {
        this.email = email;
        this.code = code;
        this.switchAccount = switchAccount;
    }

    private static final class Screen {
        final Map<String, AccessibilityNodeInfo> controls = new HashMap<>();
        AccessibilityNodeInfo field, scroll, confirm, close;
        String address;
        int remaining = 450;

        void scan(AccessibilityNodeInfo n, int depth, boolean emailField) {
            if (n == null || depth > 45 || --remaining < 0 || !APP.equals(n.getPackageName())) return;
            String id = n.getViewIdResourceName();
            if ("auth:account:signInEmailField".equals(id)) emailField = true;
            if (n.isVisibleToUser()) {
                String text = String.valueOf(n.getText());
                if (id != null) controls.put(id, n);
                if (text.contains("@")) address = text;
                if (emailField && n.isEditable()) field = n;
                if (n.isScrollable() && "android.widget.ScrollView".equals(n.getClassName())) scroll = n;
                if ("Log out".equals(text)) confirm = n.getParent();
                if ("Close Message".equals(text) && n.isClickable()) close = n;
            }
            for (int i = 0; i < n.getChildCount() && remaining > 0; i++) scan(n.getChild(i), depth + 1, emailField);
        }

        boolean has(String id) { return controls.containsKey(id); }
        boolean click(String id) { return tap(controls.get(id)); }
        static boolean tap(AccessibilityNodeInfo n) {
            return n != null && n.refresh() && n.isEnabled() && n.isClickable()
                && n.isVisibleToUser() && n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
        }
    }

    private static boolean fill(AccessibilityNodeInfo field, String value) {
        if (field == null || !field.refresh() || !field.isEditable() || field.isPassword()) return false;
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    }

    String run(UiAutomation ui) {
        // A cold launch plays a splash video before the bottom bar is usable.
        long until = SystemClock.uptimeMillis() + (code == null ? 30000 : 14000);
        long retryNavigationAt = 0;
        boolean sent = false, entered = false, switching = false;
        while (SystemClock.uptimeMillis() < until) {
            SystemClock.sleep(220);
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root == null || !APP.equals(root.getPackageName())) continue;
            Screen s = new Screen();
            // The splash video and Compose navigation can invalidate a whole tree.
            try { s.scan(root, 0, false); }
            catch (IllegalStateException staleWindow) { continue; }
            if (s.close != null) { Screen.tap(s.close); continue; }
            if (s.has("auth:otp:screen")) {
                if (s.address == null) continue;
                boolean matches = false;
                for (String token : s.address.split("[^a-zA-Z0-9_+@.\\-]+")) {
                    if (email.equalsIgnoreCase(token) || (email + ".").equalsIgnoreCase(token)) matches = true;
                }
                if (!matches) return "occupied";
                if (code == null) return sent ? "code_sent" : "pending_code";
                if (!entered) {
                    AccessibilityNodeInfo otp = s.controls.get("auth:otp:otpField");
                    if (otp == null) continue;
                    if (otp.getText() != null && otp.getText().length() > 0) return "occupied";
                    entered = fill(otp, code);
                }
                continue;
            }
            if (entered && (s.has("home:loggedInContent") || s.has("mainMenu:profile"))) return "signed_in";
            if (sent || code != null) continue;
            if (s.has("user:profile:logoutDialog")) {
                if (!switching) return "occupied";
                Screen.tap(s.confirm);
            } else if (s.has("user:profile:accountTab")) {
                if (email.equalsIgnoreCase(s.address)) {
                    s.click("core:topBar:closeButton");
                    return "signed_in";
                }
                if (s.address == null && !switching && !s.has("user:profile:logoutButton") && s.scroll != null) {
                    s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                    continue;
                }
                if (!switchAccount) return "switch_required";
                if (s.has("user:profile:logoutButton")) {
                    switching = s.click("user:profile:logoutButton");
                } else if (s.scroll != null) s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
            } else if (s.has("auth:account:screen")) {
                if (s.field != null) {
                    CharSequence text = s.field.getText();
                    if (text == null || text.length() == 0 || s.field.isShowingHintText()) {
                        fill(s.field, email);
                    } else if (!email.contentEquals(text)) return "occupied";
                    else sent = s.click("auth:account:signInEmailContinueButton");
                } else s.click("auth:account:continueWithEmailButton");
            } else if (SystemClock.uptimeMillis() >= retryNavigationAt) {
                // Compose may expose the underlying bottom bar while the menu slides in.
                // Prefer its actions even when the menu container has no visible tag.
                boolean tapped;
                if (s.has("mainMenu:signIn")) {
                    tapped = s.click("mainMenu:signIn");
                } else if (s.has("mainMenu:profile")) {
                    tapped = s.click("mainMenu:profile");
                } else {
                    tapped = !s.has("mainMenu:screen") && s.click("core:bottomNav:more");
                }
                if (tapped) retryNavigationAt = SystemClock.uptimeMillis() + 1000;
            }
        }
        return entered ? "check_code" : "unavailable";
    }
}
