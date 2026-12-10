<!--
  Shortcuts' "Suggested for You": routines Gemini noticed in the timeline (shortcut-patterns.svelte.ts),
  rendered by the shared ListSuggest (the same rows Automations uses). Make Shortcut drafts it and opens
  the editor; Make Automation opens Automations prefilled (?ai=<prompt>); × never suggests it again
  (with Undo). One row shows at first; "More Suggestions" reveals the rest.
-->
<script lang="ts">
  import { toast } from '$lib/core/toast.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import ListSuggest, { type SuggestItem } from './ListSuggest.svelte';
  import { automationPrompt, evidence, patterns, type Pattern } from './shortcut-patterns.svelte.js';

  interface Props {
    items: Pattern[];
    /** still reading the timeline / waiting for Gemini */
    loading?: boolean;
    /** Make Shortcut: the page drafts it and opens the editor; resolve when the editor is open */
    onshortcut: (p: Pattern) => Promise<void> | void;
    max?: number;
    /** the routines were described by Gemini (else they're the local fallback) */
    ai?: boolean;
  }
  let { items, loading = false, onshortcut, max = 3, ai = true }: Props = $props();

  const shown = $derived(items.filter((p) => !patterns.dismissed.includes(p.key)).slice(0, max));
  const rows = $derived(
    shown.map((p): SuggestItem => ({ key: p.key, title: p.title, why: p.summary, evidence: evidence(p), when: p.when, icon: p.icon, color: p.color })),
  );
  const find = (s: SuggestItem) => shown.find((p) => p.key === s.key);

  function dismiss(s: SuggestItem) {
    patterns.dismiss(s.key);
    toast.undo(`Won’t suggest “${s.title}” again`, () => patterns.undismiss(s.key), { icon: 'eye-off', duration: 5000 });
  }
</script>

<ListSuggest
  items={rows}
  loading={loading && !items.length}
  primary="shortcut"
  {ai}
  onshortcut={(s) => {
    const p = find(s);
    return p ? onshortcut(p) : undefined;
  }}
  onautomation={(s) => {
    const p = find(s);
    if (p) nav.push('automations', { ai: automationPrompt(p) });
  }}
  ondismiss={dismiss}
/>
