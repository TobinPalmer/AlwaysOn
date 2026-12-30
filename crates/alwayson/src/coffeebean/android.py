"""Drive the installed Coffee Bean app through its visible Android controls."""
import json
import re
import shlex
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

PACKAGE = "com.coffeebean.apps.production"


class ScreenError(Exception):
    pass


def adb(*args, stdin=None):
    return subprocess.run([binary, "-s", serial, *args], input=stdin,
                          capture_output=True, timeout=15, check=True).stdout


def screen():
    for _ in range(3):
        raw = adb("exec-out", "uiautomator", "dump", "/dev/tty")
        if b"</hierarchy>" in raw:
            return list(ET.fromstring(raw.split(b"</hierarchy>")[0] + b"</hierarchy>").iter("node"))
        time.sleep(.5)
    raise ScreenError("Android is still loading. Try again.")


def find(nodes, key="", text="", desc=""):
    return next((n for n in nodes if n.get("package") == PACKAGE
                 and (not key or n.get("resource-id") == PACKAGE + ":id/" + key)
                 and (not text or n.get("text", "").casefold() == text.casefold())
                 and (not desc or n.get("content-desc") == desc)), None)


def tap(n):
    if n is None or n.get("enabled") != "true":
        raise ScreenError("The expected Coffee Bean control is unavailable. Check the Android screen.")
    l, t, r, b = map(int, re.findall(r"\d+", n.get("bounds")))
    adb("shell", "input", "tap", str((l+r)//2), str((t+b)//2))
    time.sleep(.5)


def enter(n, value):
    if not value.isascii() or not value.isprintable() or "%s" in value:
        raise ScreenError("Use the Android keyboard for this value.")
    tap(n)
    # Avoid passing the saved password in the host process command line.
    adb("shell", "sh", stdin=("input text " + shlex.quote(value.replace(" ", "%s")) + "\n").encode())


def reward(nodes):
    for card in nodes:
        if find([card], "rewardCardView") is None:
            continue
        title = find(card.iter(), "rewardTitle")
        redeem = find(card.iter(), "rewardRedeemButton", "Redeem")
        if redeem is not None and title is not None and re.search(
                r"\bfree regular (?:size[d]? )?(?:drink|beverage)\b", title.get("text"), re.I):
            detail = find(card.iter(), "rewardDescription")
            return {"available": True, "detail": detail.get("text") if detail is not None else ""}
    count = find(nodes, "challengeRewardsCount")
    return {"available": False if count is not None and count.get("text") == "0" else None}


def login(account):
    adb("shell", "am", "start", "-S", "-n", PACKAGE + "/com.coffeebean.apps.CoffeeBean.Views.Splash.SplashActivity")
    time.sleep(3)
    nodes = screen()
    if find(nodes, "logIn") is not None:
        tap(find(nodes, "logIn"))
        nodes = screen()
        email, password = find(nodes, "emailAddress"), find(nodes, "password")
        if email is None or password is None or password.get("password") != "true":
            raise ScreenError("Coffee Bean login form unavailable.")
        if email.get("text") in ("", "Email"):
            enter(email, account["email"])
        elif email.get("text").lower() != account["email"].lower():
            raise ScreenError("Clear the previous email in the app first.")
        enter(password, account["password"])
        nodes = screen()
        if find(nodes, "emailAddress", account["email"]) is None:
            adb("shell", "input", "keyevent", "BACK")
            nodes = screen()
        tap(find(nodes, "loginButton", "Log In"))
        time.sleep(2)
        nodes = screen()
        if any(re.search(r"verif(?:y|ication|ied).{0,60}(?:email|account)|email.{0,60}verif", n.get("text", ""), re.I) for n in nodes):
            return {"verify": True}
    if find(nodes, "usernameTextView") is None:
        raise ScreenError("Sign-in did not reach Home. Check the Coffee Bean screen.")
    result = reward(nodes)
    tap(find(nodes, desc="More"))
    tap(find(screen(), "account_settings"))
    nodes = screen()
    if find(nodes, "emailAddress", account["email"]) is None:
        raise ScreenError("A different account is signed in. Log out in Account Settings, then reconnect.")
    adb("shell", "input", "keyevent", "BACK")
    tap(find(screen(), desc="Home"))
    return {"reward": result}


def add_regular():
    nodes = screen()
    product = find(nodes, "productName")
    if product is None or find(nodes, "mediumButton", "Regular") is None:
        raise ScreenError("Open a drink with a visible Regular size first.")
    tap(find(nodes, "mediumButton", "Regular"))
    nodes = screen()
    size = find(nodes, "mediumButton", "Regular")
    add = find(nodes, "addOrUpdateProductButton")
    if (size is None or size.get("selected") != "true" or
            find(nodes, "productName", product.get("text")) is None or
            add is None or not add.get("text", "").lower().startswith("add to order")):
        raise ScreenError("Could not confirm Regular and Add to Order. Check the drink options.")
    tap(add)
    return {"message": "Check the cart for your regular " + product.get("text") + "."}


def menu(store):
    tap(find(screen(), desc="Order"))
    tap(find(screen(), "orderPickupButton"))
    nodes = screen()
    search = find(nodes, "store_search_bar")
    if search is None:
        return {"message": "Choose pickup in the app and confirm the store."}
    tap(search)
    tap(find(screen(), "places_autocomplete_search_input"))
    field = find(screen(), "places_autocomplete_search_bar")
    postal = store["zip"][:5]
    if field is None or not re.fullmatch("[0-9]{5}", postal):
        return {"message": "Search for your pickup store."}
    enter(field, postal)
    nodes = screen()
    prediction = find(nodes, "places_autocomplete_prediction_primary_text", postal)
    if prediction is None:
        return {"message": "Choose your city from the search results."}
    tap(prediction)
    time.sleep(4)
    nodes = screen()
    # The map marker has no accessibility ID. Only proceed past the preview
    # when the visible street address and postal code match the chosen store.
    map_view = find(nodes, desc="Google Map")
    if map_view is not None:
        l, t, r, b = map(int, re.findall(r"\d+", map_view.get("bounds")))
        adb("shell", "input", "tap", str((l+r)//2), str(t+int((b-t)*.475)))
        nodes = screen()
    for key in ("storeName", "confirmBtn"):
        address = find(nodes, "storeAddress")
        if (address is None or not store["street"] or
                address.get("text").splitlines()[0].casefold() != store["street"].casefold()
                or postal not in address.get("text")):
            return {"message": "Tap your store on the map, then choose Order Pickup."}
        tap(find(nodes, key, "Order Pickup" if key == "confirmBtn" else ""))
        nodes = screen()
    return {"message": "Open a drink, then choose Add regular."}


if __name__ == "__main__":
    binary, serial, action = sys.argv[1:]
    data = json.load(sys.stdin)
    try:
        if action == "connect":
            result = login(data)
        elif action == "menu":
            result = menu(data)
        elif action == "regular":
            result = add_regular()
        print(json.dumps(result))
    except ScreenError as exc:
        print(json.dumps({"error": str(exc)}))
