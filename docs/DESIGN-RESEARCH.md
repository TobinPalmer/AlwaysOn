# Design skills for AI coding agents (late 2025–2026), plus a rulebook for an iOS-feeling PWA dashboard

**How I got this:** The sandbox has no network access, so curl to GitHub returned nothing. Everything below comes from web-search summaries (blog posts, skills.sh coverage, GitHub READMEs as quoted in articles). Star and install counts are as reported in those sources. Treat them as rough order of magnitude and re-check before you quote them.

## Part 1 — The top 15 skills and sources

**1. `frontend-design` (Anthropic)** — `github.com/anthropics/skills/tree/main/skills/frontend-design`. Install: `npx skills add anthropics/skills --skill frontend-design`. Reported as the #1 design skill on skills.sh, with roughly 530K–740K installs.
- Pick a bold, specific aesthetic direction before writing any code: brutalist, editorial, luxury, retro-futurist, and so on. Execute it consistently.
- **Typography:** don't use generic fonts (Inter, Arial, Roboto, system defaults). Pair a distinctive display face with a refined body face, and build hierarchy through strong contrast.
- **Colour:** commit to a cohesive palette defined in CSS variables. A dominant colour with sharp accents beats a timid, evenly spread palette. The purple-to-blue SaaS gradient on white is banned.
- **Motion:** put the effort into one well-orchestrated page load (staggered reveals with `animation-delay`) rather than scattered micro-interactions. Prefer CSS-only animation.
- **Layout:** use asymmetry, overlap, grid-breaking elements and generous negative space. Avoid the centred hero followed by three cards.
- **Backgrounds:** add atmosphere with noise or grain, gradient meshes, layered transparency, or subtle shadows instead of flat fills.

**2. UI/UX Pro Max** — `github.com/nextlevelbuilder/ui-ux-pro-max-skill`. Reported at about 154K stars, the most-starred design skill. It's a searchable database of about 60 styles, about 200 palettes and many font pairings, plus a rule set applied in priority order:
1. Accessibility (CRITICAL): text contrast ≥4.5:1, visible focus rings, ARIA labels, alt text.
2. Touch (CRITICAL): targets ≥44×44pt on iOS or 48dp on Android, with ≥8px between targets. If the visual is smaller, extend the hit area. Give feedback immediately on press.
3. Performance: WebP/AVIF images, lazy loading, no layout shift.
4. Layout: respect safe areas; keep controls away from the notch, Dynamic Island and home indicator.
5. Type and colour: lines of 65–75 characters, semantic tokens rather than raw hex, dark-mode tonal variants.
6. Animation:
   - Micro-interactions take 150–300ms; complex transitions ≤400ms and never over 500ms.
   - Animate only `transform` and `opacity`.
   - Use ease-out to enter and ease-in to exit. Exits run at about 60–70% of the entry duration.
   - Use springs for natural feedback.
   - Respect `prefers-reduced-motion`.

**3. `web-design-guidelines` / Vercel Web Interface Guidelines** — `vercel-labs/agent-skills`; the rules live in `vercel-labs/web-interface-guidelines/command.md` and at vercel.com/design/guidelines. About 127K installs. The skill is an auditor that fetches 100+ live rules and reports findings as `file:line`.
- Hit targets ≥24px for mouse and ≥44px for touch. Extend hit areas with `::before`/`::after`. Avoid dead zones between list items.
- `touch-action: manipulation` on controls to remove the double-tap-zoom delay.
- Inputs ≥16px so iOS doesn't zoom on focus. Never disable zoom (`user-scalable=no` is flagged). Never block paste.
- `:focus-visible` rings, full keyboard operability, WAI-ARIA patterns. Flags `<div onClick>` used instead of `<button>`.
- Motion:
  - Honour `prefers-reduced-motion`.
  - Animate compositor properties only, and never use `transition: all`.
  - Animations must be interruptible.
