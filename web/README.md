# AlwaysOn — phone web app

Svelte 5 (runes) + Vite + TypeScript PWA. No UI framework, no runtime deps. Design rules live in
[`docs/DESIGN-RESEARCH.md`](../docs/DESIGN-RESEARCH.md) — read it before touching pixels. API shapes:
[`docs/API.md`](../docs/API.md) and `src/lib/types/*.ts`.

```sh
pnpm install
pnpm dev            # http://localhost:5173 — proxies /api to AO_AGENT (default http://localhost:7777)
pnpm dev  → open /?mock=1          # full fake PC, no agent needed
pnpm check          # svelte-check (must stay at 0 errors, 0 warnings)
pnpm build          # → dist/ (served by the agent)
pnpm shots          # build + screenshot every key route, dark + light → web/shots/
```

## Layout

```
src/
  main.ts, App.svelte     boot: pick transport (real or mock) → session → tab shell or Pair screen
  app.css                 design tokens (colour, type, spacing, radii, motion) + resets
  sw.js                   service worker template (precache list injected at build)
  lib/
    core/                 non-visual logic (import from anywhere)
      api.ts              fetch wrapper: api.get/post/put/patch/del(path, body?, {query, signal}); ApiError
      transport.ts        the seam between app and network (real fetch/WebSocket, or the mock)
      session.svelte.ts   pairing + token + /info: session.state, session.info, caps.has('miner')
      live.svelte.ts      one WebSocket, topic subscriptions: topic<T>('system.stats').value / .stale
      actions.ts          runAction(id, args), optimistic({apply, rollback, run}), coalesce(fn)
      ai.ts               ask() SSE stream, command(), runProposed(), briefing()
      sse.ts              POST-body SSE reader (async generator)
      haptics.ts          haptic(kind) — Vibration API + iOS <input switch> trick
      settings.svelte.ts  persisted UI prefs (appearance, accent, density, motion, haptics, widgets)
      overlays.svelte.ts  global overlays (command bar)
      toast.svelte.ts     toast.success/error/warning/show(msg, {action: {label, run}}) incl. undo
      motion.ts           spring(), VelocityTracker, rubber(), actions: pressable, longpress, portal
      format.ts           num, pct, bytes, rate, temp, duration, ago, money…
    router/
      routes.ts           ★ THE route table (tabs, More index, placeholders)
      router.svelte.ts    per-tab stacks, push/pop/replace, hash URLs, swipe-back state
    ui/                   component library (below)
    mock/                 ?mock=1 fake PC: sim.ts (live topics) + index.ts (REST routes, actions, SSE)
    types/                API types. core.ts = frontend-owned; others are written by backend agents
  pages/                  one file per route (lazy-loaded chunks)
  widgets/                Home widgets + registry (index.ts)
```

**Data flow.** Pages read live state from `topic()` (WebSocket topics, cached and replayed on
reconnect; `.stale` turns true when the socket drops) and call REST through `api` / `runAction`.
Every network call goes through `transport()`, which is what lets `?mock=1` swap in a fully
simulated PC without any page knowing.

**Initial bundle.** Shell JS ≈ 52 KB gz (budget ~80 KB); CSS is inlined into `index.html`. Every page
and the mock layer are separate chunks. Keep heavy things (charts, markdown, big data) inside pages.

## Adding a page (page agents: this is all you do)

1. Create `src/pages/Processes.svelte`:

   ```svelte
   <script lang="ts">
     import Page from '$lib/ui/Page.svelte';
     import ListGroup from '$lib/ui/ListGroup.svelte';
     import ListRow from '$lib/ui/ListRow.svelte';
     import { topic } from '$lib/core/live.svelte';
     import type { PageProps } from '$lib/router/routes';
     let { params }: PageProps = $props();          // query params, e.g. #/processes?pid=42
     const procs = topic<ProcessList>('processes');
   </script>

   <Page title="Processes" onrefresh={reload}>
     <ListGroup header="Top CPU"> … </ListGroup>
   </Page>
   ```

2. In `src/lib/router/routes.ts`, find the existing entry (most features already have one rendering
   a placeholder) and add `load`:

   ```ts
   { path: 'processes', title: 'Processes', icon: 'activity', group: 'monitor', cap: 'processes',
     summary: 'Top apps by CPU and memory', load: () => import('$pages/Processes.svelte') },
   ```

   `group` lists it in More, `cap` hides it when the PC lacks the capability, `tab` makes it a tab
   root. Sub-pages use nested paths (`miner/pool`) and `homeTab`.

3. Navigate with `nav.push('processes', { pid: '42' })` (from `$lib/router/router.svelte`),
   `<ListRow to="processes">`, `<Card to=…>`, or a plain `href="#/processes?pid=42"`. Back, swipe-back,
   large-title collapse and tab-bar re-tap scroll-to-top are automatic inside `<Page>`.

4. Add mock data for every endpoint/topic you use (below), then `pnpm shots processes`.

Rules: always wrap in `<Page>`; use tokens, never raw colours/sizes; `ListGroup`/`Card` are the only
containers (no cards in cards); toggles are optimistic with rollback; destructive actions use
`HoldButton` or a confirm `Sheet`; loading uses `Skeleton` (it waits 200 ms before showing).

## Adding a Home widget

Create `src/widgets/Thing.svelte` (render one `<Card>`; half-width widgets must fit a square), then
register it in `src/widgets/index.ts`:

```ts
{ id: 'thing', title: 'Thing', icon: 'star', size: 'half', cap: 'thing', component: Thing },
```

Users add/remove/reorder widgets in Home's edit mode (long-press or Edit); order persists in settings.

## Component catalog (`src/lib/ui`)

