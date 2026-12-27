# One app for multiple computers

The web app is the shared control surface. Host the built `web/dist` at one normal URL, then add
each AlwaysOn agent from the app's **Computers** sidebar using its Tailscale HTTPS address. The app
stores the two computer records and their pairing tokens at the normal app origin. Requests and live
updates are sent to the selected computer's saved Tailscale URL, so the app can switch between a Mac
and a PC without changing the app URL.

Allow the hosted app origin in each agent's `config.toml` so the browser can make cross-origin API
requests:

```toml
[server]
allowed_origins = ["https://alwayson.example.com"]
```

Pair both computers once. On a first launch with no saved choice, AlwaysOn checks all saved
computers. One online computer opens automatically. When more than one is online, the Computers
chooser appears. A soft close records the selected computer and reopening resumes it, even when the
other computer is online. The sidebar remains available for switching and for seeing each machine's
online state, system summary, and last-seen time.
