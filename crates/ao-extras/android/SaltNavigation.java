package app.alwayson.saltui;

import android.app.UiAutomation;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** Navigation and card entry. Flavor, rewards and payment review belong to the user. */
final class SaltNavigation {
    private static final String APP = "com.thanx.saltandstraw";
    private final Map<String, AccessibilityNodeInfo> buttons = new HashMap<>();
    private AccessibilityNodeInfo scroll;
    private AccessibilityNodeInfo numberField, expiryField, cvvField, zipField, saveCard;
    private boolean drawer, account, cards, locations, pickup, kinney, scoop;
    private boolean savedCardRow;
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
            if (label.contains("\u2022\u2022\u2022\u2022")) savedCardRow = true;
            if (n.isEditable()) {
                if (numberField == null && (label.contains("card number") || label.contains("credit card"))) numberField = n;
                if (expiryField == null && (label.contains("expir") || label.contains("mm/yy"))) expiryField = n;
                if (cvvField == null && (label.contains("cvv") || label.contains("cvc") || label.contains("security"))) cvvField = n;
                if (zipField == null && (label.contains("zip") || label.contains("postal"))) zipField = n;
            }
            if (n.isScrollable() && n.isEnabled() && scroll == null) scroll = n;
            if (n.isClickable() && n.isEnabled() && !n.isEditable()) {
                buttons.put(label, n);
                if (saveCard == null && (label.contains("save") || "add card".equals(label))) saveCard = n;
            }
        }
        for (int i = 0; i < n.getChildCount() && remaining > 0; i++) scan(n.getChild(i), depth + 1);
    }

    private boolean click(String key) {
        AccessibilityNodeInfo n = buttons.get(key);
        return n != null && n.refresh() && n.isEnabled() && n.isVisibleToUser() && n.isClickable()
            && n.performAction(AccessibilityNodeInfo.ACTION_CLICK);
    }

    private static boolean empty(AccessibilityNodeInfo n) {
        return n.isShowingHintText() || n.getText() == null || n.getText().length() == 0;
    }

    private static boolean setField(AccessibilityNodeInfo n, String value) {
        Bundle args = new Bundle();
        args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
        return n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
    }

    static String run(UiAutomation ui, String mode, String number, String expiry, String cvv, String zip) {
        long budget = "card".equals(mode) ? 25000 : 14500;
        boolean added = false, ordered = false;
        boolean cardOpened = false, cardFilled = false;
        int scrolls = 0, unchanged = 0;
        long until = SystemClock.uptimeMillis() + budget;
        while (SystemClock.uptimeMillis() < until) {
            SystemClock.sleep(300);
            AccessibilityNodeInfo root = ui.getRootInActiveWindow();
            if (root == null || !APP.equals(root.getPackageName())) continue;
            SaltNavigation s = new SaltNavigation();
            try { s.scan(root, 0); } catch (IllegalStateException stale) { continue; }
            if ("cards".equals(mode)) {
                if (s.drawer) {
                    if (!s.click("account") && s.buttons.containsKey("log in")) return "login_needed";
                } else if (s.cards) {
                    return "cards";
                } else if (!s.click("registered credit/debit cards")) {
                    if (s.account && s.scroll != null) s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                    else s.click("more");
                }
            } else if ("card".equals(mode)) {
                if (!cardOpened) {
                    // Reach Saved Cards first, then open the add-card form.
                    if (s.drawer) {
                        if (!s.click("account") && s.buttons.containsKey("log in")) return "login_needed";
                    } else if (s.cards) {
                        if (s.click("add a new card")) cardOpened = true;
                        else if (s.scroll != null) s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                    } else if (!s.click("registered credit/debit cards")) {
                        if (s.account && s.scroll != null) s.scroll.performAction(AccessibilityNodeInfo.ACTION_SCROLL_FORWARD);
                        else s.click("more");
                    }
                } else if (!cardFilled) {
                    if (s.numberField != null && s.expiryField != null && s.cvvField != null) {
                        if (!empty(s.numberField) || !empty(s.expiryField) || !empty(s.cvvField)
                                || (s.zipField != null && !empty(s.zipField))) return "card_occupied";
                        boolean ok = setField(s.numberField, number) && setField(s.expiryField, expiry)
                                && setField(s.cvvField, cvv);
                        if (s.zipField != null) ok &= setField(s.zipField, zip);
                        if (!ok) return "card_manual";
                        cardFilled = true;
                        if (s.saveCard == null || !s.saveCard.refresh() || !s.saveCard.isEnabled()
                                || !s.saveCard.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "card_manual";
                    }
                } else if (s.savedCardRow || (s.cards && s.numberField == null && s.expiryField == null)) {
                    // The form closed and a saved card row or the cards list is back.
                    return "card_added";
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
        if ("card".equals(mode)) return cardFilled ? "card_added_unverified" : "card_manual";
        return added ? "check_cart" : "manual";
    }
}