| Group | Components |
| --- | --- |
| Structure | `Page` (sticky nav bar, large title, pull-to-refresh/pull-to-ask; tab roots without `onrefresh` open the command bar on pull; `header`/`actions`/`leading` snippets), `StackView`, `Layer`, `TabBar` (long-press = command bar), `ListGroup`, `ListRow`, `Card` (`ai` = object or `true`), `Placeholder` |
| Controls | `Pressable` (base of everything tappable: press scale, haptic, long-press, keyboard, `onpointerdown/up` for hold-to-talk), `Button` (`label` shows as text without children, `to`+`params`), `Tile` (wide/square/circle Control-Center tiles), `Switch`, `Segmented`, `Slider` (block/line, vertical/horizontal, `showLabel`, `iconEnd`), `Stepper` (− value +), `HoldButton`, `SearchField`, `AIButton` |
| Overlays | `Sheet` (detents `auto`/`medium`/`large`, drag to dismiss, grouped background by default (`surface="plain"` for white), `leading`/`trailing` header snippets), `ContextMenu` (items may be `checked`), `CommandBar` (⌘ ask/command + fuzzy jump to any page/action), `ExplainSheet` (AI explain of a card, with proposal chips), `ProposalChips` (confirm AI-proposed actions; dangerous = hold), `Toaster` |
| Data | `NumberRoll` (odometer digits), `Ring`, `Sparkline`, `AreaChart` (canvas, scrubbing, `bands`), `Badge` (`dot` + text), `ConnectionPill`, `Skeleton`, `Spinner`, `EmptyState` (`action` snippet or `{label, onclick}`), `Icon` (+ `icons.ts`: ~155 line icons, 24px grid) |

Core helpers worth knowing: `$lib/core/ai` (`ask(q, ctx, signal, {onActions})`, `runProposed`),
`$lib/core/fuzzy` (`rank`, `highlight`), `$lib/core/timeline` (`getTimeline`, `normLevel`: `warn` → `warning`).
Tab-root pages receive one-shot params from `#/tab?x=y` links and `nav.push('tab', {x})`
(e.g. `nav.push('assistant', { ask: '…' })`).

Each file starts with a usage comment; props are typed (`interface Props`).

## Tokens & theming

All in `src/app.css`: OKLCH neutrals (dark-first, optional true black), one accent hue chosen in
Settings (`--accent`, `--accent-soft`, …), semantic `--good/--warn/--bad/--cool`, iOS type scale
`--fs-large … --fs-caption2`, 4-pt spacing `--sp-1…--sp-11`, radii `--r-card` (22, 18 compact) / `--r-control`
(12) / `--r-pill`, materials `--material*` (blur only on small fixed bars), motion `--spring-*` +
`--dur-*`. `settings.svelte.ts` writes `data-theme`, `data-accent`, `data-density`, `data-motion`
on `<html>`; an inline script in `index.html` applies them before first paint (no flash).
Animate only `transform`/`opacity`; reduce-motion is honoured via `:global([data-motion='reduce'])`.

## Haptics

`haptic('tick' | 'select' | 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error')`.
Android uses `navigator.vibrate`. iOS Safari has no vibration API, but toggling an
`<input type="checkbox" switch>` inside a `<label>` during a user gesture plays the system tick —
`Pressable` renders exactly that, so anything built on it (Button, Tile, ListRow…) ticks on iPhone.
Calls outside a tap (e.g. after an `await`) only vibrate on Android. Users can turn haptics off.

## Mock layer (`?mock=1`)

`/?mock=1` (sticky for the tab) replaces the transport with `src/lib/mock`. `/?mock=1&unpaired=1`
starts at the Pair screen (code `000000` fails, any other 6 digits pairs).

- `sim.ts` — a deterministic-ish simulated PC: `TOPICS` (what each live topic emits) and `CADENCE`
  (how often). Add your topic there.
- `index.ts` — `ROUTES` (`'GET /miner/history': (req) => …`), `ACTIONS` (`'power.lock': …`, mutate sim
  state so the UI reacts), and SSE responders for the assistant.
- `ext/*.ts` — per-area extensions (see `ext.ts`). Every proposal in a mock reply (JSON `actions`/
  `proposal`/`proposals`, or SSE `actions`/`done.actions` via `sse()`) is registered automatically in
  the shared store, so `/ai/actions/confirm` works for all of them.
- `computers.ts` — multi-computer: wraps the transport so a second paired computer (MacBook Pro,
  `https://macbook-pro.tail4c2e.ts.net`) and two discoverable tailnet peers answer with their own
  identity and hardware. Hooks: `#/home?computers=1` (Computers screen), `?drawer=1` (sidebar),
  `?computer=mock-macbook` (enter the Mac), `?addcomputer=1` (Add Computer), `?offline=mac`,
  `?pair=https://macbook-air.tail4c2e.ts.net` (code step). See `lib/core/computers.svelte.ts`.

Mock data must look real — plausible names, numbers that move, sensible units — because the
screenshots are graded.

## Screenshots

`pnpm shots` builds, serves `dist/` on :4174, and drives the Playwright Chromium already in
`~/.cache/ms-playwright` (see `scripts/chromium.mjs`; override with `CHROMIUM_PATH`) at iPhone 15 Pro
size (393×852 @3x, touch, iOS UA) with `?mock=1`, in dark and light. Output:
`web/shots/<route>-<theme>.png` (git-ignored).

```sh
pnpm shots processes settings/devices   # just these
pnpm shots home@760                     # scrolled 760px down
pnpm shots --theme dark --no-build      # one theme, reuse dist/
pnpm shots --dev                        # shoot the running dev server instead
```
