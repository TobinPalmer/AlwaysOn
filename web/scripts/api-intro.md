Each Mac or Windows PC serves its own API. In AlwaysOn select the computer, then open **Settings → API Tokens**. Copy its base URL and create a grant with the minimum scopes you need. The hosted documentation site is a reference. Send requests directly to the agent over HTTPS or loopback. The computer must be awake and reachable.

## First request

Set AO_URL to the computer's URL including /api/v1. Supply AO_TOKEN from your secret store. With a monitor grant, check the platform and capabilities before calling hardware features.

```sh
curl -fsS -H "Authorization: Bearer $AO_TOKEN" "$AO_URL/info"
```

## Terminal

The terminal scope gives full access as the agent user. Use a short duration. This example waits for output using Bash on macOS or Windows PowerShell on Windows.

```sh
curl -fsS "$AO_URL/shell/run" -H "Authorization: Bearer $AO_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"command":"whoami","confirm":true,"wait":true}'
```

With wait omitted, poll GET /shell/jobs/{id} using the returned job. Cancel with POST /shell/jobs/{id}/cancel. Revocation blocks new requests and closes live WebSockets within about a second. It does not undo work, cancel running jobs or recall downloaded data.

## Access and errors

A token is displayed once. Keep it out of URLs, logs and browser storage. Use an Authorization header even on WebSocket handshakes. Only unrestricted paired devices can create, list or revoke grants. Removing the issuing device disables its grants. Expiry is absolute, between one minute and 365 days. Timestamps are Unix milliseconds. Scope checks restrict HTTP operations. Terminal, automation, desktop, software and files can provide control of the entire computer.

Most errors have JSON fields error and code. Check 400 for validation, 401 for missing, expired or revoked credentials, 403 for a missing scope, 404 for missing resources or platform routes, 409 for conflicts, 422 for invalid input, 500 for agent failures and 501 for unsupported features. Avoid retrying side effects automatically.

## Food integrations

Use a separate scope for each service. The menu scope allows just the Salt & Straw menu. Use android for emulator management. Check saved account state before repeating a request. Insomnia SMS rentals can cost money. Cart changes do not complete checkout. Availability depends on configured accounts, upstream services and the selected computer.
