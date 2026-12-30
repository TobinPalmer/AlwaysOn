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


if __name__ == "__main__":
    unittest.main()
