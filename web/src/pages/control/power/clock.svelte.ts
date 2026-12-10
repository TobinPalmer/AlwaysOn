// A 1 s clock that only runs while `active()` is true and the page is visible.
//
//   const clock = ticker(() => !!sched || !!awakeUntil);
//   const left = $derived(at - clock.now);
//
// Must be called during component init (it registers an $effect).
export function ticker(active: () => boolean, every = 1000) {
  const s = $state({ now: Date.now() });
  $effect(() => {
    if (!active()) return;
    let id: ReturnType<typeof setInterval> | undefined;
    const start = () => {
      s.now = Date.now();
      id ??= setInterval(() => (s.now = Date.now()), every);
    };
    const stop = () => {
      clearInterval(id);
      id = undefined;
    };
    const vis = () => (document.visibilityState === 'hidden' ? stop() : start());
    vis();
    document.addEventListener('visibilitychange', vis);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', vis);
    };
  });
  return s;
}
