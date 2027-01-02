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
    private static final String DEFAULT_APP = "com.thanx.saltandstraw";
    private String email;
    private String password;
    private String coupon;
    private String otp;
    private String mode;
    private String app;
    private String cardNumber;
    private String cardExpiry;
    private String cardCvv;
    private String cardZip;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        email = args.getString("email");
        password = args.getString("password");
        coupon = args.getString("coupon");
        otp = args.getString("otp");
        mode = args.getString("mode");
        app = args.getString("package");
        cardNumber = args.getString("card_number");
        cardExpiry = args.getString("card_expiry");
        cardCvv = args.getString("card_cvv");
        cardZip = args.getString("card_zip");
        if (mode == null) mode = email == null ? "navigate" : "fill";
        if (app == null || app.isEmpty()) app = DEFAULT_APP;
        start();
    }

    @Override public void onStart() {
        String status = "unavailable";
        try {
            UiAutomation ui = getUiAutomation(UiAutomation.FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES);
            AccessibilityServiceInfo info = ui.getServiceInfo();
            info.flags |= AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS;
            ui.setServiceInfo(info);
            status = InsomniaLogin.APP.equals(app)
                ? new InsomniaLogin(email, otp, "switch".equals(mode)).run(ui)
                : runShortcut(ui);
        } catch (RuntimeException ignored) {
            // A transition may invalidate the active window. Return no view text.
        }
        Bundle result = new Bundle();
        result.putString("stream", "\nAO_RESULT " + status + "\n");
        finish(0, result);
    }

    private static final class Screen {
        AccessibilityNodeInfo close, more, login, field, next, pass, submit, skip, backSignup, backEmail, coupon, card, nav;
        boolean intro, drawer, loginForm, member;
        int remaining = 500;
        final String app;
        final boolean salt;

        Screen(String app) { this.app = app; this.salt = DEFAULT_APP.equals(app); }

        void visit(AccessibilityNodeInfo node, int depth) {
            if (node == null || depth > 48 || --remaining < 0 || !app.equals(node.getPackageName())) return;
            if (node.isVisibleToUser() && node.isEnabled()) {
                String id = node.getViewIdResourceName();
                String label = String.valueOf(node.getContentDescription());
                if (salt) {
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
                } else if (id != null && id.startsWith(app + ":id/")) {
                    String control = id.substring(id.indexOf('/') + 1);
                    if ("skipButton".equals(control) && node.isClickable()
                            && "Skip".equalsIgnoreCase(String.valueOf(node.getText()))) skip = node;
                    if ("tierMemberTextView".equals(control)) member = true;
                    if ("back_button_email".equals(control)) backEmail = node;
                    if ("back_button_log_in".equals(control)) loginForm = true;
                    if ("back_button_sign_up".equals(control)) backSignup = node;
                    if ("logIn".equals(control) && node.isClickable()) login = node;
                    if ("emailAddress".equals(control) && node.isEditable() && !node.isPassword()) field = node;
                    if ("password".equals(control) && node.isEditable() && node.isPassword()) pass = node;
                    if (node.isClickable() && "loginButton".equals(control)) submit = node;
                }
                if (node.isClickable()) {
                    String navLabel = (String.valueOf(node.getContentDescription()) + " "
                            + String.valueOf(node.getText())).toLowerCase();
                    if (nav == null && (navLabel.contains("checkout") || navLabel.contains("view cart")
                            || navLabel.contains("cart") || navLabel.contains("proceed")
                            || navLabel.contains("continue") || navLabel.contains("next"))) {
                        nav = node;
                    }
                    if (card == null && "android.widget.EditText".equals(node.getClassName())
                            && navLabel.contains("card")) card = node;
                    if (coupon == null && "android.widget.EditText".equals(node.getClassName())
                            && (navLabel.contains("coupon") || navLabel.contains("promo"))) coupon = node;
                }
            }
            for (int i = 0; i < node.getChildCount() && remaining > 0; i++) visit(node.getChild(i), depth + 1);
        }
    }

    private String setText(AccessibilityNodeInfo field, String value) {
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        return field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args) ? "ok" : "unavailable";
    }

    private boolean empty(AccessibilityNodeInfo node) {
        return node.isShowingHintText() || node.getText() == null || node.getText().length() == 0;
    }

    private String coffeeLogin(UiAutomation ui, Screen screen) {
        AccessibilityNodeInfo address = screen.field, secret = screen.pass;
        if (email == null || password == null || !address.refresh() || !secret.refresh()) return "unavailable";
        if (!empty(address) && !email.contentEquals(address.getText())) return "occupied";
        if (!empty(secret)) return "occupied";
        if (!setText(address, email).equals("ok") || !address.refresh()
                || !email.contentEquals(address.getText())) return "unavailable";
        if (!secret.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
        SystemClock.sleep(180);
        if (!secret.refresh() || !secret.isFocused() || !setText(secret, password).equals("ok")) return "unavailable";
        if ("auto".equals(mode)) {
            // Coffee Bean adds loginButton only after validating both inputs.
            for (int attempt = 0; attempt < 20; attempt++) {
                SystemClock.sleep(100);
                Screen updated = new Screen(app);
                updated.visit(ui.getRootInActiveWindow(), 0);
                if (updated.submit != null && updated.field != null && updated.pass != null
                        && !empty(updated.field) && email.contentEquals(updated.field.getText()) && !empty(updated.pass)
                        && updated.submit.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "auto";
            }
        }
        return "filled";
    }

    private String runShortcut(UiAutomation ui) {
        if (DEFAULT_APP.equals(app) && ("cards".equals(mode) || "card".equals(mode) || "scoop".equals(mode) || "cart".equals(mode)))
            return SaltNavigation.run(ui, mode, cardNumber, cardExpiry, cardCvv, cardZip);
        long budget = "auto".equals(mode) || "order".equals(mode) ? 15000 : email == null ? 12000 : 1800;
        long until = SystemClock.uptimeMillis() + budget;
        boolean closed = false, opened = false, selected = false;
        do {
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root == null) { SystemClock.sleep(90); continue; }
            if (!app.equals(root.getPackageName())) return "other";
            Screen screen = new Screen(app);
            screen.visit(root, 0);
            if ("order".equals(mode)) {
                if (screen.card != null && screen.card.refresh() && screen.card.isVisibleToUser()) {
                    return "card";
                }
                if (coupon != null && screen.coupon != null && screen.coupon.refresh()
                        && screen.coupon.isVisibleToUser()) {
                    AccessibilityNodeInfo field = screen.coupon;
                    if (!field.isFocused() && !field.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                        return "unavailable";
                    }
                    SystemClock.sleep(120);
                    if (!setText(field, coupon).equals("ok")) return "unavailable";
                    continue;
                }
                if (screen.nav != null && screen.nav.refresh() && screen.nav.isVisibleToUser()
                        && screen.nav.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    SystemClock.sleep(300);
                } else {
                    SystemClock.sleep(150);
                }
                continue;
            }
            if (!screen.salt && !(email == null && screen.loginForm && screen.field != null)) {
                if (screen.member) return "signed_in";
                if (screen.backEmail != null) {
                    if (selected || !"auto".equals(mode)) return "verification";
                    // Return to Log In after email verification.
                    if (screen.backEmail.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                        SystemClock.sleep(350);
                        continue;
                    }
                }
                if (selected) { SystemClock.sleep(120); continue; }
                if (screen.loginForm && screen.field != null && screen.pass != null) {
                    String result = coffeeLogin(ui, screen);
                    if (!"auto".equals(result)) return result;
                    selected = true;
                    continue;
                }
                // The first launch shows Rewards onboarding before the login choices.
                AccessibilityNodeInfo go = screen.skip != null ? screen.skip
                        : screen.backSignup != null ? screen.backSignup : screen.login;
                if (go != null && go.refresh() && go.isVisibleToUser()
                        && go.performAction(AccessibilityNodeInfo.ACTION_CLICK)) SystemClock.sleep(300);
                else SystemClock.sleep(120);
                continue;
            }
            if (screen.field != null) {
                AccessibilityNodeInfo field = screen.field;
                if (!field.refresh() || !field.isVisibleToUser()) continue;
                if (field.getText() != null && field.getText().length() != 0 && email != null) return "occupied";
                if (email == null) {
                    Rect area = new Rect(), window = new Rect();
                    root.getBoundsInScreen(window);
                    field.getBoundsInScreen(area);
                    if (window.isEmpty() || area.isEmpty() || !window.contains(area)) return "unavailable";
                    return "ready " + area.left + " " + area.top + " " + area.right + " " + area.bottom
                        + " " + window.right + " " + window.bottom;
                }
                if (!field.isFocused()) {
                    if (!"auto".equals(mode)) { SystemClock.sleep(80); continue; }
                    if (!field.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                    SystemClock.sleep(150);
                    if (!field.refresh() || !field.isFocused()) return "unavailable";
                }
                if (!setText(field, email).equals("ok")) return "unavailable";
                if ("auto".equals(mode) && screen.next != null && screen.next.refresh()
                        && screen.next.isVisibleToUser()
                        && screen.next.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "auto";
                return "filled";
            }
            if (email != null && !"auto".equals(mode)) return "other";
            AccessibilityNodeInfo nextNode = null;
            if (screen.intro && !closed) { nextNode = screen.close; closed = nextNode != null; }
            else if (screen.drawer && !selected && screen.login != null) { nextNode = screen.login; selected = true; }
            else if (!screen.intro && !screen.drawer && !selected && !opened && screen.more != null) { nextNode = screen.more; opened = true; }
            else if (screen.drawer && screen.login == null && screen.close != null && !selected) return "menu";
            if (nextNode != null) {
                if (nextNode.refresh() && nextNode.isVisibleToUser()) {
                    if (!nextNode.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                    SystemClock.sleep(240);
                } else SystemClock.sleep(120);
            } else SystemClock.sleep(120);
        } while (SystemClock.uptimeMillis() < until);
        if (!DEFAULT_APP.equals(app) && selected) return "auto";
        return "unavailable";
    }
}
