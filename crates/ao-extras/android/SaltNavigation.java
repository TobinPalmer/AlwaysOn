package app.alwayson.saltui;

import android.app.UiAutomation;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Navigation only. Card entry, flavor, rewards and payment belong to the user. */
final class SaltNavigation {
    private static final String APP = "com.thanx.saltandstraw";
    private final Map<String, AccessibilityNodeInfo> buttons = new HashMap<>();
    private AccessibilityNodeInfo scroll;
    private boolean drawer, account, cards, locations, pickup, kinney, scoop;
    private int remaining = 500;

    private void scan(AccessibilityNodeInfo n, int depth) {
        if (n == null || depth > 45 || --remaining < 0 || !APP.equals(n.getPackageName())) return;
        if (n.isVisibleToUser()) {
            String id = n.getViewIdResourceName();
            CharSequence desc = n.getContentDescription();
            String label = String.valueOf(desc == null ? n.getText() : desc).trim().toLowerCase(Locale.US);
            if ("close drawer".equals(label)) drawer = true;
            if ("account".equals(label) && !n.isClickable()) account = true;
            if ("add a new card".equals(label)) cards = true;
            if ("location-search".equals(id)) locations = true;
            if ("Button.Preferences".equals(id) && "pickup".equals(label)) pickup = true;
            if ("Button.SelectLocation".equals(id)) {
                kinney = "abbot kinney".equals(label);
                buttons.put("location", n);
            }
            if ("product-count-input".equals(id) && "single scoop quantity".equals(label)) scoop = true;
            if ("Button.Cart".equals(id)) buttons.put("cart", n);
            if (n.isScrollable() && n.isEnabled() && scroll == null) scroll = n;
            if (n.isClickable() && n.isEnabled() && !n.isEditable()) buttons.put(label, n);
        }
        for (int i = 0; i < n.getChildCount() && remaining > 0; i++) scan(n.getChild(i), depth + 1);
    }

    private boolean click(String key) {
        AccessibilityNodeInfo n = buttons.get(key);
        return n != null && n.refresh() && n.isEnabled() && n.isVisibleToUser() && n.isClickable()
            && n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    static String run(UiAutomation ui, String mode) {
        long until = SystemClock.uptimeMillis() + 14500;
        boolean added = false, ordered = false;
        int scrolls = 0, unchanged = 0;
        while (SystemClock.uptimeMillis() < until) {
            SystemClock.sleep(300);
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root == null || !APP.equals(root.getPackageName())) continue;
            SaltNavigation s = new SaltNavigation();
            try { s.scan(root, 0); } catch (IllegalStateException stale) { continue; }
            if ("cards".equals(mode)) {
                if (s.drawer) {
                    if (!s.click("account") && s.buttons.containsKey("log in")) return "login_needed";
                } else if (s.cards) return "cards";
                else if (!s.click("registered credit/debit cards")) {
                    if (s.account && s.scroll != null) s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                    else s.click("more");
                }
            } else if ("scoop".equals(mode)) {
                if (s.scoop) return "flavor";
                if (s.locations) {
                    if (!s.click("abbot kinney") && s.scroll != null)
                        s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                } else if (s.buttons.containsKey("location")) {
                    if (!s.pickup) return "choose_pickup";
                    if (!s.kinney) s.click("location");
                    else if (!s.click("single scoop")) s.click("ice cream scoops");
                } else if (!ordered) ordered = s.click("order");
            } else if ("cart".equals(mode)) {
                if (!added) {
                    // Scrolling the flavor list moves the product name off screen.
                    // Reconfirm the item before making the one cart change.
                    if (!s.scoop && s.buttons.containsKey("add to cart") && s.scroll != null && scrolls++ < 10
                            && s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD)) {
                        SystemClock.sleep(350);
                        continue;
                    }
                    if (!s.scoop || !s.click("add to cart")) return "choose_flavor";
                    added = true;
                } else if (!s.scoop && s.kinney && s.pickup && s.click("cart")) return "cart_opened";
                else if (s.scoop && s.buttons.containsKey("add to cart") && unchanged++ >= 4) return "choose_flavor";
            }
            SystemClock.sleep(400);
        }
        return added ? "check_cart" : "manual";
    }
}
