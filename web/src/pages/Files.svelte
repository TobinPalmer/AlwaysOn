<script lang="ts" module>
  import type { FileRoots } from '$lib/types/system';
  // roots rarely change; keep them across pushed folder pages
  let rootsCache: FileRoots | null = null;
  // favourites the root page has already shown (so only newly starred ones animate in)
  let seenFavs: string[] | null = null;
  // "drive nearly full" cleanup suggestion: hidden for a week after ✕
  const HINT_KEY = 'ao.everyday.files.cleanupHint';
  const HINT_SNOOZE = 7 * 86400e3;
  const hintSnoozed = () => {
    try {
      return Date.now() - Number(localStorage.getItem(HINT_KEY) ?? 0) < HINT_SNOOZE;
    } catch {
      return false;
    }
  };
</script>

<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { FileEntry, FileList, FileRoot, FileSearchResult, UploadResult } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import type { AskContext } from '$lib/core/ai';
  import { tick, untrack } from 'svelte';
  import { getLayer } from '$lib/router/layer';
  import { api, ApiError } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte.js';
  import { nav } from '$lib/router/router.svelte.js';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte.js';
  import { bytes } from '$lib/core/format';
  import { md } from '$lib/core/md';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import Card from '$lib/ui/Card.svelte';
  import Segmented from '$lib/ui/Segmented.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import FileIcon from './everyday/FileIcon.svelte';
  import FileThumb from './everyday/FileThumb.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import QuickLook from './everyday/files/QuickLook.svelte';
  import FolderPicker from './everyday/files/FolderPicker.svelte';
  import ShareLinkSheet from './everyday/files/ShareLinkSheet.svelte';
  import CleanupSheet, { type CleanupView } from './everyday/files/CleanupSheet.svelte';
  import AiChips from './everyday/AiChips.svelte';
  import StorageSheet from './everyday/files/StorageSheet.svelte';
  import SwipeRow, { type SwipeAction } from './everyday/files/SwipeRow.svelte';
  import { BLOB_MAX, copyText, openOnPc, saveLabel, saveToPhone, shareFiles, transfer, trash } from './everyday/files/ops';
  import { filePrefs, isFav, moveFav, saveFilePrefs, toggleFav, type FileFav } from './everyday/prefs.svelte.js';
  import {
    CLEANUP_DAYS, KIND_LABEL, SORT_DESC_DEFAULT, SORT_LABEL, badName, baseName, cleanupCandidates, crumbs, kindOf, parentPath, posterable,
    sortEntries, textual, thumbable, when,
    type SortKey, type FileKind,
  } from './everyday/files';

  let { params }: PageProps = $props();

  const enabled = $derived(!caps.known || caps.has('files'));
  const aiOn = $derived(!caps.known || caps.has('ai'));
  const path = $derived(params.path ?? '');
  const mode = $derived<'root' | 'recent' | 'folder'>(path ? 'folder' : params.recent ? 'recent' : 'root');

  // ---------------------------------------------------------------- data
  let roots = $state<FileRoots | null>(rootsCache);
  let recent = $state<FileEntry[] | null>(null);
  let listing = $state<FileList | null>(null);
  let err = $state<ApiError | null>(null);
  let loading = $state(false);
  let seq = 0;

  async function loadRoots() {
    try {
      roots = rootsCache = await api.get<FileRoots>('/files/roots');
    } catch (e) {
      if (!roots) throw e;
    }
  }

  async function load(quiet = false) {
    const my = ++seq;
    if (!quiet) loading = true;
    try {
      if (mode === 'folder') {
        const [l] = await Promise.all([
          api.get<FileList>('/files/list', { query: { path, hidden: filePrefs.hidden || undefined } }),
          roots ? Promise.resolve() : loadRoots(),
        ]);
        if (my !== seq) return;
        listing = l;
      } else {
        const [r] = await Promise.all([
          api.get<{ entries: FileEntry[] }>('/files/recent', { query: { limit: mode === 'recent' ? 60 : 16 } }),
          loadRoots(),
        ]);
        if (my !== seq) return;
        recent = r.entries;
        if (mode === 'root') void loadDownloads();
      }
      err = null;
    } catch (e) {
      if (my !== seq) return;
      err = e instanceof ApiError ? e : new ApiError(0, 'network', String(e));
    } finally {
      if (my === seq) loading = false;
    }
  }

  $effect(() => {
    if (!enabled) return;
    void mode;
    void path;
    void filePrefs.hidden;
    untrack(() => {
      query = '';
      exitSelect();
    });
    void load();
  });

  // ---------------------------------------------------------------- derived
  const QUICK_GLYPH: Record<string, IconName> = {
    desktop: 'screen', downloads: 'download', documents: 'file', pictures: 'image', videos: 'play', music: 'music', home: 'user',
  };
  const quick = $derived((roots?.quick ?? []).filter((r) => r.path));
  const downloadsDir = $derived(roots?.quick.find((r) => r.id === 'downloads')?.path ?? roots?.home ?? null);
  const trimLower = (p: string) => p.replace(/[\\/]+$/, '').toLowerCase();
  const protectedPaths = $derived(new Set([...(roots?.quick ?? []), ...(roots?.drives ?? []), ...(roots?.other ?? [])].map((r) => trimLower(r.path ?? ''))));
  const isProtected = (p: string) => protectedPaths.has(trimLower(p));
  const here = $derived(listing?.path ?? path);
  const inDownloads = $derived(mode === 'folder' && !!downloadsDir && trimLower(here) === trimLower(downloadsDir));

  const trail = $derived(mode === 'folder' ? crumbs(here, roots) : []);
  const title = $derived(mode === 'root' ? 'Files' : mode === 'recent' ? 'Recent' : (trail.at(-1)?.name ?? baseName(path)));

  const sortKey = $derived<SortKey>(mode === 'recent' ? filePrefs.rsort : filePrefs.sort);
  const sortDesc = $derived(mode === 'recent' ? filePrefs.rdesc : filePrefs.desc);

  let query = $state('');
  const q = $derived(query.trim());
  const source = $derived(mode === 'folder' ? (listing?.entries ?? null) : mode === 'recent' ? recent : null);
  const shown = $derived.by(() => {
    if (!source) return null;
    const ql = q.toLowerCase();
    const list = ql ? source.filter((e) => e.name.toLowerCase().includes(ql)) : source;
    return sortEntries(list, sortKey, sortDesc, mode === 'folder');
  });
  const counts = $derived.by(() => {
    const l = source ?? [];
    const dirs = l.filter((e) => e.kind === 'dir').length;
    return { dirs, files: l.length - dirs, size: l.reduce((n, e) => n + (e.kind === 'dir' ? 0 : (e.size ?? 0)), 0) };
  });
  const cleanup = $derived(inDownloads && listing ? cleanupCandidates(listing.entries) : []);
  const cleanupSize = $derived(cleanup.reduce((n, e) => n + (e.size ?? 0), 0));

  // ---------------------------------------------------------------- root: "drive nearly full" cleanup suggestion
  const FULL_AT = 0.85;
  const DL_BIG = 10 * 1024 ** 3;
  let dlList = $state<FileEntry[] | null>(null);
  let dlDone = $state(false);
  async function loadDownloads() {
    const d = downloadsDir;
    if (!d) return void (dlDone = true);
    try {
      dlList = (await api.get<FileList>('/files/list', { query: { path: d } })).entries;
    } catch {
      // the suggestion is a nicety; drives still show without it
    } finally {
      dlDone = true;
    }
  }
  const usedFrac = (d: FileRoot) => (d.total && d.free != null ? 1 - d.free / d.total : 0);
  const onDrive = (d: FileRoot | null | undefined, p: string | null) => !!d?.path && !!p && p.toLowerCase().startsWith(d.path.toLowerCase());
  const fullest = $derived([...(roots?.drives ?? [])].filter((d) => d.path && d.total && d.kind !== 'removable').sort((a, b) => usedFrac(b) - usedFrac(a))[0] ?? null);
  const dlDrive = $derived((roots?.drives ?? []).find((d) => onDrive(d, downloadsDir)) ?? null);
  const dlSize = $derived((dlList ?? []).reduce((n, e) => n + (e.kind === 'dir' ? 0 : (e.size ?? 0)), 0));
  const dlWins = $derived(cleanupCandidates(dlList ?? []).reduce((n, e) => n + (e.size ?? 0), 0));
  let hintHidden = $state(hintSnoozed());
  const sug = $derived.by(() => {
    if (hintHidden || !dlDone || !roots) return null;
    const full = fullest && usedFrac(fullest) >= FULL_AT ? fullest : null;
    const drive = full ?? (dlSize >= DL_BIG ? dlDrive : null);
    if (!drive) return null;
    // Downloads lives on this drive: old installers + duplicates; otherwise duplicates on that drive
    const dlHere = drive.id === dlDrive?.id;
    return {
      drive,
      view: (dlHere ? 'biggest' : 'duplicates') as CleanupView,
      title: full ? `${full.name} is ${Math.round(usedFrac(full) * 100)}% full` : `Downloads is using ${bytes(dlSize, 0)}`,
      sub: dlHere && dlWins ? `${bytes(dlWins, 0)} in old installers, plus duplicate copies` : 'Duplicate copies and large files you can clear',
    };
  });
  function hideHint() {
    haptic('light');
    hintHidden = true;
    try {
      localStorage.setItem(HINT_KEY, String(Date.now()));
    } catch {
      /* private mode */
    }
  }

  // root AI shortcuts under the search field
  const ROOT_AI = [
    { label: 'What’s taking space?', question: 'What’s using the most space on my PC, and what can I clear?' },
    { label: 'Find duplicates', question: 'Find duplicate copies of files I can remove.' },
  ];
  function rootAi(p: { label: string }) {
    if (p.label === ROOT_AI[0].label) openStorage(sug?.drive ?? fullest ?? defaultDrive, true);
    else openCleanup(downloadsDir, 'duplicates', null);
  }

  // ---------------------------------------------------------------- favourites: animate a newly starred item into place
  const layer = getLayer();
  let freshFav = $state(false);
  let freshT: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    const paths = filePrefs.favs.map((f) => f.path);
    // only the visible root page diffs; when it is under a pushed folder, it catches up on return
    if (mode !== 'root' || layer?.active === false) return;
    const prev = seenFavs;
    seenFavs = paths;
    if (!prev || !paths.some((p) => !prev.includes(p))) return;
    untrack(() => {
      freshFav = true;
      clearTimeout(freshT);
      freshT = setTimeout(() => (freshFav = false), 1200);
    });
  });

  // ---------------------------------------------------------------- search (server-side, recursive)
  const scope = $derived<'folder' | 'pc'>(mode === 'root' ? 'pc' : filePrefs.scope);
  const remote = $derived(mode !== 'recent' && q.length >= 2);
  let found = $state<FileSearchResult | null>(null);
  let searching = $state(false);
  let searchErr = $state<string | null>(null);
  let sseq = 0;
  $effect(() => {
    const term = q;
    const base = scope === 'pc' ? (roots?.home ?? null) : here;
    const hidden = filePrefs.hidden;
    if (!remote || !base) {
      sseq++;
      found = null;
      searching = false;
      searchErr = null;
      return;
    }
    const my = ++sseq;
    searching = true;
    const ctl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const r = await api.get<FileSearchResult>('/files/search', { query: { path: base, q: term, hidden: hidden || undefined, limit: 100 }, signal: ctl.signal });
        if (my !== sseq) return;
        found = r;
        searchErr = null;
      } catch (e) {
        if (my !== sseq || ctl.signal.aborted) return;
        found = null;
        searchErr = e instanceof Error ? e.message : 'Search failed';
      } finally {
        if (my === sseq) searching = false;
      }
    }, 300);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  });
  function setScope(s: 'folder' | 'pc') {
    haptic('select');
    filePrefs.scope = s;
    saveFilePrefs();
  }
  /** rows to show: server results once they arrive (unsorted, best match first), else the local filter */
  const rows = $derived<FileEntry[] | null>(remote && found && found.query === q ? found.results : shown);
  const fromServer = $derived(remote && !!found && found.query === q);

  // AI search by what's inside (proposed /files/semantic)
  interface SemHit {
    entry: FileEntry;
    snippet: string;
    score: number;
    /** proposed: short "why it matched" line ("Mentions “lease” · Modified Mar 2026") */
    reason?: string;
    /** proposed: phrases to highlight in the snippet */
    matches?: string[];
    /** proposed: query words found in the file's contents (not just its name) */
    inside?: string[];
  }
  /** a query reads like a sentence (3+ words or a question): worth reading file contents and summarising */
  const isNatural = (s: string) => {
    const t = s.trim();
    return t.split(/\s+/).filter(Boolean).length >= 3 || /\?$/.test(t) || /^(what|where|which|who|when|how|why|find|show)\b/i.test(t);
  };
  const natural = $derived(isNatural(q));
  const low = (s: string) => s.toLowerCase();
  /** words this hit matched inside the file (falls back to snippet highlights the name doesn't explain) */
  const insideOf = (h: SemHit) =>
    h.inside ?? (h.matches ?? []).filter((t) => low(h.snippet).includes(low(t)) && !low(h.entry.name).includes(low(t)));
  const quoteAll = (ts: string[]) => ts.map((t) => `“${t}”`).reduce((a, t, i, all) => (i === 0 ? t : i === all.length - 1 ? `${a} and ${t}` : `${a}, ${t}`), '');
  /** "why" line under a content hit: never cite the file name under a found-by-contents heading */
  const whyOf = (h: SemHit, contentOnly: boolean) => {
    const parts = (h.reason ?? '').split(' · ').filter((p) => p && !(contentOnly && /in the name$/.test(p)));
    return parts.join(' · ') || (contentOnly ? 'Matched by what’s inside' : 'Similar topic');
  };
  const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  /** split a snippet into plain / highlighted runs (no {@html}: snippets are file contents) */
  function marks(text: string, terms: string[] | undefined) {
    const words = terms?.length ? terms : q.split(/\s+/).filter((w) => w.length >= 4);
    const ts = [...new Set(words.map((t) => t.trim()).filter((t) => t.length > 1))].sort((a, b) => b.length - a.length);
    if (!ts.length) return [{ t: text, m: false }];
    const re = new RegExp(`(${ts.map(reEsc).join('|')})`, 'gi');
    const low = new Set(ts.map((t) => t.toLowerCase()));
    return text
      .split(re)
      .filter(Boolean)
      .map((t) => ({ t, m: low.has(t.toLowerCase()) }));
  }
  interface SemResult {
    query: string;
    answer: string;
    results: SemHit[];
    indexed: number;
    elapsed_ms: number;
    /** proposed: what kinds of file the index reads ("PDFs", "Office", "text") */
    sources?: string[];
  }
  let sem = $state<SemResult | null>(null);
  let semBusy = $state(false);
  let semErr = $state<string | null>(null);
  /** the query the content search is (or was last) run for */
  let semFor = $state<string | null>(null);
  let semSeq = 0;
  $effect(() => {
    if ((semFor !== null && semFor !== q) || !q) untrack(() => ((sem = null), (semErr = null), (semBusy = false), (semFor = null), semSeq++));
  });
  // sentence-like queries read file contents on their own (once typing settles); one-word ones wait for a tap
  $effect(() => {
    const term = q;
    if (!enabled || !aiOn || mode === 'recent' || !natural || term.length < 3) return;
    const t = setTimeout(() => untrack(() => semFor !== term && void askSemantic(false)), 650);
    return () => clearTimeout(t);
  });
  const semMeta = $derived(sem ? [`${sem.indexed.toLocaleString()} files indexed`, sem.sources?.length ? sem.sources.join(', ') : ''].filter(Boolean).join(' · ') : '');
  /** name matches, by path, for de-duplicating the content results */
  const namePaths = $derived(new Set((remote ? (rows ?? []) : []).map((e) => low(e.path))));
  /** content hits on files already listed by name: shown as an "Also mentions" line on that row */
  const alsoHits = $derived(new Map((sem?.results ?? []).filter((h) => namePaths.has(low(h.entry.path)) && insideOf(h).length).map((h) => [low(h.entry.path), h])));
  const semRows = $derived((sem?.results ?? []).filter((h) => !namePaths.has(low(h.entry.path))).slice(0, 6));
  const semByContent = $derived(semRows.length > 0 && semRows.every((h) => insideOf(h).length > 0));
  async function askSemantic(manual = true) {
    if (q.length < 3 || (semBusy && semFor === q)) return;
    if (manual) haptic('light');
    const my = ++semSeq;
    semBusy = true;
    semErr = null;
    const term = q;
    semFor = term;
    try {
      const r = await api.get<SemResult>('/files/semantic', { query: { q: term, limit: 12, summary: isNatural(term) ? 1 : undefined }, timeoutMs: 30_000 });
      if (my !== semSeq) return;
      sem = { ...r, query: term };
    } catch (e) {
      if (my !== semSeq) return;
      semErr = e instanceof ApiError && e.status === 404 ? 'AI search isn’t available on this PC yet.' : e instanceof Error ? e.message : 'AI search failed';
    } finally {
      if (my === semSeq) semBusy = false;
    }
  }

  // ---------------------------------------------------------------- selection
  let selecting = $state(false);
  let picked = $state<Record<string, FileEntry>>({});
  const pickedList = $derived(Object.values(picked));
  const pickedSize = $derived(pickedList.reduce((n, e) => n + (e.kind === 'dir' ? 0 : (e.size ?? 0)), 0));
  const pickedLocked = $derived(pickedList.some((e) => isProtected(e.path)));
  const pickedHasDir = $derived(pickedList.some((e) => e.kind === 'dir'));
  function startSelect(first?: FileEntry) {
    haptic('select');
    selecting = true;
    picked = first ? { [first.path]: first } : {};
  }
  function exitSelect() {
    selecting = false;
    picked = {};
  }
  function togglePick(e: FileEntry) {
    haptic('tick');
    if (picked[e.path]) delete picked[e.path];
    else picked[e.path] = e;
  }
  const allPicked = $derived(!!rows?.length && rows.every((e) => picked[e.path]));
  function pickAll() {
    haptic('select');
    picked = allPicked ? {} : Object.fromEntries((rows ?? []).map((e) => [e.path, e]));
  }
  const subtitle = $derived.by(() => {
    if (selecting) return pickedList.length ? `${pickedList.length} selected${pickedSize ? ` · ${bytes(pickedSize)}` : ''}` : 'Select items';
    if (mode === 'root' || !source) return undefined;
    const n = source.length;
    return n === 0 ? 'Empty' : `${n} ${n === 1 ? 'item' : 'items'}`;
  });

  // summarize the selection: only text-like files can be read here; say what was skipped instead of glossing over it
  const SUM_READ_MAX = 6;
  const KIND_NOUN: Record<FileKind, [string, string]> = {
    folder: ['folder', 'folders'], image: ['image', 'images'], video: ['video', 'videos'], audio: ['audio file', 'audio files'], pdf: ['PDF', 'PDFs'],
    archive: ['archive', 'archives'], app: ['program', 'programs'], disk: ['disk image', 'disk images'], text: ['large text file', 'large text files'],
    code: ['large source file', 'large source files'], doc: ['Word document', 'Word documents'], sheet: ['spreadsheet', 'spreadsheets'],
    slide: ['presentation', 'presentations'], link: ['shortcut', 'shortcuts'], other: ['file', 'files'],
  };
  const andList = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  let sumOpen = $state(false);
  let sumNonce = $state(0);
  let sumCtx = $state<AskContext>({ topic: 'files.selection' });
  let sumN = $state(0);
  let sumRead = $state(0);
  /** "2 images and 1 video" (or "") */
  let sumSkipped = $state('');
  async function summarizeSel(list = pickedList) {
    if (!list.length) return;
    haptic('light');
    const canRead = list.filter((e) => e.kind !== 'dir' && textual(e));
    const readable = canRead.slice(0, SUM_READ_MAX);
    const counts = new Map<string, number>();
    for (const e of list) if (!canRead.includes(e)) counts.set(kindOf(e), (counts.get(kindOf(e)) ?? 0) + 1);
    const skipped = [...counts].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} ${KIND_NOUN[k as FileKind][n === 1 ? 0 : 1]}`);
    if (canRead.length > readable.length) skipped.push(`${canRead.length - readable.length} more text ${canRead.length - readable.length === 1 ? 'file' : 'files'} (reads ${SUM_READ_MAX} at most)`);
    sumN = list.length;
    sumRead = readable.length;
    sumSkipped = andList(skipped);
    sumNonce = 0;
    sumOpen = true;
    const texts = await Promise.all(
      readable.map((e) =>
        api
          .get<Response>('/files/download', { query: { path: e.path }, raw: true, headers: { Range: 'bytes=0-4095' } })
          .then((r) => r.text())
          .then((t) => t.slice(0, 4096))
          .catch(() => ''),
      ),
    );
    const text = new Map(readable.map((e, i) => [e.path, texts[i]]));
    sumCtx = {
      topic: 'files.selection',
      title: `${list.length} ${list.length === 1 ? 'item' : 'items'}`,
      data: {
        files: list.slice(0, 40).map((e) => ({ name: e.name, size: e.size, kind: e.kind === 'dir' ? 'folder' : KIND_LABEL[kindOf(e)], text: text.get(e.path) || undefined })),
        read: readable.length,
        skipped: sumSkipped || undefined,
      },
    };
    sumNonce = Date.now();
  }

  // ---------------------------------------------------------------- navigation
  function openFolder(p: string) {
    haptic('tick');
    nav.push('files', { path: p });
  }
  function tapEntry(e: FileEntry) {
    if (selecting) return togglePick(e);
    if (e.kind === 'dir') openFolder(e.path);
    else openLook(e);
  }
  function showInFolder(e: FileEntry) {
    const p = parentPath(e.path);
    if (p) openFolder(p);
  }
  let crumbEl = $state<HTMLElement>();
  $effect(() => {
    void trail.length;
    if (crumbEl) crumbEl.scrollLeft = crumbEl.scrollWidth;
  });

  // ---------------------------------------------------------------- sort / view menu
  let viewMenu = $state<ContextMenu>();
  function setSort(k: SortKey) {
    haptic('select');
    if (mode === 'recent') {
      if (filePrefs.rsort === k) filePrefs.rdesc = !filePrefs.rdesc;
      else ((filePrefs.rsort = k), (filePrefs.rdesc = SORT_DESC_DEFAULT[k]));
    } else if (filePrefs.sort === k) filePrefs.desc = !filePrefs.desc;
    else ((filePrefs.sort = k), (filePrefs.desc = SORT_DESC_DEFAULT[k]));
    saveFilePrefs();
  }
  const dirWord = (k: SortKey, desc: boolean) => (k === 'name' || k === 'kind' ? (desc ? 'Z–A' : 'A–Z') : k === 'date' ? (desc ? 'Newest' : 'Oldest') : desc ? 'Largest' : 'Smallest');
  const viewItems = $derived<MenuItem[]>([
    ...(source?.length ? [{ label: 'Select', icon: 'check-circle' as IconName, run: () => startSelect() }] : []),
    ...(['name', 'date', 'size', 'kind'] as SortKey[]).map((k) => ({
      label: sortKey === k ? `${SORT_LABEL[k]} · ${dirWord(k, sortDesc)}` : SORT_LABEL[k],
      icon: sortKey === k ? ((sortDesc ? 'arrow-down' : 'arrow-up') as IconName) : undefined,
      run: () => setSort(k),
    })),
    {
      label: filePrefs.view === 'list' ? 'View as Icons' : 'View as List',
      icon: filePrefs.view === 'list' ? 'apps' : 'text',
      run: () => ((filePrefs.view = filePrefs.view === 'list' ? 'grid' : 'list'), saveFilePrefs()),
    },
    ...(mode === 'folder'
      ? [
          { label: filePrefs.hidden ? 'Hide Hidden Files' : 'Show Hidden Files', icon: (filePrefs.hidden ? 'eye-off' : 'eye') as IconName, run: () => ((filePrefs.hidden = !filePrefs.hidden), saveFilePrefs()) },
          { label: 'New Folder', icon: 'plus' as IconName, run: () => startMkdir() },
          { label: isFav(here) ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star' as IconName, run: () => favToggle({ path: here, name: title, kind: 'dir' }) },
        ]
      : []),
  ]);

  // ---------------------------------------------------------------- upload
  let picker = $state<HTMLInputElement>();
  let uploadDir = $state<string | null>(null);
  let up = $state<{ i: number; n: number; name: string; done: number; total: number; dir: string } | null>(null);
  function pickUpload(dir: string | null) {
    if (!dir || up) return;
    uploadDir = dir;
    picker?.click();
  }
  async function onPicked() {
    const files = [...(picker?.files ?? [])];
    if (picker) picker.value = '';
    const dir = uploadDir;
    if (!files.length || !dir) return;
    const total = files.reduce((n, f) => n + f.size, 0) || 1;
    up = { i: 0, n: files.length, name: '', done: 0, total, dir };
    let ok = 0;
    let lastPath = '';
    for (const f of files) {
      up = { ...up, i: up.i + 1, name: f.name };
      try {
        const fd = new FormData();
        fd.append('file', f, f.name);
        const r = await api.post<UploadResult>('/files/upload', fd, { query: { dir }, timeoutMs: 0 });
        ok += r.uploaded.length;
        lastPath = r.uploaded[0]?.path ?? lastPath;
      } catch (e) {
        haptic('error');
        toast.error(e);
      }
      up = { ...up, done: up.done + f.size };
    }
    up = null;
    if (ok) {
      haptic('success');
      const where = baseName(dir);
      toast.success(ok === 1 ? `Uploaded ${baseName(lastPath) || files[0].name} to ${where}` : `Uploaded ${ok} files to ${where}`, { icon: 'upload' });
      void load(true);
    }
  }

  // ---------------------------------------------------------------- favorites
  function favToggle(e: { path: string; name: string; kind: string }) {
    const on = toggleFav(e);
    haptic(on ? 'success' : 'light');
    toast.show(on ? `Added “${e.name}” to Favorites` : `Removed “${e.name}” from Favorites`, { icon: 'star' });
  }
  const favExt = (name: string) => (name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : null);
  const favKind = (f: FileFav) => kindOf({ kind: 'file', name: f.name, ext: favExt(f.name), mime: null });
  async function openFav(f: FileFav) {
    if (f.dir) return openFolder(f.path);
    haptic('tick');
    try {
      openLook(await api.get<FileEntry>('/files/stat', { query: { path: f.path } }));
    } catch (x) {
      if (x instanceof ApiError && x.status === 404) toast.warning(`“${f.name}” was moved or deleted`, { detail: 'Remove it from Favorites, or find it with Search.' });
      else toast.error(x);
    }
  }

  // ---------------------------------------------------------------- sheets: quick look, share link, move/copy, cleanup, storage
  let lookOpen = $state(false);
  let lookEntry = $state<FileEntry | null>(null);
  let lookSum = $state(false);
  function openLook(e: FileEntry, summarize = false) {
    lookEntry = e;
    lookSum = summarize;
    lookOpen = true;
  }
  /** let one sheet finish closing before the next opens */
  const after = (fn: () => void) => setTimeout(fn, 320);

  let linkOpen = $state(false);
  let linkEntry = $state<FileEntry | null>(null);
  let linkEntries = $state<FileEntry[] | null>(null);
  function openLink(e: FileEntry) {
    linkEntries = null;
    linkEntry = e;
    linkOpen = true;
  }
  /** selection bar Share: one file gets a plain link, several get one zip link */
  function shareSel() {
    const list = pickedList;
    if (!list.length) return;
    haptic('light');
    if (list.length === 1 && list[0].kind !== 'dir') return openLink(list[0]);
    linkEntry = null;
    linkEntries = list;
    linkOpen = true;
  }

  let pickOpen = $state(false);
  let pickOp = $state<'move' | 'copy'>('move');
  let pickItems = $state<FileEntry[]>([]);
  function openPicker(op: 'move' | 'copy', list: FileEntry[]) {
    if (!list.length) return;
    haptic('light');
    pickOp = op;
    pickItems = list;
    pickOpen = true;
  }
  async function onPick(dest: string) {
    const list = pickItems;
    const op = pickOp;
    const out = await transfer(op, list, dest, () => void load(true));
    if (!out) return;
    if (op === 'move') {
      list.forEach((e, i) => out[i] && moveFav(e.path, out[i].path, out[i].name));
      drop(new Set(list.map((e) => e.path)));
      if (lookEntry && list.some((e) => e.path === lookEntry?.path)) lookEntry = out[list.findIndex((e) => e.path === lookEntry?.path)] ?? lookEntry;
    }
    if (selecting) exitSelect();
  }

  let cleanOpen = $state(false);
  let cleanDir = $state<string | null>(null);
  let cleanView = $state<CleanupView>('installers');
  let cleanScope = $state<FileRoot | null>(null);
  function openCleanup(dir = downloadsDir, view: CleanupView = 'installers', scope: FileRoot | null = null) {
    if (!dir) return;
    haptic('light');
    cleanDir = dir;
    cleanView = view;
    cleanScope = scope;
    cleanOpen = true;
  }

  let storeOpen = $state(false);
  let storeDrive = $state<FileRoot | null>(null);
  const defaultDrive = $derived.by(() => {
    const ds = (roots?.drives ?? []).filter((d) => d.path && d.total);
    return ds.find((d) => /^c:/i.test(d.path ?? '')) ?? ds.sort((a, b) => (b.total! - (b.free ?? 0)) / b.total! - (a.total! - (a.free ?? 0)) / a.total!)[0] ?? null;
  });
  let storeExplain = $state(false);
  function openStorage(d: FileRoot | null = defaultDrive, explain = false) {
    if (!d) return;
    haptic('light');
    storeDrive = d;
    storeExplain = explain;
    storeOpen = true;
  }
  /** Storage › Free Up Space: biggest wins when Downloads is on that drive, else its duplicates */
  const cleanupFromStorage = () => {
    const d = storeDrive;
    after(() => (onDrive(d, downloadsDir) ? openCleanup(downloadsDir, 'biggest', d) : openCleanup(downloadsDir, 'duplicates', d)));
  };
  const rootAiActive = $derived(storeOpen && storeExplain ? ROOT_AI[0].label : cleanOpen && cleanView === 'duplicates' ? ROOT_AI[1].label : null);

  // ---------------------------------------------------------------- file actions
  function drop(paths: Set<string>) {
    if (listing) listing = { ...listing, entries: listing.entries.filter((x) => !paths.has(x.path)) };
    if (recent) recent = recent.filter((x) => !paths.has(x.path));
    if (found) found = { ...found, results: found.results.filter((x) => !paths.has(x.path)) };
    for (const p of paths) delete picked[p];
  }
  async function doTrash(list: FileEntry[]) {
    const ok = list.filter((e) => !isProtected(e.path));
    if (!ok.length) return;
    drop(new Set(ok.map((e) => e.path)));
    if (selecting) exitSelect();
    if (!(await trash(ok, () => void load(true)))) void load(true);
  }

  function menuFor(e: FileEntry, ctx: 'list' | 'found' | 'recent' = mode === 'recent' ? 'recent' : 'list'): MenuItem[] {
    const dir = e.kind === 'dir';
    const prot = isProtected(e.path);
    const fav = isFav(e.path);
    return [
      dir ? { label: 'Open', icon: 'folder', run: () => openFolder(e.path) } : { label: 'Quick Look', icon: 'eye', run: () => openLook(e) },
      { label: 'Open on PC', icon: 'screen', run: () => openOnPc(e) },
      ...(!dir
        ? [
            { label: saveLabel(e), icon: (saveLabel(e) === 'Save to Photos' ? 'image' : 'download') as IconName, run: () => saveToPhone(e) },
            { label: 'Share', icon: 'share' as IconName, disabled: (e.size ?? 0) > BLOB_MAX, run: () => shareFiles([e]) },
            { label: 'Share Link', icon: 'link' as IconName, run: () => openLink(e) },
          ]
        : []),
      ...(!dir && textual(e) && aiOn ? [{ label: 'Summarize', icon: 'sparkle' as IconName, run: () => openLook(e, true) }] : []),
      ...(ctx !== 'list' ? [{ label: 'Show in Folder', icon: 'folder' as IconName, run: () => showInFolder(e) }] : []),
      { label: fav ? 'Remove from Favorites' : 'Add to Favorites', icon: 'star', run: () => favToggle(e) },
      ...(!prot ? [{ label: 'Move…', icon: 'folder' as IconName, run: () => openPicker('move', [e]) }] : []),
      { label: 'Copy…', icon: 'copy', run: () => openPicker('copy', [e]) },
      { label: 'Copy Path', icon: 'copy', run: () => copyText(e.path, 'Path copied') },
      ...(ctx !== 'found' && !selecting ? [{ label: 'Select', icon: 'check-circle' as IconName, run: () => startSelect(e) }] : []),
      ...(!prot
        ? [
            { label: 'Rename', icon: 'edit' as IconName, run: () => startRename(e) },
            { label: 'Move to Recycle Bin', icon: 'trash' as IconName, destructive: true, run: () => doTrash([e]) },
          ]
        : []),
    ];
  }
  const leadFor = (e: FileEntry): SwipeAction => {
    const fav = isFav(e.path);
    return { label: fav ? 'Unfavorite' : 'Favorite', icon: 'star', tone: 'warn', filled: !fav, run: () => favToggle(e) };
  };
  const trailFor = (e: FileEntry): SwipeAction[] => [
    e.kind === 'dir' || (e.size ?? 0) > BLOB_MAX
      ? { label: 'Move', icon: 'folder', tone: 'gray', run: () => openPicker(isProtected(e.path) ? 'copy' : 'move', [e]) }
      : { label: 'Share', icon: 'share', tone: 'accent', run: () => shareFiles([e]) },
    ...(!isProtected(e.path) ? [{ label: 'Delete', icon: 'trash' as IconName, tone: 'bad' as const, run: () => doTrash([e]) }] : []),
  ];

  // ---------------------------------------------------------------- new folder / rename
  let nameOpen = $state(false);
  let nameMode = $state<'mkdir' | 'rename'>('mkdir');
  let nameTarget = $state<FileEntry | null>(null);
  let nameValue = $state('');
  let nameErr = $state<string | null>(null);
  let nameBusy = $state(false);
  let nameInput = $state<HTMLInputElement>();

  async function focusName(selectBase: boolean) {
    await tick();
    setTimeout(() => {
      const el = nameInput;
      if (!el) return;
      el.focus({ preventScroll: true });
      const dot = nameValue.lastIndexOf('.');
      el.setSelectionRange(0, selectBase && dot > 0 ? dot : nameValue.length);
    }, 320);
  }
  function startMkdir() {
    nameMode = 'mkdir';
    nameTarget = null;
    nameValue = 'New folder';
    nameErr = null;
    nameOpen = true;
    void focusName(false);
  }
  function startRename(e: FileEntry) {
    lookOpen = false;
    nameMode = 'rename';
    nameTarget = e;
    nameValue = e.name;
    nameErr = null;
    nameOpen = true;
    void focusName(e.kind !== 'dir');
  }
  const nameInvalid = $derived(badName(nameValue) ? (nameValue.trim() ? 'Names can’t contain \\ / : * ? " < > |' : null) : null);
  const nameUnchanged = $derived(nameMode === 'rename' && nameTarget?.name === nameValue.trim());

  async function submitName(ev?: SubmitEvent) {
    ev?.preventDefault();
    const name = nameValue.trim();
    if (badName(name) || nameUnchanged || nameBusy) return;
    nameBusy = true;
    nameErr = null;
    try {
      if (nameMode === 'mkdir') {
        await api.post<FileEntry>('/files/mkdir', { parent: here, name });
        toast.success(`Created “${name}”`, { icon: 'folder' });
      } else if (nameTarget) {
        const r = await api.post<FileEntry>('/files/rename', { path: nameTarget.path, new_name: name });
        if (lookEntry?.path === nameTarget.path) lookEntry = r;
        moveFav(nameTarget.path, r.path, r.name);
        toast.success(`Renamed to “${r.name}”`, { icon: 'edit' });
      }
      haptic('success');
      nameOpen = false;
      void load(true);
    } catch (e) {
      haptic('error');
      nameErr =
        e instanceof ApiError && e.status === 409
          ? `There’s already an item named “${name}” here.`
          : e instanceof ApiError && e.status === 403
            ? 'Windows won’t let AlwaysOn change this item.'
            : e instanceof Error
              ? e.message
              : 'Something went wrong';
    } finally {
      nameBusy = false;
    }
  }

  // ---------------------------------------------------------------- deep links (?sheet=look|share|move|copy|cleanup|storage|summary, ?file=, ?drive=, ?select=, ?q=)
  let applied = '';
  $effect(() => {
    const key = JSON.stringify([params.sheet, params.file, params.drive, params.select, params.q, params.ai, params.view, params.explain, path, mode]);
    const ready = !!roots && (mode === 'folder' ? !!listing : !!recent);
    if (!enabled || !ready || applied === key) return;
    applied = key;
    untrack(() => void applyParams());
  });
  async function resolveFile(): Promise<FileEntry | null> {
    const f = params.file;
    const pool = mode === 'folder' ? (listing?.entries ?? []) : (recent ?? []);
    if (!f) return pool.find((e) => e.kind !== 'dir') ?? null;
    const hit = pool.find((e) => e.name === f || e.path === f);
    if (hit) return hit;
    try {
      return await api.get<FileEntry>('/files/stat', { query: { path: /[\\/]/.test(f) ? f : `${here}${here.includes('/') ? '/' : '\\'}${f}` } });
    } catch {
      return null;
    }
  }
  async function applyParams() {
    if (params.q) query = params.q;
    const n = Number(params.select);
    if (params.select) {
      selecting = true;
      const pool = (mode === 'folder' ? listing?.entries : recent) ?? [];
      picked = n > 0 ? Object.fromEntries(sortEntries(pool, sortKey, sortDesc, mode === 'folder').filter((e) => e.kind !== 'dir').slice(0, n).map((e) => [e.path, e])) : {};
    }
    const s = params.sheet;
    if (!s) {
      // ?q=…&ai=1 on the root: run the AI search right away
      if (params.q && params.ai && mode !== 'recent') {
        await tick();
        void askSemantic(false);
      }
      return;
    }
    const drive = [...(roots?.drives ?? []), ...(roots?.other ?? [])].find((d) => d.name.includes(params.drive ?? '\0') || d.path?.toLowerCase().startsWith((params.drive ?? '\0').toLowerCase()));
    if (s === 'cleanup') {
      const v = (['biggest', 'installers', 'duplicates'] as const).find((x) => x === params.view) ?? 'installers';
      return openCleanup(inDownloads ? here : downloadsDir, v, drive ?? (v === 'installers' ? null : (sug?.drive ?? dlDrive)));
    }
    if (s === 'storage') return openStorage(drive ?? defaultDrive, !!params.explain);
    if (s === 'summary') return void summarizeSel();
    if (s === 'mkdir' && mode === 'folder') return startMkdir();
    const e = await resolveFile();
    if (!e) return;
    if (s === 'look') openLook(e, !!params.ai);
    else if (s === 'share') openLink(e);
    else if (s === 'move' || s === 'copy') openPicker(s, [e]);
    else if (s === 'rename') startRename(e);
  }

  // ---------------------------------------------------------------- display helpers
  const meta = (e: FileEntry) =>
    e.kind === 'dir' ? when(e.modified_ms) || 'Folder' : [bytes(e.size), when(e.modified_ms)].filter(Boolean).join(' · ');
  const short = (ms: number | null) => when(ms).replace(/^Today /, '').replace(/^Yesterday .*/, 'Yesterday');
  const where = (e: FileEntry) => {
    const p = parentPath(e.path);
    return p ? (roots?.quick.find((r) => r.path && r.path.toLowerCase() === p.toLowerCase())?.name ?? baseName(p)) : '';
  };
  const placed = (e: FileEntry) => [where(e), short(e.modified_ms), e.kind === 'dir' ? '' : bytes(e.size)].filter(Boolean).join(' · ');
  const driveFrac = (total: number | null, free: number | null) => (total && free != null ? Math.min(1, Math.max(0, 1 - free / total)) : null);
  const driveTone = (total: number | null, free: number | null) => (!total || free == null ? 'accent' : free / total < 0.08 ? 'bad' : free / total < 0.18 ? 'warn' : 'accent');
  const errText = (e: ApiError) =>
    e.code === 'network' || e.code === 'timeout'
      ? { icon: 'wifi' as IconName, title: 'Can’t reach your PC', body: 'Check that your PC is awake and connected, then try again.' }
      : e.status === 404
        ? { icon: 'folder' as IconName, title: 'Folder not found', body: 'It may have been moved, renamed or deleted on your PC.' }
        : e.status === 403
          ? { icon: 'lock' as IconName, title: 'No access', body: 'Windows didn’t let AlwaysOn open this folder.' }
          : { icon: 'warning' as IconName, title: 'Couldn’t open this folder', body: e.message };
  const cellImg = (e: FileEntry) => e.kind !== 'dir' && (thumbable(e) || posterable(e));
</script>

<input class="fpick" type="file" multiple bind:this={picker} onchange={onPicked} tabindex="-1" aria-hidden="true" />

{#snippet actions()}
  {#if enabled}
    {#if selecting}
      <Button variant="plain" size="sm" disabled={!rows?.length} onclick={pickAll}>{allPicked ? 'Deselect All' : 'Select All'}</Button>
      <Button variant="plain" size="sm" onclick={() => (haptic('tick'), exitSelect())}><b>Done</b></Button>
    {:else}
      {#if mode === 'folder'}
        <Button variant="plain" round icon="upload" label="Upload from phone" disabled={!!up || !listing} onclick={() => pickUpload(listing?.path ?? null)} />
      {:else if mode === 'root'}
        <Button variant="plain" round icon="upload" label="Upload to Downloads" disabled={!!up || !downloadsDir} onclick={() => pickUpload(downloadsDir)} />
      {/if}
      {#if mode !== 'root'}
        <ContextMenu bind:this={viewMenu} items={viewItems}>
          <Button variant="plain" round icon="ellipsis" label="Select, sort and view options" onclick={() => viewMenu?.show()} />
        </ContextMenu>
      {/if}
    {/if}
  {/if}
{/snippet}

{#snippet thumbFor(e: FileEntry, size: number)}
  {#if e.kind === 'dir'}
    <FileIcon kind="folder" {size} />
  {:else}
    <FileThumb entry={e} {size} />
  {/if}
{/snippet}

{#snippet check(on: boolean)}
  <span class="fck" class:on aria-hidden="true">{#if on}<Icon name="check" size={13} stroke={3} />{/if}</span>
{/snippet}

{#snippet fileRow(e: FileEntry, ctx: 'list' | 'found' | 'recent', sub?: string, hit?: SemHit, also?: SemHit)}
  {@const on = !!picked[e.path]}
  {@const alsoTerms = also ? insideOf(also) : []}
  <SwipeRow id={e.path} leading={leadFor(e)} trailing={trailFor(e)} disabled={selecting}>
    <ContextMenu title={e.name} items={menuFor(e, ctx)}>
      <Pressable
        class="frow{hit || also ? ' tall' : ''}"
        feedback="highlight"
        onclick={() => tapEntry(e)}
        pressed={selecting ? on : undefined}
        label="{e.name}, {e.kind === 'dir' ? 'folder' : KIND_LABEL[kindOf(e)]}{hit ? `, ${whyOf(hit, semByContent)}` : ''}{alsoTerms.length ? `, also mentions ${alsoTerms.join(', ')}` : ''}"
      >
        {#if selecting}{@render check(on)}{/if}
        <span class="fl">{@render thumbFor(e, 40)}</span>
        <span class="fm">
          <span class="fn" class:hid={e.hidden}>{e.name}</span>
          <span class="fs">
            {#if isFav(e.path)}<span class="fstar" aria-label="Favorite"><Icon name="star" size={11} stroke={0} /></span>{/if}
            {sub ?? (ctx === 'list' ? meta(e) : placed(e))}
          </span>
          {#if hit}
            <span class="fwhy">
              <span class="fwr"><Icon name="sparkle" size={11} stroke={2.4} /><span>{whyOf(hit, semByContent)}</span></span>
              {#if hit.snippet}
                <span class="fwq">{#each marks(hit.snippet, semByContent ? insideOf(hit) : hit.matches) as s, i (i)}{#if s.m}<mark>{s.t}</mark>{:else}{s.t}{/if}{/each}</span>
              {/if}
            </span>
          {:else if also && alsoTerms.length}
            <span class="fwhy">
              <span class="fwr"><Icon name="sparkle" size={11} stroke={2.4} /><span>Also mentions {quoteAll(alsoTerms)}</span></span>
              {#if also.snippet}
                <span class="fwq">{#each marks(also.snippet, alsoTerms) as s, i (i)}{#if s.m}<mark>{s.t}</mark>{:else}{s.t}{/if}{/each}</span>
              {/if}
            </span>
          {/if}
        </span>
        {#if e.kind === 'dir' && !selecting}
          <span class="fc" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
        {/if}
      </Pressable>
    </ContextMenu>
  </SwipeRow>
{/snippet}

{#snippet fileCell(e: FileEntry)}
  {@const on = !!picked[e.path]}
  <ContextMenu title={e.name} items={menuFor(e)}>
    <Pressable
      class="fcell"
      onclick={() => tapEntry(e)}
      pressed={selecting ? on : undefined}
      label="{e.name}, {e.kind === 'dir' ? 'folder' : KIND_LABEL[kindOf(e)]}"
    >
      <span class="fca" class:picked={on} class:img={cellImg(e)}>
        {#if e.kind === 'dir'}
          <FileIcon kind="folder" size={76} />
        {:else if cellImg(e)}
          {@render tileThumb(e, 112, 12, 52)}
        {:else}
          <FileIcon kind={kindOf(e)} ext={e.ext} size={68} />
        {/if}
        {#if selecting}<span class="fcck">{@render check(on)}</span>{/if}
      </span>
      <span class="fcn" class:hid={e.hidden}>{#if isFav(e.path)}<span class="fstar" aria-label="Favorite"><Icon name="star" size={10} stroke={0} /></span>{/if}{e.name}</span>
      <span class="fcs">{e.kind === 'dir' ? short(e.modified_ms) : bytes(e.size)}</span>
    </Pressable>
  </ContextMenu>
{/snippet}

{#snippet tileThumb(e: FileEntry, size: number, radius: number, icon: number)}
  <!-- shimmer + file-type icon under the thumbnail until it decodes (FileThumb's own placeholder is flat) -->
  <span class="tph" style="--r:{radius}px" aria-hidden="true">
    <Skeleton w="100%" h="100%" r="{radius}px" />
    <span class="tpi"><FileIcon kind={kindOf(e)} ext={e.ext} size={icon} /></span>
  </span>
  <FileThumb entry={e} {size} fill {radius} />
{/snippet}

{#snippet uploadCard()}
  {#if up}
    <div class="upc surface" role="status" aria-live="polite">
      <span class="upi" aria-hidden="true"><Icon name="upload" size={18} stroke={2.2} /></span>
      <span class="upt">
        <span class="upl">{up.n === 1 ? 'Uploading' : `Uploading ${up.i} of ${up.n}`} to {baseName(up.dir)}</span>
        <span class="ups">{up.name}</span>
      </span>
      <span class="upb" aria-hidden="true"><span style="transform:scaleX({Math.max(0.04, (up.done + 0.1 * (up.total / up.n)) / up.total)})"></span></span>
    </div>
  {/if}
{/snippet}

{#snippet listSkeleton()}
  <!-- same geometry as the loaded list (sort bar + 60px rows with a 40px icon slot) so nothing jumps when it lands -->
  <div class="fskw" role="status" aria-label="Loading folder">
    <div class="fbar" aria-hidden="true"><Skeleton w={112} h={12} r="6px" delay={0} /></div>
    <div class="flist surface" aria-hidden="true">
      {#each [58, 42, 66, 50, 36, 62, 46, 54] as w, i (i)}
        <div class="fskr">
          <span class="fl"><Skeleton w={36} h={36} r="9px" delay={0} /></span>
          <span class="fskt"><Skeleton w="{w}%" h={13} r="6px" delay={0} /><Skeleton w="{Math.round(w / 2 + 10)}%" h={10} r="5px" delay={0} /></span>
        </div>
      {/each}
    </div>
  </div>
{/snippet}

{#snippet searchBox()}
  <div class="fsearch">
    <SearchField
      bind:value={query}
      placeholder={mode === 'recent' ? 'Search recent files' : mode === 'root' ? 'Search all your files' : scope === 'pc' ? 'Search all your files' : `Search ${title}`}
      onsubmit={() => (aiOn && q.length >= 3 && mode !== 'recent' && !sem ? askSemantic() : undefined)}
    />
    {#if mode === 'folder' && q}
      <div class="fscope">
        <Segmented
          size="sm"
          label="Search in"
          options={[
            { value: 'folder', label: `“${title}”` },
            { value: 'pc', label: 'All Files' },
          ]}
          value={scope}
          onchange={(v) => setScope(v as 'folder' | 'pc')}
        />
      </div>
    {/if}
  </div>
{/snippet}

{#snippet semBlock()}
  {#if aiOn && q.length >= 3 && mode !== 'recent'}
    {#if sem}
      <section class="sem" class:first={natural} aria-label="Results from file contents">
        <div class="semh">
          <span class="semi" aria-hidden="true"><Icon name="sparkle" size={14} stroke={2.2} /></span>
          <span class="semhm">
            <span class="t-eyebrow">{semRows.length && !semByContent ? 'Related files' : 'Found by what’s inside'}</span>
            {#if semMeta}<span class="semn">{semMeta}</span>{/if}
          </span>
        </div>
        <!-- the written answer only earns its place for sentence-like questions; for one word it just repeats the list -->
        {#if natural && sem.answer}<div class="sema surface">{@html md(sem.answer)}</div>{/if}
        {#if semRows.length}
          <div class="flist surface">
            {#each semRows as h (h.entry.path)}
              {@render fileRow(h.entry, 'found', placed(h.entry), h)}
            {/each}
          </div>
        {:else}
          <p class="semnone">{alsoHits.size ? `No other files mention “${q}”.` : `Nothing inside your files matches “${q}”.`}</p>
        {/if}
      </section>
    {:else if semBusy || (natural && !semErr)}
      <div class="semask busy" class:first={natural} role="status">
        <span class="semi" aria-hidden="true"><span class="spin"></span></span>
        <span class="semt">
          <span class="semtt">Reading your files…</span>
          <span class="semts">Searching inside PDFs, Office docs and text files</span>
        </span>
      </div>
    {:else}
      <Pressable class="semask" feedback="highlight" onclick={() => askSemantic()} label="Search inside files for {q}">
        <span class="semi" aria-hidden="true"><Icon name="search" size={15} stroke={2.3} /></span>
        <span class="semt">
          <span class="semtt">Search inside files</span>
          <span class="semts">{semErr ?? `Look for “${q}” in PDFs, Office docs and text`}</span>
        </span>
        <span class="fc" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
      </Pressable>
    {/if}
  {/if}
{/snippet}

{#snippet results()}
  <!-- server search results (root, or folder when q ≥ 2). Sentence-like queries lead with the content search. -->
  {@const semFirst = natural && aiOn && q.length >= 3}
  {#if semFirst}{@render semBlock()}{/if}
  {#if !rows || (searching && !rows.length)}
    {#if (searching || !rows) && !semFirst}
      <p class="fsrch" role="status"><span class="spin sm"></span>Searching {scope === 'pc' ? 'all your files' : title}…</p>
    {/if}
  {:else if !rows.length}
    {#if searchErr}
      <EmptyState compact icon="warning" tone="warn" title="Search didn’t finish" body={searchErr} />
    {:else if !semFirst}
      <EmptyState
        compact
        icon="search"
        title="No file names match “{q}”"
        body={aiOn && q.length >= 3 ? 'It might still be inside a document — search the contents below.' : `Nothing in ${scope === 'pc' ? 'your files' : title} is named like that.`}
      />
    {/if}
  {:else}
    <div class="fbar" class:fafter={semFirst}>
      <span class="fbl">
        {#if fromServer && found && semFirst}
          File names containing “{q}”
        {:else if fromServer && found}
          {found.results.length}{found.truncated ? '+' : ''} {found.results.length === 1 ? 'match' : 'matches'} {scope === 'pc' ? 'in all files' : `in ${title} and subfolders`}
        {:else}
          Matches in this folder
        {/if}
      </span>
      {#if searching}<span class="spin sm" aria-label="Searching"></span>{/if}
    </div>
    <div class="flist surface" class:dim={searching && !fromServer}>
      {#each rows as e (e.path)}
        {@render fileRow(e, fromServer ? 'found' : 'list', undefined, undefined, alsoHits.get(low(e.path)))}
      {/each}
    </div>
    {#if found?.truncated && fromServer}
      <p class="ffoot">Showing the best {found.results.length} matches. Type more to narrow it down.</p>
    {/if}
  {/if}
  {#if !semFirst}{@render semBlock()}{/if}
{/snippet}

<Page {title} {subtitle} {actions} onrefresh={enabled ? () => load(true) : undefined}>
  {#if !enabled}
    <EmptyState icon="folder" title="Files is off" body="Turn on the files module in your PC’s AlwaysOn settings to browse and share files from here." />
  {:else if mode === 'root'}
    <!-- ============================================================ root -->
    {@render uploadCard()}
    {#if err && !roots}
      {@const t = errText(err)}
      <EmptyState icon={t.icon} title={t.title} body={t.body} tone="warn">
        {#snippet action()}<Button variant="tinted" icon="refresh" loading={loading} onclick={() => load()}>Try Again</Button>{/snippet}
      </EmptyState>
    {:else}
      {@render searchBox()}
      {#if !remote}
        <div class="rootai"><AiChips prompts={ROOT_AI} active={rootAiActive} onpick={rootAi} /></div>
      {/if}
      {#if remote}
        {@render results()}
      {:else}
        <section class="rec" aria-label="Recent files">
          <div class="rech">
            <h3 class="t-eyebrow">Recent</h3>
            {#if recent?.length}<Button variant="plain" size="sm" onclick={() => nav.push('files', { recent: '1' })}>See All</Button>{/if}
          </div>
          <div class="recs">
            {#if !recent}
              {#each [0, 1, 2, 3] as i (i)}
                <div class="rc"><Skeleton w={104} h={104} r="14px" /><Skeleton w={80} h={12} r="6px" /><Skeleton w={48} h={10} r="5px" /></div>
              {/each}
            {:else if !recent.length}
              <p class="recnone">Files you change on your PC will show up here.</p>
            {:else}
              {#each recent.slice(0, 12) as e (e.path)}
                <ContextMenu title={e.name} items={menuFor(e, 'recent')}>
                  <Pressable class="rc" onclick={() => openLook(e)} label="{e.name}, {KIND_LABEL[kindOf(e)]}, {when(e.modified_ms)}">
                    <span class="rca" class:img={cellImg(e)}>
                      {#if cellImg(e)}
                        {@render tileThumb(e, 104, 14, 44)}
                      {:else}
                        <FileIcon kind={kindOf(e)} ext={e.ext} size={56} />
                      {/if}
                    </span>
                    <span class="rcn">{e.name}</span>
                    <span class="rcs">{short(e.modified_ms)}</span>
                  </Pressable>
                </ContextMenu>
              {/each}
            {/if}
          </div>
        </section>

        <div class="favg" class:fresh={freshFav}>
          <ListGroup header="Favorites">
            {#each filePrefs.favs as f (f.path)}
              <ContextMenu
                title={f.name}
                items={[
                  ...(f.dir ? [] : [{ label: 'Show in Folder', icon: 'folder' as IconName, run: () => { const p = parentPath(f.path); if (p) openFolder(p); } }]),
                  { label: 'Copy Path', icon: 'copy', run: () => copyText(f.path, 'Path copied') },
                  { label: 'Remove from Favorites', icon: 'star', destructive: true, run: () => favToggle({ path: f.path, name: f.name, kind: f.dir ? 'dir' : 'file' }) },
                ]}
              >
                <ListRow title={f.name} subtitle={f.dir ? undefined : baseName(parentPath(f.path) ?? '')} onclick={() => openFav(f)} chevron={f.dir}>
                  {#snippet leading()}
                    {#if f.dir}<FileIcon kind="folder" size={32} />{:else}<FileIcon kind={favKind(f)} ext={favExt(f.name)} size={32} />{/if}
                  {/snippet}
                </ListRow>
              </ContextMenu>
            {:else}
              <div class="favnone">
                <span class="favi" aria-hidden="true"><Icon name="star" size={17} stroke={0} /></span>
                <span class="favt">
                  <span class="favtt">Star a folder to pin it here</span>
                  <span class="favts">Swipe right on any folder or file, or press and hold › Add to Favorites</span>
                </span>
              </div>
            {/each}
          </ListGroup>
        </div>

        <ListGroup header="Locations">
          {#if !roots}
            {#each [0, 1, 2, 3, 4] as i (i)}
              <div class="fskr loc"><Skeleton w={32} h={32} r="8px" /><Skeleton w="{40 + ((i * 17) % 30)}%" h={14} r="7px" /></div>
            {/each}
          {:else}
            {#each quick as r (r.id)}
              <ListRow title={r.id === 'home' ? `${r.name} (Home)` : r.name} onclick={() => openFolder(r.path!)} chevron>
                {#snippet leading()}<FileIcon kind="folder" size={32} glyph={QUICK_GLYPH[r.id] ?? 'folder'} />{/snippet}
              </ListRow>
            {/each}
          {/if}
        </ListGroup>

        {#if sug}
          <section class="dsug surface" aria-label="Storage suggestion">
            <div class="dsh">
              <span class="dsi" aria-hidden="true"><Icon name="wand" size={17} stroke={2} /></span>
              <span class="dsm">
                <span class="dst">{sug.title}</span>
                <span class="dss">{sug.sub}</span>
              </span>
              <Pressable class="dsx" onclick={hideHint} label="Hide this suggestion for a week"><Icon name="close" size={12} stroke={2.6} /></Pressable>
            </div>
            <div class="dsa">
              <Button variant="tinted" size="sm" onclick={() => sug && openCleanup(downloadsDir, sug.view, sug.drive)}>Review</Button>
            </div>
          </section>
        {/if}

        {#if roots && (roots.drives.length || roots.other.length)}
          <ListGroup header="Drives">
            {#each [...roots.drives, ...roots.other] as r (r.id)}
              {@const f = driveFrac(r.total, r.free)}
              <div class="drw">
                <ContextMenu
                  title={r.name}
                  items={[
                    { label: 'Open', icon: 'folder', disabled: !r.path, run: () => r.path && openFolder(r.path) },
                    ...(r.total ? [{ label: 'Show Storage', icon: 'chart' as IconName, run: () => openStorage(r) }] : []),
                  ]}
                >
                  <Pressable class="drv" feedback="highlight" onclick={() => r.path && openFolder(r.path)} disabled={!r.path} label="{r.name}{r.free != null ? `, ${bytes(r.free, 0)} free` : ''}">
                    <span class="dri tone-{r.kind === 'wsl' ? 'good' : 'neutral'}" aria-hidden="true">
                      <Icon name={r.kind === 'wsl' ? 'terminal' : 'disk'} size={19} stroke={2} />
                    </span>
                    <span class="drm">
                      <span class="drt"><span class="drn">{r.name}</span>{#if r.kind === 'removable'}<span class="drk">Removable</span>{/if}</span>
                      {#if f != null}
                        <span class="drb tone-{driveTone(r.total, r.free)}" aria-hidden="true"><span style="transform:scaleX({Math.max(0.02, f)})"></span></span>
                        <span class="drs">{bytes(r.free, 0)} free of {bytes(r.total, 0)}</span>
                      {:else}
                        <span class="drs">{r.path}</span>
                      {/if}
                    </span>
                  </Pressable>
                </ContextMenu>
                {#if r.total}
                  <Pressable class="drinfo" onclick={() => openStorage(r)} label="Storage on {r.name}">
                    <Icon name="info" size={21} stroke={1.9} />
                  </Pressable>
                {/if}
              </div>
            {/each}
          </ListGroup>
        {/if}
      {/if}
    {/if}
  {:else}
    <!-- ============================================================ folder / recent -->
    {#if mode === 'folder' && trail.length > 1}
      <nav class="crumbs" aria-label="Folder path" bind:this={crumbEl}>
        {#each trail as c, i (c.path)}
          {#if i > 0}<span class="csep" aria-hidden="true"><Icon name="chevron-right" size={12} stroke={2.4} /></span>{/if}
          {#if i === trail.length - 1}
            <span class="crumb cur" aria-current="page">{c.name}</span>
          {:else}
            <Pressable class="crumb" onclick={() => (haptic('tick'), nav.replace('files', { path: c.path }))} label="Go to {c.name}">{c.name}</Pressable>
          {/if}
        {/each}
      </nav>
    {/if}

    {#if mode === 'folder' ? !(err && !source) : source && source.length > 6}
      {@render searchBox()}
    {/if}

    {@render uploadCard()}

    {#if err && !source}
      {@const t = errText(err)}
      <EmptyState icon={t.icon} title={t.title} body={t.body} tone={err.status === 404 ? 'neutral' : 'warn'}>
        {#snippet action()}
          {#if err?.status === 404}
            <Button variant="tinted" icon="chevron-left" onclick={() => nav.back()}>Go Back</Button>
          {:else}
            <Button variant="tinted" icon="refresh" loading={loading} onclick={() => load()}>Try Again</Button>
          {/if}
        {/snippet}
      </EmptyState>
    {:else if !shown || params.debug === 'skeleton'}
      {@render listSkeleton()}
    {:else if remote}
      {@render results()}
    {:else if !source?.length}
      <EmptyState
        icon={mode === 'recent' ? 'clock' : 'folder'}
        title={mode === 'recent' ? 'No recent files' : 'This folder is empty'}
        body={mode === 'recent' ? 'Files you open or change on your PC will appear here.' : 'Upload photos or files from your phone, or create a new folder.'}
      >
        {#snippet action()}
          {#if mode === 'folder'}
            <div class="ebtns">
              <Button variant="tinted" icon="upload" disabled={!!up} onclick={() => pickUpload(here)}>Upload</Button>
              <Button variant="gray" icon="plus" onclick={startMkdir}>New Folder</Button>
            </div>
          {/if}
        {/snippet}
      </EmptyState>
    {:else if !shown.length}
      <EmptyState compact icon="search" title="No results" body="Nothing in {title} matches “{q}”." />
    {:else}
      {#if cleanup.length && !q && !selecting}
        <Card
          class="fclean"
          title="Free Up Space"
          icon="wand"
          tint="accent"
        >
          <div class="clb">
            <p class="clt">
              <b>{bytes(cleanupSize, cleanupSize >= 10 * 1024 ** 3 ? 0 : 1)}</b> in {cleanup.length} old {cleanup.length === 1 ? 'installer' : 'installers'} you haven’t touched in {CLEANUP_DAYS}+ days.
            </p>
            <Button variant="tinted" size="sm" onclick={() => openCleanup(here)}>Review</Button>
          </div>
        </Card>
      {/if}
      <div class="fbar">
        <Pressable class="fbt" onclick={() => setSort(sortKey)} label="Sorted by {SORT_LABEL[sortKey]}, tap to reverse">
          Sorted by {SORT_LABEL[sortKey]}
          <Icon name={sortDesc ? 'arrow-down' : 'arrow-up'} size={13} stroke={2.4} />
        </Pressable>
        {#if filePrefs.hidden && mode === 'folder'}<span class="fbl">Showing hidden files</span>{/if}
      </div>
      {#if filePrefs.view === 'grid'}
        <div class="fgrid" class:dim={loading}>
          {#each shown as e (e.path)}
            {@render fileCell(e)}
          {/each}
        </div>
      {:else}
        <div class="flist surface" class:dim={loading}>
          {#each shown as e (e.path)}
            {@render fileRow(e, mode === 'recent' ? 'recent' : 'list')}
          {/each}
        </div>
      {/if}
      {#if mode === 'folder'}
        <p class="ffoot">
          {[counts.dirs ? `${counts.dirs} ${counts.dirs === 1 ? 'folder' : 'folders'}` : '', counts.files ? `${counts.files} ${counts.files === 1 ? 'file' : 'files'}` : ''].filter(Boolean).join(', ')}{counts.size ? ` · ${bytes(counts.size)}` : ''}
        </p>
      {/if}
    {/if}
  {/if}
  {#if selecting}<div class="selpad" aria-hidden="true"></div>{/if}
</Page>

<!-- ============================================================ selection toolbar -->
{#if selecting}
  {@const none = !pickedList.length}
  <div class="selbar surface" role="toolbar" aria-label="Selection actions">
    <Pressable class="sba" onclick={() => shareSel()} disabled={none} label="Share">
      <Icon name="share" size={22} stroke={2} /><span>Share</span>
    </Pressable>
    <Pressable class="sba" onclick={() => openPicker('move', pickedList)} disabled={none || pickedLocked} label="Move">
      <Icon name="folder" size={22} stroke={2} /><span>Move</span>
    </Pressable>
    <Pressable class="sba" onclick={() => openPicker('copy', pickedList)} disabled={none} label="Copy">
      <Icon name="copy" size={22} stroke={2} /><span>Copy</span>
    </Pressable>
    {#if aiOn}
      <Pressable class="sba" onclick={() => summarizeSel()} disabled={none} label="Summarize with AI">
        <Icon name="sparkle" size={22} stroke={2} /><span>Summarize</span>
      </Pressable>
    {/if}
    <Pressable class="sba bad" onclick={() => doTrash(pickedList)} disabled={none || pickedLocked} label="Move to Recycle Bin">
      <Icon name="trash" size={22} stroke={2} /><span>Delete</span>
    </Pressable>
  </div>
{/if}

<!-- ============================================================ sheets -->
<QuickLook
  bind:open={lookOpen}
  entry={lookEntry}
  {roots}
  {aiOn}
  summarize={lookSum}
  locked={lookEntry ? isProtected(lookEntry.path) : false}
  onrename={(e) => startRename(e)}
  onmove={(e, op) => ((lookOpen = false), after(() => openPicker(op, [e])))}
  onsharelink={(e) => ((lookOpen = false), after(() => openLink(e)))}
  ondelete={(e) => doTrash([e])}
  onshowinfolder={(e) => showInFolder(e)}
/>
<ShareLinkSheet bind:open={linkOpen} entry={linkEntry} entries={linkEntries} />
<FolderPicker bind:open={pickOpen} op={pickOp} items={pickItems} {roots} start={mode === 'folder' ? here : null} onpick={onPick} />
<CleanupSheet bind:open={cleanOpen} dir={cleanDir} {aiOn} view={cleanView} scope={cleanScope} onchange={() => void load(true)} />
<StorageSheet bind:open={storeOpen} drive={storeDrive} {aiOn} explain={storeExplain} onopen={(p) => ((storeOpen = false), after(() => openFolder(p)))} oncleanup={cleanupFromStorage} />

<Sheet bind:open={sumOpen} title="Summary" subtitle={sumSkipped ? `${sumRead} of ${sumN} read` : `${sumN} ${sumN === 1 ? 'item' : 'items'}`}>
  {#if sumSkipped}
    <p class="sumskip">
      <Icon name="info" size={15} stroke={2.1} />
      <span>
        {#if sumRead}Read {sumRead} text {sumRead === 1 ? 'file' : 'files'}. {/if}<b>{sumSkipped} skipped</b> — only text files can be read here, so {sumRead ? 'the rest are' : 'they’re'} described by name and size.
      </span>
    </p>
  {/if}
  {#if sumNonce}
    <AiAnswer context={sumCtx} question="Summarize these files in a few bullet points. Mention anything I need to act on." title="Summary" nonce={sumNonce} onclose={() => (sumOpen = false)} />
  {:else}
    <div class="sumsk" aria-label="Reading files…"><Skeleton w="86%" h={13} r="6px" /><Skeleton w="64%" h={13} r="6px" /><Skeleton w="78%" h={13} r="6px" /></div>
  {/if}
</Sheet>

<!-- ============================================================ new folder / rename -->
<Sheet bind:open={nameOpen} title={nameMode === 'mkdir' ? 'New Folder' : 'Rename'} subtitle={nameMode === 'mkdir' ? `In ${title}` : nameTarget ? (nameTarget.kind === 'dir' ? 'Folder' : KIND_LABEL[kindOf(nameTarget)]) : undefined}>
  <form class="nform" onsubmit={submitName}>
    <div class="nrow">
      {#if nameMode === 'mkdir' || nameTarget?.kind === 'dir'}
        <FileIcon kind="folder" size={44} />
      {:else if nameTarget}
        <FileThumb entry={nameTarget} size={44} />
      {/if}
      <input
        class="nin"
        bind:this={nameInput}
        bind:value={nameValue}
        oninput={() => (nameErr = null)}
        aria-label="Name"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        enterkeyhint="done"
        maxlength="255"
      />
      {#if nameValue}
        <Pressable class="nclr" onclick={() => ((nameValue = ''), nameInput?.focus())} label="Clear name"><Icon name="close" size={13} stroke={2.8} /></Pressable>
      {/if}
    </div>
    <p class="nmsg" class:bad={!!(nameErr || nameInvalid)} aria-live="polite">
      {nameErr ?? nameInvalid ?? (nameMode === 'rename' && nameTarget && nameTarget.kind !== 'dir' && nameTarget.ext && !nameValue.toLowerCase().endsWith('.' + nameTarget.ext) ? `Changing the .${nameTarget.ext} extension may stop it opening.` : '')}
    </p>
    <Button full size="lg" loading={nameBusy} disabled={badName(nameValue) || nameUnchanged} onclick={() => submitName()}>{nameMode === 'mkdir' ? 'Create Folder' : 'Rename'}</Button>
  </form>
</Sheet>

<style>
  .fpick {
    position: fixed;
    width: 1px;
    height: 1px;
    opacity: 0;
    pointer-events: none;
    left: -10px;
    top: -10px;
  }

  /* ------------------------------------------------------------ recents strip */
  .rec {
    margin: 0 0 var(--sp-6);
  }
  .rech {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 20px;
    padding: 0 var(--sp-4) 7px;
  }
  .rech :global(button) {
    margin: -12px -8px -12px 0;
  }
  .recs {
    display: flex;
    gap: 12px;
    overflow-x: auto;
    scroll-snap-type: x proximity;
    scroll-padding-inline: var(--margin);
    margin: 0 calc(-1 * var(--margin));
    padding: 2px var(--margin) 4px;
    scrollbar-width: none;
  }
  .recs::-webkit-scrollbar {
    display: none;
  }
  .recs > :global(.cm-host) {
    flex: none;
    scroll-snap-align: start;
  }
  .recs :global(.rc),
  .recs > .rc {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 4px;
    width: 104px;
    text-align: center;
  }
  .recs > .rc {
    flex: none;
    gap: 7px;
  }
  .rca {
    display: grid;
    place-items: center;
    width: 104px;
    height: 104px;
    border-radius: 14px;
    background: var(--surface);
    box-shadow: var(--shadow-card);
    margin-bottom: 4px;
  }
  .rca.img {
    position: relative;
  }
  .rca.img:has(:global(img.on)) {
    background: none;
  }
  /* thumbnail placeholder: shimmer + faint file-type icon until the image decodes */
  .tph {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    border-radius: var(--r);
    overflow: hidden;
    pointer-events: none;
    transition: opacity 260ms var(--ease-out);
  }
  .tph :global(.sk-wrap) {
    position: absolute;
    inset: 0;
  }
  .tpi {
    position: relative;
    display: grid;
    opacity: 0.5;
  }
  .rca :global(.fth .ph),
  .fca :global(.fth .ph) {
    display: none;
  }
  .rca:has(:global(img.on)) .tph,
  .fca:has(:global(img.on)) .tph {
    opacity: 0;
  }
  .rca:has(:global(.fth .ic)) .tph,
  .fca:has(:global(.fth .ic)) .tph {
    display: none;
  }
  .fca.img {
    position: relative;
  }
  .fca.img .tph {
    background: var(--surface);
  }
  .rootai {
    margin-top: calc(-1 * var(--sp-1));
  }
  .rcn {
    width: 100%;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
    line-height: 1.25;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .rcs {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .recnone {
    padding: 14px var(--sp-4);
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }

  /* ------------------------------------------------------------ drives */
  :global(.drv) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 68px;
    padding: 10px var(--sp-4) !important;
    position: relative;
    text-align: left;
  }
  .dri {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    color: #fff;
    background: var(--tone);
  }
  .tone-neutral {
    --tone: oklch(0.56 0.012 var(--hue));
  }
  .tone-good {
    --tone: var(--good);
  }
  .tone-warn {
    --tone: var(--warn);
  }
  .tone-bad {
    --tone: var(--bad);
  }
  .tone-accent {
    --tone: var(--accent);
  }
  .drm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .drt {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .drn {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .drk {
    flex: none;
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
    color: var(--label-2);
    background: var(--fill-3);
    padding: 2px 6px;
    border-radius: 5px;
  }
  .drb {
    display: block;
    height: 5px;
    border-radius: 3px;
    background: var(--track);
    overflow: hidden;
  }
  .drb > span {
    display: block;
    height: 100%;
    background: var(--tone);
    border-radius: 3px;
    transform-origin: left;
  }
  .drs {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* ------------------------------------------------------------ breadcrumbs, search, bar */
  .crumbs {
    display: flex;
    align-items: center;
    gap: 2px;
    overflow-x: auto;
    margin: -4px calc(-1 * var(--margin)) var(--sp-3);
    padding: 0 var(--margin);
    scrollbar-width: none;
    white-space: nowrap;
  }
  .crumbs::-webkit-scrollbar {
    display: none;
  }
  .crumbs :global(.crumb),
  .crumb {
    flex: none;
    display: inline-flex;
    align-items: center;
    min-height: 32px;
    padding: 0 8px;
    border-radius: var(--r-pill);
    font-size: var(--fs-subhead);
    color: var(--accent);
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .crumb.cur {
    color: var(--label);
    font-weight: var(--w-semibold);
    background: var(--fill-3);
  }
  .csep {
    flex: none;
    color: var(--label-4);
    display: grid;
  }
  .fsearch {
    margin-bottom: var(--sp-4);
  }
  .fbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 0 var(--sp-4) 4px;
    min-height: 28px;
  }
  .fbl {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .fbar :global(.fbt) {
    display: inline-flex !important;
    align-items: center;
    gap: 5px;
    min-height: 36px;
    margin: -4px -8px;
    padding: 0 8px !important;
    border-radius: var(--r-pill);
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label-3);
  }
  .fbar :global(.fbt svg) {
    color: var(--accent);
  }

  /* ------------------------------------------------------------ list */
  .flist {
    overflow: hidden;
    border-radius: var(--r-card);
    transition: opacity 200ms var(--ease-out);
  }
  .dim {
    opacity: 0.6;
  }
  :global(.frow) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    padding: 8px var(--sp-4) !important;
    position: relative;
    text-align: left;
  }
  :global(.frow)::after {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 52px);
    right: 0;
    bottom: 0;
    border-bottom: 0.5px solid var(--separator);
  }
  .flist > :global(:last-child .frow)::after {
    display: none;
  }
  .fl {
    flex: none;
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
  }
  .fm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .fn {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fn.hid,
  .fcn.hid {
    opacity: 0.55;
  }
  .fs {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  /* AI search: why this file matched */
  :global(.frow.tall) {
    align-items: flex-start;
    padding-top: 11px !important;
    padding-bottom: 11px !important;
  }
  .fwhy {
    display: flex;
    flex-direction: column;
    gap: 3px;
    margin-top: 5px;
  }
  .fwr {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--accent);
  }
  .fwr > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fwr :global(svg) {
    flex: none;
  }
  .fwq {
    font-size: var(--fs-footnote);
    line-height: 1.4;
    color: var(--label-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .fwq mark {
    color: var(--label);
    font-weight: var(--w-semibold);
    background: var(--accent-soft);
    border-radius: 4px;
    padding: 0 2px;
    margin: 0 -1px;
    box-decoration-break: clone;
    -webkit-box-decoration-break: clone;
  }
  .fc {
    flex: none;
    color: var(--label-4);
    display: grid;
    margin-right: -4px;
  }
  .ffoot {
    text-align: center;
    padding: var(--sp-4) 0 var(--sp-2);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }

  /* ------------------------------------------------------------ grid */
  .fgrid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(100px, 1fr));
    gap: 18px 10px;
    transition: opacity 200ms var(--ease-out);
  }
  .fgrid > :global(.cm-host) {
    min-width: 0;
  }
  :global(.fcell) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 3px;
    width: 100%;
    text-align: center;
  }
  .fca {
    display: grid;
    place-items: center;
    width: 100%;
    aspect-ratio: 1;
    margin-bottom: 4px;
  }
  .fca :global(.fth.fill) {
    width: 100%;
    height: 100%;
  }
  .fcn {
    width: 100%;
    font-size: var(--fs-footnote);
    color: var(--label);
    line-height: 1.25;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
  }
  .fcs {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }

  /* ------------------------------------------------------------ skeleton, upload */
  .fskw {
    animation: fsk-in 200ms var(--ease-out) 160ms both;
  }
  @keyframes fsk-in {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
  .fskw .fskr {
    position: relative;
    padding: 8px var(--sp-4);
  }
  .fskw .fskr + .fskr::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 52px);
    right: 0;
    top: 0;
    border-top: 0.5px solid var(--separator);
  }
  .fskr {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px var(--sp-4);
    min-height: 60px;
  }
  .fskr.loc {
    min-height: var(--row-h);
    padding: 6px var(--sp-4);
  }
  .fskt {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .upc {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 12px var(--sp-4) 16px;
    margin-bottom: var(--sp-4);
    border-radius: var(--r-card);
    overflow: hidden;
  }
  .upi {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 50%;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .upt {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
  }
  .upl {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .ups {
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .upb {
    position: absolute;
    left: var(--sp-4);
    right: var(--sp-4);
    bottom: 8px;
    height: 3px;
    border-radius: 2px;
    background: var(--track);
    overflow: hidden;
  }
  .upb > span {
    display: block;
    height: 100%;
    background: var(--accent);
    transform-origin: left;
    transition: transform 500ms var(--ease-out);
  }
  .ebtns {
    display: flex;
    gap: 10px;
    justify-content: center;
    flex-wrap: wrap;
  }


  /* ------------------------------------------------------------ name sheet */
  .nform {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-bottom: var(--sp-2);
  }
  .nrow {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 12px 8px 10px;
    border-radius: 14px;
    background: var(--fill-3);
  }
  .nin {
    flex: 1;
    min-width: 0;
    height: 44px;
    border: 0;
    outline: 0;
    background: none;
    font: inherit;
    font-size: 17px;
    color: var(--label);
  }
  .nrow:has(.nin:focus-visible) {
    box-shadow: 0 0 0 2px var(--focus);
  }
  :global(.nclr) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--label-4);
    color: var(--surface);
  }
  .nmsg {
    min-height: 20px;
    padding: 0 4px 8px;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .nmsg.bad {
    color: var(--bad);
  }

  /* ------------------------------------------------------------ drive row + storage info button */
  .drw {
    position: relative;
    display: flex;
    align-items: center;
  }
  .drw > :global(.cm-host) {
    flex: 1;
    min-width: 0;
  }
  .drw + .drw::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 44px);
    right: 0;
    top: 0;
    border-top: 0.5px solid var(--separator);
    z-index: 1;
  }
  .drw :global(.drinfo) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-right: 6px;
    border-radius: 50%;
    color: var(--accent);
  }
  /* "drive nearly full" suggestion: a full-width banner above Drives */
  .dsug {
    margin: 0 0 var(--sp-6);
    padding: 12px 4px 12px var(--sp-4);
    animation: f-rise 320ms var(--ease-out) both;
  }
  .dsh {
    display: flex;
    align-items: flex-start;
    gap: 12px;
  }
  .dsi {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 9px;
    background: var(--accent-soft);
    color: var(--accent);
  }
  .dsm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-top: 1px;
  }
  .dst {
    font-size: var(--fs-subhead);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .dss {
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-2);
  }
  .dsa {
    display: flex;
    padding: 10px var(--sp-4) 0 44px;
  }
  .dsug :global(.dsx) {
    flex: none;
    display: grid !important;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -8px 0 -8px -6px;
    color: var(--label-3);
  }

  /* ------------------------------------------------------------ favourites: empty hint + new star */
  .favnone {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: var(--row-h);
    padding: 10px var(--sp-4);
  }
  .favi {
    flex: none;
    display: grid;
    place-items: center;
    width: 32px;
    height: 32px;
    border-radius: 8px;
    color: var(--warn);
    background: color-mix(in oklch, var(--warn) 16%, transparent);
  }
  .favi :global(svg) {
    fill: currentColor;
  }
  .favt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .favtt {
    font-size: var(--fs-body);
    color: var(--label);
  }
  .favts {
    font-size: var(--fs-footnote);
    line-height: 1.3;
    color: var(--label-3);
  }
  .favg.fresh :global(.cm-host:last-child) {
    animation: f-fav-in 560ms var(--spring-bouncy) 120ms both;
    transform-origin: 30% 50%;
  }
  @keyframes f-fav-in {
    from {
      opacity: 0;
      transform: scale(0.92);
    }
    to {
      opacity: 1;
      transform: none;
    }
  }

  /* ------------------------------------------------------------ search scope + status */
  .fscope {
    margin-top: 10px;
  }
  .fsrch {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: var(--sp-6) 0;
    font-size: var(--fs-subhead);
    color: var(--label-3);
  }
  .spin {
    flex: none;
    display: inline-block;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 2.2px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: f-spin 800ms linear infinite;
  }
  .spin.sm {
    width: 14px;
    height: 14px;
    border-width: 2px;
  }
  @keyframes f-spin {
    to {
      transform: rotate(360deg);
    }
  }

  /* ------------------------------------------------------------ AI (semantic) search */
  :global(.semask) {
    display: flex !important;
    align-items: center;
    gap: 12px;
    width: 100%;
    min-height: 60px;
    margin-top: var(--sp-4);
    padding: 10px var(--sp-4) !important;
    border-radius: var(--r-card);
    background: var(--surface);
    box-shadow: var(--shadow-card);
    text-align: left;
  }
  .semi {
    flex: none;
    display: grid;
    place-items: center;
    width: 30px;
    height: 30px;
    border-radius: 50%;
    color: var(--accent);
    background: var(--accent-soft);
  }
  .semt {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .semtt {
    font-size: var(--fs-body);
    color: var(--label);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .semts {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .sem {
    margin-top: var(--sp-6);
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .semh {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 0 var(--sp-4);
  }
  .semh .semi {
    width: 22px;
    height: 22px;
  }
  .semhm {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding-top: 3px;
  }
  .semn {
    font-size: var(--fs-caption1);
    color: var(--label-3);
  }
  .sem.first,
  :global(.semask.first) {
    margin-top: var(--sp-2);
  }
  .semnone {
    margin: 0;
    padding: 0 var(--sp-4);
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .fbar.fafter {
    margin-top: var(--sp-6);
  }
  .sema {
    padding: 12px var(--sp-4);
    border-radius: var(--r-card);
    font-size: var(--fs-subhead);
    line-height: 1.45;
    color: var(--label);
  }
  .sema :global(p) {
    margin: 0;
  }
  .sema :global(p + p),
  .sema :global(ul) {
    margin: 6px 0 0;
  }
  .sema :global(ul) {
    padding-left: 18px;
  }

  /* ------------------------------------------------------------ cleanup suggestion */
  :global(.fclean) {
    margin-bottom: var(--sp-4);
  }
  .clb {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .clt {
    flex: 1;
    min-width: 0;
    font-size: var(--fs-subhead);
    line-height: 1.35;
    color: var(--label-2);
  }
  .clt b {
    color: var(--label);
    font-weight: var(--w-semibold);
  }

  /* ------------------------------------------------------------ favorites mark, selection */
  .fstar {
    display: inline-grid;
    vertical-align: -1px;
    margin-right: 4px;
    color: var(--warn);
  }
  .fstar :global(svg) {
    fill: currentColor;
  }
  .fck {
    flex: none;
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 1.5px solid var(--label-4);
    color: #fff;
    transition: background-color 160ms var(--ease-out), border-color 160ms var(--ease-out);
  }
  .fck.on {
    background: var(--accent);
    border-color: var(--accent);
  }
  .fca {
    position: relative;
  }
  .fca.picked {
    opacity: 0.82;
  }
  .fcck {
    position: absolute;
    right: 4px;
    bottom: 4px;
  }
  .fcck .fck {
    background: color-mix(in oklab, var(--surface) 70%, transparent);
    border-color: #fff;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.25);
  }
  .fcck .fck.on {
    background: var(--accent);
  }
  .selpad {
    height: 76px;
  }
  .selbar {
    position: fixed;
    z-index: 30;
    left: max(var(--margin), calc(50% - 280px));
    right: max(var(--margin), calc(50% - 280px));
    bottom: calc(var(--tabbar-space) - 6px);
    display: flex;
    justify-content: space-around;
    gap: 4px;
    padding: 4px 6px;
    border-radius: 22px;
    box-shadow: var(--shadow-float, 0 8px 30px rgb(0 0 0 / 0.18));
    animation: f-rise 260ms var(--ease-out);
  }
  .selbar :global(.sba) {
    flex: 1;
    display: flex !important;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    min-height: 54px;
    border-radius: 16px;
    color: var(--accent);
    font-size: var(--fs-caption2);
    font-weight: var(--w-semibold);
  }
  .selbar :global(.sba.bad) {
    color: var(--bad);
  }
  .selbar :global(.sba[disabled]),
  .selbar :global(.sba[aria-disabled='true']) {
    color: var(--label-4);
  }
  @keyframes f-rise {
    from {
      opacity: 0;
      transform: translateY(16px);
    }
  }
  .sumsk {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 4px 0 var(--sp-5);
  }

  :global([data-motion='reduce']) .upb > span,
  :global([data-motion='reduce']) .flist,
  :global([data-motion='reduce']) .fgrid,
  :global([data-motion='reduce']) .fck {
    transition: none;
  }
  :global([data-motion='reduce']) .selbar,
  :global([data-motion='reduce']) .dsug,
  :global([data-motion='reduce']) .favg.fresh :global(.cm-host:last-child) {
    animation: none;
  }
  :global([data-motion='reduce']) .tph {
    transition: none;
  }
</style>