- Loading states: wait about 150–300ms before showing a spinner or skeleton, then keep it visible for at least 300–500ms so fast responses don't flicker.
- Optimistic UI with rollback or Undo. Destructive actions need a confirmation or an undo window.
- Keep state in the URL.
- `font-variant-numeric: tabular-nums` for numbers. `text-wrap: balance` on headings. Format dates and numbers with `Intl`.
- Set `color-scheme: light dark` on `<html>`, and set `<meta name="theme-color">` to match the page background.

**4. Emil Kowalski's design-engineering / animation skill** — based on animations.dev, emilkowal.ski, Sonner and Vaul. Very widely cited.
- **Frequency gate:**
  - Things used 100+ times a day get no animation.
  - Things used tens of times a day get reduced animation.
  - Occasional surfaces (modals, drawers, toasts) get standard motion.
  - Rare moments (onboarding, success) can carry delight.
  - Never animate keyboard-initiated actions.
- **Easing:**
  - Never use `ease-in` for UI.
  - Strong ease-out: `cubic-bezier(0.23, 1, 0.32, 1)`.
  - Strong ease-in-out for on-screen movement: `cubic-bezier(0.77, 0, 0.175, 1)`.
  - iOS-style drawer: `cubic-bezier(0.32, 0.72, 0, 1)`.
  - The built-in CSS easings feel weak.
- **Durations:**
  - Button press 100–160ms; tooltips 125–200ms; dropdowns and popovers 150–250ms; modals and drawers 200–500ms.
  - Default to under 300ms. The system response should be about 200ms ease-out.
  - Make press and release asymmetric: a slow deliberate press (e.g. hold-to-confirm, ~2s linear) with a fast release.
- **Scale:** never scale from 0. Enter from `scale(0.95)` with `opacity: 0`. Press state is `scale(0.97)`.
- **Springs:** bounce 0.1–0.3. Springs keep their velocity when interrupted. Use them for drag and gestures.
- **Drawers:** content, height and crossfade share one timing family. Dismiss in the direction the drawer came from. Small floating sheets take about 200ms; full-width sheets can take longer.
- Set transform-origin to the trigger for popovers.

**5. Impeccable (Paul Bakaus)** — impeccable.style, `npx impeccable install`. Reported at 100K+ stars. It's a superset of frontend-design with about 23 commands: `shape`, `critique`, `audit`, `polish`, `bolder`, `quieter`, `distill`, `harden`, `animate`, `colorize`, `typeset`, `layout`, `adapt`, `delight`. It also ships `npx impeccable detect`, a deterministic anti-pattern linter.
- Use OKLCH colour.
- Tint neutrals with a little of the brand hue; never use pure #000 or #fff greys.
- Ban "reflex fonts" (Inter, Roboto and the like).
- Bans gradient text, coloured side-stripe borders on cards, nested cards, grey text on coloured backgrounds, and low-contrast states.
- Keep a project `DESIGN.md` and `PRODUCT.md` as context.

**6. Taste Skill (Leon Lin, `Leonxlnx/taste-skill`)** — tasteskill.dev, `/design-taste-frontend`.
- Built from a curated study of award-winning sites.
- A script (`draw.mjs`) randomly deals a visual direction, hero, type system and palette, so outputs aren't all the same average design.
- Use real assets, not grey placeholders or emoji icons.
- Inspect the result in a browser before finishing.

**7. Rauno Freiberg's Web Interface Guidelines** — interfaces.rauno.me, `raunofreiberg/interfaces`. This was the precursor to Vercel's list.
- Toggles take effect immediately, with no confirm step.
- Disable the submit button once submitted.
- Decorative layers get `pointer-events: none`. Control labels get `user-select: none`.
- Never change font weight on hover or selected states, because it shifts layout.
- Body text weight ≥400. Use `tabular-nums` and fluid `clamp()` type.
- Motion:
  - Micro-interactions <200ms.
  - Dialogs enter from about 0.8–0.95 scale plus a fade, never from 0. Button press scales to about 0.96, not 0.8.
  - Frequent, low-novelty actions get no animation.
  - Suppress transitions while switching theme.
  - Pause looping animations when offscreen.
