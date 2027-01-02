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
    private String firstName;
    private String lastName;
    private String birthday;
    private String mode;
    private String app;

    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        email = args.getString("email");
        password = args.getString("password");
        coupon = args.getString("coupon");
        firstName = args.getString("firstName");
        lastName = args.getString("lastName");
        birthday = args.getString("birthday");
        mode = args.getString("mode");
        app = args.getString("package");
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
            status = runShortcut(ui);
        } catch (RuntimeException ignored) {
            // A transition may invalidate the active window. Return no view text.
        }
        Bundle result = new Bundle();
        result.putString("stream", "\nAO_RESULT " + status + "\n");
        finish(0, result);
    }

    private static final class Screen {
        AccessibilityNodeInfo close, more, login, field, emailField, next, pass, submit, coupon, card, nav;
        AccessibilityNodeInfo firstNameField, lastNameField, birthdayField, advance;
        boolean intro, drawer, loginForm;
        int remaining = 500;
        final String app;
        final boolean salt;

        Screen(String app) { this.app = app; this.salt = DEFAULT_APP.equals(app); }

        void visit(AccessibilityNodeInfo node, int depth) {
            if (node == null || depth > 48 || --remaining < 0 || !app.equals(node.getPackageName())) return;
            if (node.isVisibleToUser() && node.isEnabled()) {
                String id = node.getViewIdResourceName();
                String label = String.valueOf(node.getContentDescription());
                String text = String.valueOf(node.getText());
                String combined = (label + " " + text).toLowerCase();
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
                } else {
                    if ("android.widget.EditText".equals(node.getClassName()) && node.isEditable()) {
                        if (node.isPassword()) { if (pass == null) pass = node; }
                        else {
                            if (field == null) field = node;
                            if (emailField == null && combined.contains("email")) emailField = node;
                            if (firstNameField == null && combined.contains("first")) firstNameField = node;
                            if (lastNameField == null && combined.contains("last")) lastNameField = node;
                            if (birthdayField == null && combined.contains("birth")) birthdayField = node;
                        }
                        if (card == null && combined.contains("card")) card = node;
                        if (coupon == null && (combined.contains("coupon") || combined.contains("promo"))) coupon = node;
                    }
                    if (node.isClickable()) {
                        if (submit == null
                                && (combined.contains("log in") || combined.contains("login")
                                    || combined.contains("sign in") || combined.contains("signin")
                                    || combined.contains("sign up") || combined.contains("signup")
                                    || combined.contains("create account") || combined.contains("register")
                                    || combined.contains("continue") || combined.contains("next"))) {
                            submit = node;
                        }
                        if (advance == null
                                && (combined.contains("get started") || combined.contains("skip")
                                    || combined.contains("accept") || combined.contains("agree")
                                    || combined.contains("got it") || combined.contains("let's go")
                                    || combined.contains("begin") || combined.contains("okay")
                                    || combined.contains("allow") || combined.contains("continue"))) {
                            advance = node;
                        }
                    }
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

    private String runShortcut(UiAutomation ui) {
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
            if (screen.field != null || screen.emailField != null) {
                AccessibilityNodeInfo field = screen.emailField != null ? screen.emailField : screen.field;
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
                if (password != null && screen.pass != null) {
                    AccessibilityNodeInfo pass = screen.pass;
                    if (pass.refresh() && pass.isVisibleToUser()) {
                        if (!pass.isFocused() && !pass.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                        if (!setText(pass, password).equals("ok")) return "unavailable";
                    }
                }
                // Complete a signup form by filling name and birthday when present.
                AccessibilityNodeInfo[] extras = {
                    screen.firstNameField, screen.lastNameField, screen.birthdayField
                };
                String[] extraValues = { firstName, lastName, birthday };
                for (int i = 0; i < extras.length; i++) {
                    AccessibilityNodeInfo extra = extras[i];
                    if (extra == null || extraValues[i] == null) continue;
                    if (!extra.refresh() || !extra.isVisibleToUser()) continue;
                    if (extra.getText() != null && extra.getText().length() != 0) continue;
                    if (!extra.isFocused() && !extra.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "unavailable";
                    SystemClock.sleep(80);
                    if (!extra.refresh()) return "unavailable";
                    if (!setText(extra, extraValues[i]).equals("ok")) return "unavailable";
                }
                if ("auto".equals(mode)) {
                    AccessibilityNodeInfo submit = screen.next != null ? screen.next
                            : screen.submit != null ? screen.submit : screen.advance;
                    if (submit != null && submit.refresh() && submit.isVisibleToUser()
                            && submit.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "auto";
                    return "filled";
                }
                return "filled";
            }
            if (screen.salt) {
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
            } else {
                // Generic app: actively advance through onboarding until the form appears,
                // mirroring how the Salt & Straw path drives intro -> menu -> Log In.
                AccessibilityNodeInfo go = screen.advance != null ? screen.advance : screen.submit;
                if (go != null && go.refresh() && go.isVisibleToUser()) {
                    if (go.performAction(AccessibilityNodeInfo.ACTION_CLICK)) SystemClock.sleep(280);
                } else SystemClock.sleep(120);
            }
        } while (SystemClock.uptimeMillis() < until);
        return "unavailable";
    }
}
