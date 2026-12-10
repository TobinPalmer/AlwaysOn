<!--
  Illustration for "Where do I find the code?": the corner of a Windows 11 desktop with the
  AlwaysOn notification that shows the pairing code and where to find it later. Pure
  HTML/CSS/SVG (no screenshots) so it follows the theme and stays crisp.
-->
<script lang="ts">
  interface Props {
    device?: string;
    code?: string;
  }
  let { device = 'iPhone', code = '482913' }: Props = $props();
  const now = new Date();
  const time = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const date = now.toLocaleDateString([], { month: 'numeric', day: 'numeric', year: 'numeric' });
</script>

<figure class="ill" aria-label="A Windows notification from AlwaysOn showing the pairing code {code.slice(0, 3)} {code.slice(3)}">
  <div class="desk" aria-hidden="true">
    <div class="toast">
      <div class="app">
        <span class="logo">
          <svg viewBox="0 0 16 16" width="12" height="12"><circle cx="8" cy="8" r="5.2" fill="none" stroke="currentColor" stroke-width="2" /><path d="M8 1.8v4" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
        </span>
        <span>AlwaysOn</span>
        <span class="dots">···</span>
        <span class="x">✕</span>
      </div>
      <p class="tt">AlwaysOn pairing</p>
      <p class="tb">{device} wants to connect. Code: <span class="code">{code}</span></p>
    </div>
    <div class="taskbar">
      <span class="start">
        <svg viewBox="0 0 16 16" width="13" height="13"><path d="M1 1h6.5v6.5H1zM8.5 1H15v6.5H8.5zM1 8.5h6.5V15H1zM8.5 8.5H15V15H8.5z" fill="currentColor" /></svg>
      </span>
      <span class="pin"></span><span class="pin"></span><span class="pin"></span>
      <span class="spacer"></span>
      <span class="tray">
        <span class="chev">^</span>
        <svg class="sys" viewBox="0 0 24 24" width="12" height="12"><path d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" /></svg>
        <span class="clock"><span>{time}</span><span>{date}</span></span>
        <span class="bell"><svg viewBox="0 0 24 24" width="12" height="12"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 8 2.5 8h-17S6 15 6 9Z" fill="none" stroke="currentColor" stroke-width="2.2" /></svg><i></i></span>
      </span>
    </div>
  </div>
  <figcaption>
    <span class="step"><b>1</b><span>Tap <em>Ask My PC for a Code</em> — a notification with the code appears on your PC.</span></span>
    <span class="step"><b>2</b><span>Missed it? It stays in Notification Center (<kbd>Win</kbd> + <kbd>N</kbd>). Or run <code>alwayson pair</code> on the PC for a code and QR.</span></span>
  </figcaption>
</figure>

