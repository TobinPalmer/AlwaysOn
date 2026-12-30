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


def logout(nodes):
    tap(find(nodes, "logout"))
    dialog = screen()
    if find(dialog, text="Are you sure you want to log out?") is None:
        raise ScreenError("Coffee Bean did not ask to log out.")
    tap(find(dialog, text="Yes"))
    time.sleep(2)
    welcome = wait_for("logIn")
    if find(welcome, "logIn") is None:
        raise ScreenError("Sign-out was not confirmed. No credentials were entered.")
    return welcome


def launch():
    adb("shell", "am", "start", "-S", "-n", PACKAGE + "/com.coffeebean.apps.CoffeeBean.Views.Splash.SplashActivity")
    time.sleep(3)
    return screen()


def settings(nodes):
    tap(find(nodes, desc="More"))
    tap(find(screen(), "account_settings"))
    return screen()


def sign_out():
    nodes = launch()
    if find(nodes, "logIn") is None:
        logout(settings(nodes))
    return {"signedOut": True}


def login(account, switching=False):
    nodes = launch()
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
    nodes = settings(nodes)
    if find(nodes, "emailAddress", account["email"]) is None:
        current = find(nodes, "emailAddress")
        if switching or current is None or "@" not in current.get("text", ""):
            raise ScreenError("Could not confirm the active Coffee Bean account.")
        logout(nodes)
        return login(account, switching=True)
    adb("shell", "input", "keyevent", "BACK")
    tap(find(screen(), desc="Home"))
    return {"reward": result}


def add_regular(expected=None):
    nodes = screen()
    product = find(nodes, "productName")
    if (product is None or find(nodes, "mediumButton", "Regular") is None or
            (expected and product.get("text").casefold() != expected.casefold())):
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


def value(nodes, key):
    n = find(nodes, key)
    return n.get("text", "").strip() if n is not None else ""


def matches_store(address, store):
    def normalize(s):
        return re.sub(r"[^a-z0-9]", "", s.lower())
    street = normalize(store["street"])
    return bool(street and store["zip"] and address and
                normalize(address.splitlines()[0]) == street and
                store["zip"][:5] in address)


