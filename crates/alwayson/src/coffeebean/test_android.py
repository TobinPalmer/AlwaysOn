"""Run with python3 -B -m unittest discover -s crates/alwayson/src/coffeebean."""
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

import android


def node(key, text="", **attrs):
    return ET.Element("node", {"package": android.PACKAGE,
                               "resource-id": android.PACKAGE + ":id/" + key,
                               "text": text, **attrs})


class CoffeeBeanTest(unittest.TestCase):
    def test_redeemable_reward(self):
        card = node("rewardCardView")
        card.extend([node("rewardTitle", "Enjoy a Free Regular Size Drink"),
                     node("rewardDescription", "Expires tomorrow"),
                     node("rewardRedeemButton", "REDEEM")])
        self.assertEqual(android.reward([card]), {"available": True, "detail": "Expires tomorrow"})
        card[2].set("text", "Details")
        self.assertIsNone(android.reward([card])["available"])
        self.assertFalse(android.reward([node("challengeRewardsCount", "0")])["available"])

    @patch.object(android, "tap")
    @patch.object(android, "screen")
    def test_regular_requires_confirmation(self, screen, tap):
        size = node("mediumButton", "Regular", selected="false")
        add = node("addOrUpdateProductButton", "Add To Order $6.65")
        screen.return_value = [node("productName", "Latte"), size, add]
        with self.assertRaises(android.ScreenError):
            android.add_regular()
        tap.assert_called_once_with(size)
        size.set("selected", "true")
        android.add_regular()
        tap.assert_called_with(add)
        tap.reset_mock()
        add.set("text", "Checkout")
        with self.assertRaises(android.ScreenError):
            android.add_regular()
        tap.assert_called_once_with(size)

    @patch.object(android.time, "sleep")
    @patch.object(android, "adb")
    @patch.object(android, "enter")
    @patch.object(android, "tap")
    @patch.object(android, "screen")
    def test_email_prompt(self, screen, tap, enter, adb, sleep):
        email = "example@example.org"
        screen.side_effect = [[node("logIn")],
                              [node("emailAddress", "Email"), node("password", password="true")],
                              [node("emailAddress", email), node("loginButton", "Log In")],
                              [node("message", "Please verify your email address")]]
        self.assertEqual(android.login({"email": email, "password": "example"}), {"verify": True})


    @patch.object(android.time, "sleep")
    @patch.object(android, "adb")
    @patch.object(android, "tap")
    @patch.object(android, "screen")
    def test_switch_confirms_logout_before_login(self, screen, tap, adb, sleep):
        home = [node("usernameTextView"), node("more", **{"content-desc":"More"})]
        settings = [node("account_settings")]
        old = [node("emailAddress", "old@example.org"), node("logout")]
        dialog = [node("message", "Are you sure you want to log out?"), node("yes", "YES")]
        welcome = [node("logIn")]
        screen.side_effect = [home, settings, old, dialog, welcome, welcome, []]
        with self.assertRaisesRegex(android.ScreenError, "login form"):
            android.login({"email": "new@example.org"})
        self.assertEqual([call.args[0] for call in tap.call_args_list][-3:],
                         [old[1], dialog[1], welcome[0]])

    def test_store_must_match_street_and_zip(self):
        store = {"street": "1312 Third St Promenade", "zip": "90401"}
        self.assertTrue(android.matches_store("1312 Third St Promenade\nSanta Monica, California 90401", store))
        self.assertFalse(android.matches_store("1313 Third St Promenade\n90401", store))
        self.assertFalse(android.matches_store("1312 Third St Promenade\n90001", store))

    def cart(self, amount):
        return [node("title", "Checkout"), node("deliveryTypeText", "Pickup"),
                node("address", "Third St Promenade"), node("checkoutPrevalidateButton", "Checkout"),
                node("productName", "Iced Latte"), node("productOptions", "Regular"),
                node("productCost", "$6.65"), node("addItemButton"),
                node("checkoutPrevalidateSubTotalValueTextView", amount)]

    @patch.object(android.time, "sleep")
    @patch.object(android, "tap")
    @patch.object(android, "screen")
    def test_apply_only_matching_card_and_stop(self, screen, tap, sleep):
        before = self.cart("$6.65")
        for title in ("Free Large Upgrade", "Free Regular Size Drink"):
            card = node("rewardConstraintLayout")
            card.extend([node("rewardTitle", title), node("applyOrRemove", "Apply")])
            before.append(card)
        screen.side_effect = [before, self.cart("$0.00")]
        result = android.cart_action(android.review(before)["cart"], "apply")
        self.assertTrue(result["cart"]["applied"])
        tap.assert_called_once_with(before[-1][1])

    @patch.object(android, "tap")
    @patch.object(android, "screen")
    def test_checkout_requires_unchanged_cart(self, screen, tap):
        before = self.cart("$6.65")
        total = [node("totalLabel", "Order Total"), node("totalAmount", "$0.00")] + before
        screen.side_effect = [self.cart("$7.00"), before, total, total]
        data = android.review(before)["cart"]
        with self.assertRaisesRegex(android.ScreenError, "cart changed"):
            android.cart_action(data, "checkout")
        tap.assert_not_called()
        result = android.cart_action(data, "checkout")
        self.assertTrue(result["zero"])
        with self.assertRaises(android.ScreenError):
            android.cart_action(data, "checkout")
        tap.assert_called_once_with(before[3])

    def test_final_amount_ignores_subtotal_and_tax(self):
        with self.assertRaises(android.ScreenError):
            android.order_total(self.cart("$0.00"))
        result = android.order_total([node("amount", "$0.00"), node("totalLabel", "Order Total"),
                                      node("totalAmount", "$0.50")])
        self.assertFalse(result["zero"])

    @patch.object(android, "payment_screen")
    @patch.object(android, "launch")
    def test_existing_order_is_left_untouched(self, launch, screen):
        screen.return_value = self.cart("$6.65")
        with self.assertRaisesRegex(android.ScreenError, "already an order"):
            android.prepare({})
        launch.assert_not_called()

    @patch.object(android, "payment_screen")
    @patch.object(android, "launch")
    @patch.object(android, "settings")
    @patch.object(android, "tap")
    def test_background_job_never_switches_accounts(self, tap, settings, launch, screen):
        screen.return_value = []
        launch.return_value = [node("usernameTextView")]
        settings.return_value = [node("emailAddress", "someone@example.org")]
        with self.assertRaisesRegex(android.ScreenError, "signed-in account"):
            android.prepare({"email": "another@example.org"})
        tap.assert_not_called()


    @patch.object(android, "payment_screen")
    @patch.object(android, "tap")
    def test_navigate_to_card_form_only(self, tap, screen):
        add = node("addPaymentToOrder", "Add a Payment Method")
        first = node("add", "Add a Card")
        second = node("new", "Add New Credit/Debit Card")
        form = [node("cardNumber"), node("addCardButton", "Add Card")]
        screen.side_effect = [[first], [second], form]
        nodes = [node("totalLabel", "Order Total"), node("totalAmount", "$0.00"), add]
        self.assertEqual(android.payment_form(nodes), "entry")
        self.assertEqual([c.args[0] for c in tap.call_args_list], [add, first, second])
        self.assertEqual(android.payment_form(form), "entry")
        self.assertEqual(tap.call_count, 3)

    def test_payment_state_needs_zero_and_final_control(self):
        total = [node("totalLabel", "Order Total"), node("totalAmount", "$0.00")]
        final = node("submit", "Place Order", clickable="true", enabled="true")
        prior = node("checkoutPrevalidateButton", "Checkout", clickable="true", enabled="true")
        self.assertEqual(android.payment_state(total + [prior]), "unknown")
        self.assertEqual(android.payment_state(total + [final]), "ready")
        self.assertEqual(android.payment_state(total + [final, node("cardNumber")]), "entry")
        total[1].set("text", "$0.25")
        self.assertEqual(android.payment_state(total + [final]), "unknown")

    @patch.object(android, "tap")
    @patch.object(android, "payment_screen")
    def test_payment_form_selects_saved_masked_card_without_submitting(self, payment_screen, tap):
        saved = node("savedCard", "Visa •••• 4242", clickable="true", enabled="true")
        payment_screen.return_value = [node("totalLabel", "Order Total"), node("totalAmount", "$0.00"), node("place", "Place Order", clickable="true", enabled="true"), saved]
        initial = [node("totalLabel", "Order Total"), node("totalAmount", "$0.00"), node("addPaymentToOrder", "Add a Payment Method"), saved]
        self.assertEqual(android.payment_form(initial), "ready")
        tap.assert_called_once_with(saved)


if __name__ == "__main__":
    unittest.main()