- Scope hover styles with `@media (hover: hover)`.
- Inputs ≥16px. No autofocus on touch devices. Use `-webkit-tap-highlight-color: transparent` and design your own pressed state.
- Use `touch-action: none` on custom gesture surfaces.
- Large `backdrop-filter` or blur hurts scrolling. Use `will-change` sparingly.

**8. `make-interfaces-feel-better` (Jakub Krehel)** — jakub.kr, `jakubkrehel/make-interfaces-feel-better`.
- **Concentric radii:** outer radius = inner radius + padding.
- Use optical alignment rather than geometric (icons in buttons, play glyphs).
- Use layered shadows instead of borders: a tight contact shadow plus a soft ambient one, or a hairline at 8–10% opacity.
- `active:scale-[0.96]`, `text-wrap: balance`, tabular numbers.
- Contextual icon swaps (crossfade with scale and blur) and interruptible motion.

**9. ibelick `ui-skills`** — `baseline-ui`, `fixing-accessibility`, `fixing-motion-performance`.
- Use `h-dvh`, not `h-screen`. Body text ≥16px.
- No gratuitous gradients or glows.
- Accessible names on icon buttons; `aria-hidden` on decorative SVGs.
- Dialogs trap focus and return it to the trigger on close.
- Link errors with `aria-describedby` and `aria-invalid`.
- Animate compositor properties only, ≤200ms for interactions, and include a reduced-motion query.

**10. Motion official skill (`npx motion-ai`)** — the `/motion` skill plus an MCP server at mcp.motion.dev.
- Import from `motion/react`.
- Springs are defined either by `stiffness`/`damping` or by `bounce`/`duration`.
- Use `layout` and `layoutId` for FLIP-style shared-element morphs, and `AnimatePresence` for exit animations.
- Never animate `top`/`left`/`width`.

**11. shadcn/ui official skill** — `npx skills add shadcn/ui`.
- Reads `components.json` and checks the registry before hand-rolling a component.
- Use semantic tokens (`bg-background`, `text-muted-foreground`), never hard-coded hex.
- Compose forms properly.
- Builds on Radix's accessibility primitives.

**12. Apple HIG skills** — e.g. `raintree-technology/apple-hig-skills`, or the iOS/Material packs in `wshobson/agents`.
- Use semantic text styles so Dynamic Type works.
- Use semantic system colours (`systemBackground`, `secondarySystemBackground`) so dark mode works for free.
- Spacing on an 8pt grid, 16pt margins, 44pt targets.
- Standard idioms: tab bar, large titles, sheets, navigation stacks.

**13. Refactoring UI skill** — e.g. `jaywilburn/refactoring-ui-skill`.
- Create hierarchy with size, weight and colour, not borders or boxes.
- Use a fixed spacing scale (4/8px based) and never arbitrary values like 13px.
- Group by proximity.
- 2–3 font weights at most.
- Tighter line-height and tracking on large headings; looser tracking on all-caps.
- De-emphasise secondary content instead of shouting the primary.

**14. `canvas-design` (Anthropic)**
- Write a 4–6 paragraph design philosophy and name the "movement" before rendering anything.
- About 90% visual to 10% text, with deliberate negative space.
- Original compositions, no copying.

It's for static art (PNG/PDF), not UI. Its useful lesson is to decide the concept before the pixels.

**15. Others worth knowing**
- **Raphael Salaja's `userinterface-wiki`:** Fitts's law, psychology-grounded feedback, UI sound.
- **Josh Puckett's `interface-craft`:** storyboarded motion; DialKit for live-tuning parameters.
- **Together AI's `hallmark`.**

## Part 2 — Rulebook for an Apple-quality, mobile-first PWA dashboard (PC monitor / remote)

### A. Visual direction (where "anti-slop" meets "feels like iOS")
- **Where the skills disagree:** frontend-design and Impeccable ban system fonts, but an iOS feel requires SF.
  - Use `font-family: system-ui, -apple-system, "SF Pro Text", sans-serif` for UI text. Optionally add `ui-rounded` for big numbers, a nod to Apple's Fitness and Weather apps.
  - Use `ui-monospace` (SF Mono) for hostnames, PIDs and IPs.
  - This is deliberate, not a reflex default.