def swipe(nodes, down=False, cart=False):
    root = find(nodes, "scrollView") if cart else nodes[0]
    if root is None:
        raise ScreenError("No scrollable menu.")
    l, t, r, b = map(int, re.findall(r"\d+", root.get("bounds")))
    x = str((l+r)//2)
    start, end = (.25, .89) if down else (.81, .29)
    adb("shell", "input", "swipe", x, str(t+int((b-t)*start)), x, str(t+int((b-t)*end)), "490")
    time.sleep(.6)
    return screen()


# Only navigate drink category tiles, never featured food or promotional cards.
GROUPS = ("The Barista Edit", "The Perfect Americano", "Espresso", "Iced Espresso", "Iced Coffee", "Brewed Coffee",
          "Cold Brew Coffee", "Cold Brew Tea", "Coffee Based", "Kid Friendly",
          "Tea Based", "Hot Tea", "Iced Tea", "Hot Tea Latte", "Iced Tea Latte", "Cocoas")


def categories(nodes):
    return [name for name in GROUPS if find(nodes, "productName", name) is not None]


def drinks(nodes, category, choices):
    if not category or find(nodes, "title", category) is None:
        raise ScreenError("Coffee Bean did not open that drink category.")
    names = [n.get("text").strip() for n in nodes if find([n], "productName") is not None]
    if not names:
        raise ScreenError("No drinks visible in this category.")
    return {"drinks": names, "category": category, "categories": choices}


def browse(nodes, category=""):
    if find(nodes, "title", "Checkout") is not None:
        tap(find(nodes, "addItemButton"))
        nodes = screen()
    elif find(nodes, desc="Navigate up") is not None and find(nodes, "productName") is not None:
        tap(find(nodes, desc="Navigate up"))
        nodes = screen()
    if find(nodes, text="Menu") is None:
        raise ScreenError("Log in again to open the store menu.")
    if category and category not in GROUPS:
        raise ScreenError("Unknown drink category.")
    target = category or "Iced Espresso"
    for _ in range(5):
        choices = categories(nodes)
        if target in choices:
            break
        if target == "Brewed Coffee" and "Iced Coffee" in choices:
            row = find(nodes, "productName", "Iced Coffee")
            l, t, r, b = map(int, re.findall(r"\d+", row.get("bounds")))
            y = str((t+b)//2)
            adb("shell", "input", "swipe", str(r-32), y, "50", y, "460")
            nodes = screen()
            continue
        reverse = bool(choices and GROUPS.index(target) < GROUPS.index(choices[0]))
        nodes = swipe(nodes, down=reverse)
    choices = categories(nodes)
    if not choices or (category and category not in choices):
        raise ScreenError("The selected category is unavailable at this store.")
    category = target if target in choices else choices[0]
    tap(find(nodes, "productName", category))
    return drinks(wait_for("title"), category, choices)


def menu(store):
    def selected(nodes):
        if store.get("drink") and find(nodes, "checkoutButton") is not None:
            raise ScreenError("An existing cart needs review before starting another order.")
        return browse(nodes, store.get("category", ""))
    nodes = screen()
    if find(nodes, "store_search_bar") is None:
        tap(find(nodes, desc="Order"))
        nodes = screen()
        if find(nodes, "orderPickupButton") is not None:
            tap(find(nodes, "orderPickupButton"))
            nodes = screen()
        if find(nodes, "store_search_bar") is None and find(nodes, "addressHeader") is not None:
            if matches_store(value(nodes, "address"), store) and value(nodes, "deliveryType") == "Pickup":
                return selected(nodes)
            tap(find(nodes, "addressHeader"))
            tap(find(screen(), "confirmBtn", "Change Store"))
            nodes = screen()
            if "clear your basket" in value(nodes, "message").lower():
                if not store.get("clear"):
                    return {"confirmChange": True}
                tap(find(nodes, text="Change"))
                nodes = screen()
    tap(find(nodes, "store_search_bar"))
    tap(find(screen(), "places_autocomplete_search_input"))
    field = find(screen(), "places_autocomplete_search_bar")
    postal = store["zip"][:5]
    if field is None or not re.fullmatch("[0-9]{5}", postal):
        raise ScreenError("Store search requires a five-digit ZIP code.")
    query = postal if postal == "90401" and store["street"].startswith("1312 ") else store["street"] + " " + postal
    enter(field, query)
    nodes = screen()
    prediction = find(nodes, "places_autocomplete_prediction_primary_text", postal if query == postal else "")
    tap(prediction)
    time.sleep(4)
    nodes = screen()
    # Map markers have no accessibility IDs. Verify both the preview and dialog.
    map_view = find(nodes, desc="Google Map")
    if map_view is not None:
        l, t, r, b = map(int, re.findall(r"\d+", map_view.get("bounds")))
        adb("shell", "input", "tap", str((l+r)//2), str(t+int((b-t)*.475)))
        nodes = screen()
    for key in ("storeName", "confirmBtn"):
        if not matches_store(value(nodes, "storeAddress"), store):
            raise ScreenError("The map did not match the selected address. Check the store in Debug screen.")
        tap(find(nodes, key, "Order Pickup" if key == "confirmBtn" else ""))
        nodes = screen()
    if find(nodes, "addressHeader") is None:
        nodes = wait_for("addressHeader")
    if not matches_store(value(nodes, "address"), store) or value(nodes, "deliveryType") != "Pickup":
        raise ScreenError("Could not verify pickup at the selected address.")
    return selected(nodes)


def wait_for(key):
    for _ in range(3):
        nodes = screen()
        if find(nodes, key) is not None:
            break
        time.sleep(.7)
    return nodes


def open_cart(nodes):
    if find(nodes, "checkoutButton") is None or not value(nodes, "itemCount").isdigit():
        raise ScreenError("No cart was confirmed. Check the app before adding again.")
    tap(find(nodes, "checkoutButton"))
    return wait_for("checkoutPrevalidateButton")


def summary(nodes):
    if (find(nodes, "totalLabel") is not None or find(nodes, "totalAmount") is not None
            or find(nodes, "title", "Checkout") is None or value(nodes, "deliveryTypeText") != "Pickup"
            or not value(nodes, "address") or find(nodes, "checkoutPrevalidateButton", "Checkout") is None):
        raise ScreenError("Cannot verify pickup details. Check the cart in Debug screen.")
    items = []
    for n in nodes:
        if find([n], "recommendationTitle") is not None:
            break
        if find([n], "productName") is not None:
            items.append({"name": n.get("text")})
        for key, field in (("productOptions", "size"), ("productCost", "price")):
            if items and find([n], key) is not None:
                items[-1][field] = n.get("text")
    subtotal = value(nodes, "checkoutPrevalidateSubTotalValueTextView")
    if (not items or not subtotal or find(nodes, "addItemButton") is None
            or any(not item.get("price") for item in items)):
        raise ScreenError("The full cart is not visible. Review it in Debug screen.")
    return {"items": items, "store": value(nodes, "address"), "subtotal": subtotal,
            "ready": value(nodes, "readyInTime"), "rewards": value(nodes, "rewardsCount")}


def review(nodes):
    import hashlib
    cart = summary(nodes)
    stable = [cart[k] for k in ("items", "store", "subtotal")]
    cart["review"] = hashlib.sha256(json.dumps(stable).encode()).hexdigest()
    return {"cart": cart}


def regular(data):
    nodes = screen()
    name = data["drink"]
    if not name or not data["category"] or find(nodes, "title", data["category"]) is None:
        raise ScreenError("Refresh the drink list before adding.")
    tap(find(nodes, "productName", name))
    add_regular(name)
    result = review(open_cart(wait_for("checkoutButton")))
    if not any(item["name"].casefold() == name.casefold() and "regular" in item.get("size", "").lower()
               for item in result["cart"]["items"]):
        raise ScreenError("The cart did not confirm this regular drink. Check before retrying.")
    return result


def reward_button(nodes, label):
    for card in nodes:
        if find([card], "rewardConstraintLayout") is not None and re.search(
                r"\bfree regular (?:size[d]? )?(?:drink|beverage)\b", value(card.iter(), "rewardTitle"), re.I):
            return find(card.iter(), "applyOrRemove", label)
    return None


def cart_top(nodes):
    for _ in range(3):
        if find(nodes, "title", "Checkout") is None or value(nodes, "deliveryTypeText"):
            break
        nodes = swipe(nodes, down=True, cart=True)
    return nodes


def cart_action(data, action):
    nodes = screen()
    current = review(nodes)
    if not data.get("review") or current["cart"]["review"] != data["review"]:
        raise ScreenError("The cart changed. Refresh it before continuing.")
    if action == "checkout":
        # Stop after the one user-requested Checkout tap. Never confirm payment.
        tap(find(nodes, "checkoutPrevalidateButton", "Checkout"))
        review_nodes = wait_for("totalAmount")
        result = order_total(review_nodes)
        if result["zero"]:
            result["payment"] = payment_form(review_nodes)
        return result
    for _ in range(4):
        button = reward_button(nodes, "Apply")
        if button is not None:
            break
        if find(nodes, "recommendationTitle") is not None or value(nodes, "rewardsCount") == "0":
            break
        nodes = swipe(nodes, cart=True)
    if button is None:
        raise ScreenError("No applicable free regular drink reward was found.")
    tap(button)
    time.sleep(1)
    nodes = screen()
    removed = reward_button(nodes, "Remove") is not None
    if find(nodes, "title", "Checkout") is None:
        raise ScreenError("Coffee Bean needs attention. Check Debug screen before retrying.")
    top = cart_top(nodes)
    updated = review(top)
    indicator = value(top, "appliedRewardIndicatorTitle")
    removed = removed or bool(re.search(r"free regular (?:size[d]? )?(?:drink|beverage)", indicator, re.I))
    def cents(cart):
        price = cart["subtotal"].strip().lstrip("$").replace(",", "")
        if not re.fullmatch(r"[0-9]+[.][0-9]{2}", price):
            raise ScreenError("Review the discount in the Coffee Bean app.")
        return int(price.replace(".", ""))
    if not removed and cents(updated["cart"]) >= cents(current["cart"]):
        raise ScreenError("No discount was confirmed. Check the cart before continuing.")
    updated["cart"]["applied"] = True
    return updated


def payment_screen():
    # Only return navigation labels, control IDs and state from the device.
    # Do not transfer editable field values or card labels into the agent.
    script = r"""uiautomator dump /dev/tty | sed 's/<node /\n<node /g' |
        sed -E 's/content-desc="[^"]*"/content-desc=""/g; /class="android.widget.EditText"/s/text="[^"]*"/text=""/g;
        /text="(Add a Payment Method|Add a Card|Add Card|Add New Credit\/Debit Card|Order Total|\$0\.00|Checkout|Place Order|Submit Order|Pay Now|ADD A CARD|ADD NEW CREDIT\/DEBIT CARD|PLACE ORDER|SUBMIT ORDER|CHECKOUT|PAY NOW)"/!s/text="[^"]*"/text=""/g'"""
    raw = adb("exec-out", "sh", "-c", script)
    if b"</hierarchy>" not in raw:
        raise ScreenError("Payment screen unavailable.")
    return list(ET.fromstring(raw.split(b"</hierarchy>")[0] + b"</hierarchy>").iter("node"))


def payment_state(nodes):
    if find(nodes, "cardNumber") is not None or find(nodes, "addCardButton") is not None:
        return "entry"
    if find(nodes, "totalAmount", "$0.00") is None or find(nodes, "totalLabel", "Order Total") is None:
        return "unknown"
    if find(nodes, "addPaymentToOrder", "Add a Payment Method") is not None:
        return "required"
    for n in nodes:
        if n.get("package") != PACKAGE or n.get("enabled") != "true" or n.get("clickable") != "true":
            continue
        if n.get("resource-id", "").endswith("/checkoutPrevalidateButton"):
            continue
        if n.get("text", "").lower() in ("place order", "submit order", "checkout", "pay now"):
            return "ready"
    return "unknown"


def payment_form(nodes):
    # Only advance from the verified zero-dollar review. The merchant owns all
    # card fields, saving preferences, the Add Card action and final checkout.
    if payment_state(nodes) != "required":
        return payment_state(nodes)
    # Select a card that is already saved in the merchant account. Masked card
    # rows are safe to select, while card number, expiry, CVV, and final order
    # controls remain entirely manual.
    for n in nodes:
        text = n.get("text", "")
        if re.search(r"(?:visa|mastercard|amex|discover|••••|\*{4}).*(?:\d{4})", text, re.I):
            if n.get("clickable") == "true" and n.get("enabled") == "true":
                tap(n)
                return payment_state(payment_screen())
    tap(find(nodes, "addPaymentToOrder", "Add a Payment Method"))
    for label in ("Add a Card", "Add New Credit/Debit Card"):
        nodes = payment_screen()
        if payment_state(nodes) == "entry":
            return "entry"
        target = find(nodes, text=label)
        if target is None and label == "Add a Card":
            continue
        if target is None or target.get("resource-id", "").endswith(("/addCardButton", "/title")):
            return "unknown"
        tap(target)
    return payment_state(payment_screen())


def order_total(nodes):
    if find(nodes, "totalLabel", "Order Total") is None:
        raise ScreenError("Order Total was not shown. Review the screen manually.")
    total = value(nodes, "totalAmount")
    if not re.fullmatch(r"\$[0-9]+\.[0-9]{2}", total):
        raise ScreenError("Unrecognized total. Check the app before continuing.")
    return {"checkout": True, "total": total, "zero": total == "$0.00"}


def prepare(data):
    # Background orders can only use an already signed-in account.
    nodes = payment_screen()
    if (find(nodes, "totalLabel") is not None or find(nodes, "checkoutPrevalidateButton") is not None
            or payment_state(nodes) == "entry"):
        raise ScreenError("There is already an order to review. Finish or cancel it in the app first.")
    nodes = launch()
    if find(nodes, "usernameTextView") is None:
        raise ScreenError("Sign in under Accounts before preparing a drink.")
    available = reward(nodes)["available"]
    if find(settings(nodes), "emailAddress", data["email"]) is None:
        raise ScreenError("Choose the signed-in account or log in from Accounts first.")
    adb("shell", "input", "keyevent", "BACK")
    tap(find(screen(), desc="Home"))
    if not available:
        raise ScreenError("No free regular drink was confirmed on this account.")
    selection = menu(data)
    if selection.get("confirmChange"):
        raise ScreenError("Changing stores would clear your existing basket.")
    seen = []
    for _ in range(18):
        names = selection["drinks"]
        previous = len(seen)
        seen.extend(n for n in names if n not in seen)
        if data["drink"] in names:
            break
        if len(seen) == previous:
            break
        selection = drinks(swipe(screen()), data["category"], [])
    if data["drink"] not in selection["drinks"]:
        raise ScreenError("This drink was not found at your store.")
    cart = regular(data)["cart"]
    if len(cart["items"]) != 1:
        raise ScreenError("Extra items in the cart. Check the app.")
    applied = cart_action(cart, "apply")["cart"]
    result = cart_action(applied, "checkout")
    result.update(cart=applied, seen=seen)
    return result


if __name__ == "__main__":
    binary, serial, action = sys.argv[1:]
    data = json.load(sys.stdin)
    try:
        if action == "payment":
            result = {"payment": payment_state(payment_screen())}
        elif action == "prepare":
            result = prepare(data)
        elif action == "connect":
            result = login(data)
        elif action == "logout":
            result = sign_out()
        elif action == "menu":
            result = menu(data)
        elif action == "regular":
            result = regular(data)
        elif action == "browse":
            result = browse(screen(), data["category"])
        elif action == "more":
            nodes = screen()
            if not data["category"] or find(nodes, "title", data["category"]) is None:
                raise ScreenError("Reopen the drink list.")
            result = drinks(swipe(nodes), data["category"], [])
        elif action == "cart":
            nodes = screen()
            if find(nodes, desc="Navigate up") is not None:
                tap(find(nodes, desc="Navigate up"))
                nodes = screen()
            result = review(cart_top(nodes) if find(nodes, "title", "Checkout") is not None else open_cart(nodes))
        elif action in ("apply", "checkout"):
            result = cart_action(data, action)
        print(json.dumps(result))
    except ScreenError as exc:
        print(json.dumps({"error": str(exc)}))
