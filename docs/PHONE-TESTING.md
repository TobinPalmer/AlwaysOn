# Phone testing and account-ordering runbook

This document is the quick reference for testing the AlwaysOn phone PWA against a local PC agent.
It also records the account-ordering API paths so a future client can use the same contracts without
reconstructing traffic from a phone capture.

## Connection checklist

The phone must reach the PC agent, not the phone's own `localhost`.

1. Put the phone and PC on the same Tailscale network.
2. Open the PC's Tailscale HTTPS URL in Safari. Use the exact hostname shown by `tailscale status`.
3. For a same-Wi-Fi test, use `http://<pc-lan-ip>:7777`. Camera and PWA installation require HTTPS.
4. Pair from the phone with the PC's six-digit code.
5. After a rebuild, reload the PWA once. A stale service worker can keep an older JavaScript bundle.

Useful checks on the PC:

```sh
tailscale status
curl -fsS http://127.0.0.1:7777/api/v1/health | jq
curl -fsS https://<pc>.<tailnet>.ts.net/api/v1/health | jq
curl -fsS https://<production-host>/build-version.txt
```

The health response has the agent version. `build-version.txt` has the web version plus unique build
metadata. The two should share the same base version after a release.

If the phone cannot connect, check these in order:

- The agent is running and port 7777 is listening.
- The phone is signed into the same Tailscale account as the PC.
- The URL is the PC hostname or LAN address, never `localhost` or `127.0.0.1` on the phone.
- The phone's paired token is still present. Re-pair if the device was revoked.
- The browser is not holding a stale service worker. Reload, then close and reopen the PWA.
- The PWA's API base is the selected PC URL. Cross-PC requests use an `Authorization: Bearer` token.

## Core API contract

The agent base is `https://<host>:7777/api/v1`. Authenticated calls use:

```http
Authorization: Bearer <device-token>
Accept: application/json
Content-Type: application/json
```

Public routes:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Agent health and version |
| POST | `/pair/request` | Request a pairing code with `{ "device": "Phone" }` |
| POST | `/pair/confirm` | Confirm `{ "code": "123456", "request_id": "...", "device": "Phone" }` |

The PWA uses `/api/v1` through the agent proxy. Do not call the vendor APIs directly from the phone.
Vendor credentials, HMAC keys, and account tokens stay in the Rust backend.

## Drinks and favorites

Coffee Bean opens on Drinks. The bundled reference menu has 184 beverages. Stars are local to this browser. Visible drink names from the APK supplement the catalog by store, with a daily refresh on login. Bottles are browse-only. Use Accounts to sign in before preparing a drink.

Enable notifications from the phone PWA. Choose a drink to start a background job on the computer. The job checks the signed-in email and existing reward, opens pickup, verifies a regular drink, applies the reward and taps the prevalidation button once. Only the actual Order Total can indicate a zero balance. Review and complete payment in the merchant app. If a cart is already open, inspect it using Open Coffee Bean. Do not restart the host while preparing an order.

The authenticated phone starts a job with `POST /coffeebean/order` using `email`, `device`, `street`, `zip`, `drink` and `category`. It reads the latest in-memory status with `GET /coffeebean/order`. Only the initiating device receives that job's status and push.

If the zero-total order needs payment, AlwaysOn navigates to the merchant card form. Enter and submit the card in Coffee Bean. The background job watches for an enabled final order control and a zero Order Total before notifying the paired phone. A form opened manually can be monitored with **Open Coffee Bean → Notify after card entry** after enabling notifications. The monitor expires after 15 minutes or after three consecutive checks outside the card form without a confirmed checkout. The notification means ready for review, not ready for pickup.

## Coffee Bean pickup in the Android app

On the computer hosting the emulator, install Python 3 and use an existing AlwaysOn Android device with the Coffee Bean app installed. The agent starts a stopped device headlessly. Use one controller at a time.

1. Choose the pickup store and open the saved account in Coffee Bean.
2. Select **Log in**. The APK checks Account Settings, logs out a different user and confirms the welcome screen before signing in. An email verification prompt triggers an inbox check and one retry. API signup signs out an active managed session before creating the account.
3. Check the reward summary and the store. Third St Promenade is the default. AlwaysOn checks the street and ZIP before opening the drink selection. Confirm any store change that would clear the previous basket.
4. Choose a drink category and use **More drinks** to scroll. Tap **+ Add** for one regular drink. Check the actual pickup store, items and subtotal. If a request times out, check **View cart** before trying again.
5. Select **Apply reward** for the free regular drink, then verify the updated subtotal. Only **Checkout** and its confirmation advance checkout. Complete any subsequent payment steps directly in Coffee Bean.
6. **Debug screen** toggles the live emulator. Manual navigation may require reloading the store.

The phone calls `POST /coffeebean/apk` with `device`, `email`, `street`, `zip` and `action`. Use `connect` to sign in and load drinks, `browse` or `more` with `category`, `regular` with `drink` and `category`, or `cart` to refresh. Both `apply` and `checkout` require the current cart's `review` value. The APK cart is separate from the legacy API basket.

## Coffee Bean account and ordering endpoints