- Avoid the clichés: purple or indigo gradients, gradient text, glow blobs, coloured left-stripe cards, three identical feature cards, cards nested inside cards, emoji used as icons.
- **Look:** quiet surfaces and one confident accent colour. Use colour for meaning only: CPU green → amber → red, accent for active or selected. Icons are SF Symbols-style line icons (e.g. Lucide or Phosphor at 1.5–2px stroke).
- **Dark first.**
  - Base `oklch(0.16 0.005 260)`, cards `oklch(0.21 0.006 260)`, raised `oklch(0.26 …)`.
  - Neutrals tinted toward the accent hue.
  - Never pure #000 except as an optional OLED "true black" setting.
- **Light mode:** grouped background `#F2F2F7` with white cards, the iOS "inset grouped" pattern.
- **Depth:** hairline separators at 0.5–1px and 8–12% opacity, or layered shadows. In dark mode, separate layers by lightness, not shadow.

### B. Typography (iOS Dynamic Type scale, in px at the default size)
- Sizes: Large Title 34/41 bold · Title1 28/34 · Title2 22/28 · Title3 20/25 · Headline 17/22 semibold · Body 17/22 · Callout 16/21 · Subhead 15/20 · Footnote 13/18 · Caption 12/16 and 11/13.
- Use ≤3 weights: 400, 590–600, 700. Never change weight on press or select.
- Large numbers get negative tracking (−0.02 to −0.04em). Small caps or labels get +0.02 to +0.06em in uppercase Footnote.
- Every live metric uses `font-variant-numeric: tabular-nums` so digits don't jitter.
- Inputs ≥16px. `text-wrap: balance` on titles. Body line length ≤70 characters.
- Use `-webkit-text-size-adjust: 100%`.
- Consider scaling the root size with `font: -apple-system-body` on `html`, which picks up Dynamic Type on iOS.

### C. Layout and spacing
- Use a 4pt base and the scale 4, 8, 12, 16, 20, 24, 32, 44.
- Screen margins 16px (20px on wider phones), gaps between cards 12px, card padding 16px.
- **Radii:** cards 20–24px, controls 10–12px, pills 999px.
  - Nested elements follow outer = inner + padding.
  - `corner-shape: squircle` exists only in newer engines; fall back to plain `border-radius`.
- Touch targets ≥44×44px and ≥8px apart. Extend small icons with a pseudo-element.
- Primary navigation is a bottom tab bar (≤5 tabs) or a segmented control. Destructive or power actions (shutdown, kill process) go in bottom sheets, never in the corners.
- Use a bento-style grid of metric tiles: two columns on phones, with auto-fit `minmax(160px, 1fr)` on larger screens.

### D. Motion system (define once as tokens)
- **Durations:**
  - Press feedback 100–160ms.
  - Small UI (toggles, tooltips, popovers) 150–250ms.
  - Sheets and page transitions 300–450ms, never over 500ms.
  - Exits at about 65% of the entry duration.
- **Curves:**
  - `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`
  - `--ease-in-out: cubic-bezier(0.77, 0, 0.175, 1)`
  - `--ease-sheet: cubic-bezier(0.32, 0.72, 0, 1)` (iOS sheet curve)
  - Never use `ease-in` for anything entering or responding to the user.
- **Springs:**
  - SwiftUI equivalents: `.smooth` = 0.5s, bounce 0 · `.snappy` = 0.5s, bounce about 0.15 · `.bouncy` = 0.5s, bounce about 0.3 · legacy default = response 0.55, damping fraction 0.825.
  - In Motion: `{type:"spring", duration:0.45, bounce:0.15}` for UI; `{stiffness:400, damping:30}` for snappy press release; bounce ≤0.3 everywhere.
  - In plain CSS, use `linear()` springs generated by a tool such as Jake Archibald's linear() generator or Motion's spring export. Safari 17.2+ supports `linear()`.