<style>
  .ill {
    margin: 0;
    display: flex;
    flex-direction: column;
    gap: var(--sp-3);
  }
  .desk {
    position: relative;
    height: 212px;
    border-radius: 14px;
    overflow: hidden;
    /* a calm Windows-like wallpaper: deep blue with a soft light bloom */
    background:
      radial-gradient(120% 90% at 85% 10%, oklch(0.62 0.13 245 / 0.9), transparent 60%),
      radial-gradient(90% 80% at 10% 100%, oklch(0.42 0.1 225), transparent 70%),
      oklch(0.3 0.07 240);
    box-shadow: 0 0 0 0.5px var(--separator);
    font-family: 'Segoe UI Variable', 'Segoe UI', var(--font-ui);
  }
  :global([data-theme='light']) .desk {
    background:
      radial-gradient(120% 90% at 85% 10%, oklch(0.88 0.06 235), transparent 60%),
      radial-gradient(90% 80% at 10% 100%, oklch(0.74 0.09 230), transparent 70%),
      oklch(0.8 0.07 238);
  }
  .toast {
    position: absolute;
    right: 10px;
    bottom: 40px;
    width: 218px;
    padding: 9px 11px 10px;
    border-radius: 8px;
    background: oklch(0.25 0.006 260 / 0.94);
    color: oklch(0.96 0 0);
    box-shadow:
      0 0 0 0.5px oklch(1 0 0 / 0.1),
      0 10px 28px oklch(0 0 0 / 0.42);
    text-align: left;
    animation: slide 700ms var(--ease-out) 200ms both;
  }
  :global([data-theme='light']) .toast {
    background: oklch(0.975 0.002 260 / 0.96);
    color: oklch(0.2 0 0);
    box-shadow:
      0 0 0 0.5px oklch(0 0 0 / 0.1),
      0 10px 28px oklch(0 0 0 / 0.2);
  }
  @keyframes slide {
    from {
      transform: translateX(30px);
      opacity: 0;
    }
  }
  .app {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 10px;
    opacity: 0.8;
  }
  .logo {
    width: 16px;
    height: 16px;
    border-radius: 4px;
    display: grid;
    place-items: center;
    background: var(--accent);
    color: var(--on-accent);
  }
  .dots {
    margin-left: auto;
    letter-spacing: 1px;
  }
  .x {
    font-size: 9px;
  }
  .tt {
    margin: 7px 0 0;
    font-size: 12px;
    font-weight: 600;
  }
  .tb {
    margin: 2px 0 0;
    font-size: 10.5px;
    line-height: 1.35;
  }
  .code {
    display: inline-block;
    margin-top: 3px;
    padding: 1px 6px;
    border-radius: 5px;
    font-family: var(--font-rounded);
    font-size: 17px;
    font-weight: 700;
    letter-spacing: 0.06em;
    font-variant-numeric: tabular-nums;
    color: inherit;
    opacity: 1;
    box-shadow: 0 0 0 2px var(--accent);
    animation: ping 1.6s var(--ease-out) 900ms 2;
  }
  @keyframes ping {
    50% {
      box-shadow:
        0 0 0 2px var(--accent),
        0 0 0 7px oklch(from var(--accent) l c h / 0.3);
    }
  }
  .taskbar {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0;
    height: 30px;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 0 8px;
    background: oklch(0.2 0.005 260 / 0.88);
    color: oklch(0.95 0 0);
    backdrop-filter: blur(10px);
  }
  :global([data-theme='light']) .taskbar {
    background: oklch(0.95 0.003 260 / 0.9);
    color: oklch(0.25 0 0);
  }
  .start {
    margin-left: 34%;
    color: oklch(0.72 0.14 240);
    display: grid;
  }
  .pin {
    width: 13px;
    height: 13px;
    border-radius: 3px;
    background: currentColor;
    opacity: 0.22;
  }
  .spacer {
    flex: 1;
  }
  .tray {
    display: flex;
    align-items: center;
    gap: 7px;
    font-size: 9px;
  }
  .chev {
    opacity: 0.6;
  }
  .bell {
    position: relative;
    display: grid;
  }
  .bell i {
    position: absolute;
    top: -2px;
    right: -3px;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--accent);
  }
  kbd,
  code {
    font-family: var(--font-mono);
    font-size: 0.88em;
    padding: 1px 5px;
    border-radius: 5px;
    background: var(--fill-3);
    color: var(--label);
  }
  .sys {
    opacity: 0.85;
  }
  .clock {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    line-height: 1.15;
  }
  figcaption {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    text-align: left;
  }
  .step {
    display: flex;
    gap: var(--sp-2);
    font-size: var(--fs-subhead);
    line-height: 1.38;
    color: var(--label-2);
  }
  .step b {
    flex: none;
    width: 20px;
    height: 20px;
    margin-top: 1px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: var(--fs-caption1);
    font-weight: var(--w-bold);
    background: var(--fill-3);
    color: var(--label);
  }
  .step em {
    font-style: normal;
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  :global([data-motion='reduce']) .toast,
  :global([data-motion='reduce']) .code {
    animation: none;
  }
  @media (prefers-reduced-motion: reduce) {
    .toast,
    .code {
      animation: none;
    }
  }
</style>