All paths below are relative to the agent API base and require the device token.

| Method | Path | Request / result |
| --- | --- | --- |
| GET | `/coffeebean` | Accounts, saved locations, and the default Third Street Promenade location |
| GET | `/coffeebean/locations` | Approved Coffee Bean locations and Olo store references |
| POST | `/coffeebean/signup` | `{first_name,last_name,email?,password?,birthday,location_id?}` |
| GET | `/coffeebean/inbox?email=...` | Sync and list the account's saved inbox messages |
| GET | `/coffeebean/latest-email?email=...` | Return the newest message for the account |
| GET | `/coffeebean/menu?email=...&location_id=...` | Authenticates the account and returns `{location,categories}` |
| POST | `/coffeebean/cart/items` | `{email,location_id,product_id}`. Adds one item using the live Olo Regular option |
| POST | `/coffeebean/cart/coupon` | `{email,code:"free"}` applies the qualifying free regular drink reward. A vendor coupon code can also be passed |
| DELETE | `/coffeebean/accounts/{email}` | Removes the active account and preserves its private backup |

The menu response is intentionally grouped for the UI:

```json
{
  "location": { "id": 191779, "name": "..." },
  "categories": [
    {
      "name": "Espresso",
      "products": [
        { "id": 51279044, "name": "Flat White|Classic Flat White", "description": "...", "price": 6.65 }
      ]
    }
  ]
}
```

The backend fetches `/products/{product_id}/options` and selects the option whose name is `Regular`.
It does not assume a permanent option ID.

## Coffee Bean vendor flow

These are backend-only vendor paths. They are recorded here for debugging and API contract tests.

### Punchh

- `GET /api2/mobile/meta?client=<client-id>` returns the location catalog.
- `POST /api2/mobile/users?client=<client-id>` creates an account.
- `POST /api2/mobile/users/login?client=<client-id>` logs in an account.
- `POST /api2/mobile/users/send_verification_email` requests another verification email.

Punchh requests require the app client, device ID, Android user agent, and `x-pch-digest`. The digest is
an HMAC-SHA256 of the exact request path followed by the exact compact JSON body. Never copy the client
secret or HMAC key into this document or the web bundle.

### Verification inbox

In Settings → Mail provider, switch providers, reload the settings and verify a failed check leaves the previous choice intact. DuckMail is the default. Check domain discovery, creation, password login after restart, and message pagination. Confirm the phone never receives mailbox credentials. Check that saved AgentMail inboxes still use their original provider and that the Salt & Straw picker lists only available AgentMail addresses. Verify offline archive access for both providers.

The verification flow should extract a `https://www.coffeebeanrewards.com/verify/...` URL, visit it from
the backend with redirects enabled, then retry Punchh login. A 412 response from Punchh means the account
has not completed verification yet. A missing mailbox message, missing URL, or failed verification page
must produce a specific error for the user.

### Olo ordering

- `POST /v1.1/baskets/create` with `{vendorid,authtoken}` creates a basket.
- `GET /v1.1/restaurants/byref/{store-number}` maps a Coffee Bean store to Olo.
- `GET /v1.1/restaurants/{vendor-id}/menu` loads the categorized menu.
- `GET /v1.1/products/{product-id}/options` loads size choices.
- `POST /v1.1/baskets/{basket-id}/products` adds a product. The Regular size is sent as the `options` value.
- `GET /v1.1/baskets/{basket-id}/loyaltyschemes` returns the Punchh membership ID.
- `GET /v1.1/baskets/{basket-id}/loyaltyrewards/qualifying?authtoken=...&membershipid=...` finds the free regular drink reward.
- `PUT /v1.1/baskets/{basket-id}/loyaltyrewards/byref` applies `{membershipid,references:[reference]}`.
- `PUT /v1.1/baskets/{basket-id}/coupon` applies a normal vendor coupon code.

Always stop at the basket. AlwaysOn does not submit checkout or payment.

## Salt & Straw endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/saltstraw` | Accounts, reward, and pickup location |
| POST | `/saltstraw/signup` | Create an account and mailbox |
| GET | `/saltstraw/inbox?email=...` | Sync and list inbox messages |
| GET | `/saltstraw/menu` | Live Abbot Kinney pickup menu and modifier groups |
| POST | `/saltstraw/cart/items` | Add one validated scoop to an existing pending Thanx cart |
| DELETE | `/saltstraw/accounts/{email}` | Remove the active account with private backup retained |

Salt & Straw also stops at the cart. Review the cart and complete payment in Thanx.

## Release verification

From macOS, production releases use:

```sh
scripts/release-all.sh <version>
```

The script checks the web app, runs Rust tests, builds Vercel output, builds and restarts the local
macOS agent, pushes `main` and a version tag, waits for the Windows workflow, deploys the prebuilt web
output to Vercel, and compares production `build-version.txt` with the built version.

After a release, verify all three values manually:

```sh
curl -fsS http://127.0.0.1:7777/api/v1/health | jq -r .version
curl -fsS https://<production-host>/build-version.txt
git describe --tags --abbrev=0
```

Do not commit credentials, bearer tokens, mailbox passwords, generated evidence files, or MITM captures.