- **Press state:**
  - Pressing: `scale(0.97)` with a slight dim, at 100ms ease-out.
  - Release: back to 1 with a spring.
  - On iOS, `:active` needs a touch listener (e.g. `document.addEventListener('touchstart', () => {}, {passive: true})`), or use pointer events and toggle a `data-pressed` attribute.
- **Enter:** `opacity 0 → 1` with `scale(0.95) → 1` or `translateY(8px) → 0`. Never scale from 0. Set transform-origin to the trigger for popovers and menus.
- **Live data:**
  - Tween number changes over about 300–600ms (Motion's `animate` or a `useSpring`).
  - Animate gauges via `stroke-dashoffset` or a `transform: scaleX` bar.
  - Sparklines shift with `transform`.
  - Throttle to 1–2Hz visually even if data arrives faster.
  - Use a crossfade, not a flash, for values going stale.
- **Frequency gate:** the dashboard's first load can stagger in (30–50ms per tile, ≤6 tiles). Everyday tab switches stay fast (≤250ms) or are instant. Celebratory motion is reserved for rare events, e.g. "PC woke up".
- **Gestures:**
  - Sheets are draggable, dismiss in the direction they came from, keep velocity on release, and snap at about 0.4 velocity or 50% distance. Vaul is a good model.
  - Every animation must be interruptible.
  - `touch-action: none` on gesture surfaces only.
- **Reduced motion:**
  - Under `@media (prefers-reduced-motion: reduce)`, replace movement and scale with short opacity fades (≤150ms), turn off parallax, looping and number tweens, and keep instant state changes.
  - Suppress all transitions while switching theme.

### E. Performant animation
- Animate only `transform`, `opacity` and (sparingly) `filter`. Never `width`, `height`, `top`, `left` or `transition: all`. List exact properties.
- Use `will-change: transform` only while an animation runs.
- Pause loops offscreen (IntersectionObserver) and when the page is hidden (`visibilitychange`).
- `backdrop-filter: blur()` for an iOS material look only on small, fixed surfaces (tab bar, sheet header). Never on large scrolling areas or many tiles. Blur radius ≤20px. Fall back to an 85–92% opaque solid.
- **View Transitions API:**
  - Same-document `document.startViewTransition()` works in Safari 18+, Chrome 111+.
  - Use it for tab and page changes and for shared elements (`view-transition-name` on a tile that expands into a detail page).
  - Customise with `::view-transition-old/new(root)` using the curves above.
  - Feature-detect and fall back to an instant change.
- Shared tile-to-detail morphs can also use Motion's `layoutId`.
- **Charts:** canvas or lightweight SVG, at most one RAF loop, and no React re-render per frame (refs or Motion values).

### F. Haptics
- **iOS has no Vibration API.** `navigator.vibrate` is undefined in Safari.
- **The trick** (iOS 17.4 / Safari 18+):
  - `<input type="checkbox" switch>` fires a system haptic tick when the user toggles it.
  - Libraries such as `web-haptics` and `ios-haptics` inject a hidden switch and its label, then call `label.click()` from JavaScript.
- **Reported patch:** several sources (rapidtoolset, il.ly, a GitHub issue) say Apple patched the programmatic version in iOS 26.4/26.5. Script-triggered `.click()` reportedly no longer fires the haptic; only a real tap on the switch or its label does. Verify on a device.
- **Robust approach:**
  1. Make every actual on/off setting a real `<input type="checkbox" switch>`, styled with `accent-color` or appearance tweaks, so it buzzes natively.
  2. For important buttons (shutdown, wake, confirm), structure the hit area as a `<label>` wrapping a visually hidden switch, so the user's own tap toggles it. Treat this as best effort.
  3. Don't promise haptics for events your code triggers on its own, such as an API success.
- **Android:**
  - `navigator.vibrate(10)` for a light tick, `15–20` for selection, `[30, 40, 30]` for success, `[50, 30, 50, 30, 80]` for warning or error.
  - Only call it inside user gestures, and gate it with a "Haptics" setting.
- **Pair haptics with visuals:** a haptic always accompanies a visual state change, never replaces one. Respect the user's haptics toggle.

### G. iOS standalone PWA checklist
- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`. No `user-scalable=no`.
- **Safe areas:**
  - Pad the header with `env(safe-area-inset-top)`.
  - Tab bar height = 49px + `env(safe-area-inset-bottom)`.
  - Add left and right insets for landscape.
  - Use `max(16px, env(safe-area-inset-left))` for margins.
- **Height:** root `min-height: 100dvh`; avoid `height: 100%` chains. Stacking `black-translucent` with an `html, body {height: 100%}` chain reportedly causes a bottom "chin gap".
- **Status bar:** `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">` paints under the status bar (requires top-inset padding). Use `default` if you hit the gap bug.
- Also set `<meta name="apple-mobile-web-app-capable" content="yes">` (legacy), `mobile-web-app-capable`, and `<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#…">`.
- **Manifest:** `display: "standalone"`, `background_color` and `theme_color` matching the app background (avoids a white flash at launch), `id`, `start_url`, `scope`, plus 192 and 512 icons with a maskable variant.
- **Icons:** `<link rel="apple-touch-icon" href="/apple-touch-icon.png">` at 180×180, opaque, without pre-rounded corners. Splash screens come from the manifest on recent iOS; optionally add `apple-touch-startup-image` per device size. Always set the `html` background colour.
- **Overscroll and selection:**
  - `html, body { overscroll-behavior: none; }`, with scrolling inside an app container (`overflow-y: auto; overscroll-behavior: contain`).
  - `-webkit-tap-highlight-color: transparent`, `-webkit-touch-callout: none` and `user-select: none` on controls, but not on copyable values such as IPs.
- **Pull-to-refresh:** none in standalone mode. Build your own if needed, or rely on live data.
- **Storage:** an installed PWA gets fresh storage, separate from Safari. Only cookies are copied, once, at install. Handle first-run pairing or auth inside the app.
- **Lifecycle:** iOS suspends the app in the background, so reconnect WebSockets on `visibilitychange` or `pageshow`. Web Push needs iOS 16.4+ and a home-screen install.

### H. Interaction and accessibility details
- **Optimistic toggles:**
  - Flip immediately, roll back with a toast if the call fails.
  - Toasts get an Undo window of about 5s.
  - Destructive actions (shutdown, restart, kill) need hold-to-confirm (~1.2–2s linear fill, fast release) or a confirmation sheet.
- **Skeletons and loading:** delay skeletons ~200ms and show them for at least ~400ms. Show connection state (live, reconnecting, offline) in a small pill, not a modal.
- **Contrast:** text ≥4.5:1; large text and UI glyphs ≥3:1. Don't rely on colour alone; pair red/amber/green with an icon or label.
- Real `<button>`s, `aria-label` on icon buttons, `:focus-visible` rings (2px accent, 2px offset), sheets that trap focus and return it on close.
- Hover effects only under `@media (hover: hover) and (pointer: fine)`.

### I. Restrained, Apple-like customisation (few knobs)
Offer about five settings in one inset-grouped Settings page:
- **Appearance:** System, Light, Dark.
- **Accent:** about 6–8 curated swatches defined in OKLCH, with equal lightness and chroma so every one passes contrast. No free colour picker.
- **Tile density:** Comfortable or Compact.
- **Reorder and hide tiles:** an edit mode with jiggle, or drag-to-reorder with spring layout animation.
- **Haptics:** on/off. "Reduce motion" follows the OS setting, with an optional app override.

Store settings in localStorage. Apply them before first paint with an inline script that sets the `data-theme` and `data-accent` attributes and `theme-color`, so there's no flash.

**Caveats:** the star and install counts and the iOS 26.4/26.5 haptics patch come from secondary sources that I couldn't open directly. The iOS type scale, SwiftUI spring presets and Safari version support are from general knowledge plus the search summaries.
