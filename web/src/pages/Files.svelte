<script lang="ts" module>
  import type { FileRoots } from '$lib/types/system';
  // roots rarely change; keep them across pushed folder pages
  let rootsCache: FileRoots | null = null;
</script>

<script lang="ts">
  import type { PageProps } from '$lib/router/routes';
  import type { FileEntry, FileList, DeleteResult, UploadResult } from '$lib/types/system';
  import type { IconName } from '$lib/ui/icons';
  import { tick } from 'svelte';
  import { api, ApiError, authedUrl } from '$lib/core/api';
  import { caps } from '$lib/core/session.svelte';
  import { nav } from '$lib/router/router.svelte';
  import { haptic } from '$lib/core/haptics';
  import { toast } from '$lib/core/toast.svelte';
  import { bytes } from '$lib/core/format';
  import Page from '$lib/ui/Page.svelte';
  import Icon from '$lib/ui/Icon.svelte';
  import Pressable from '$lib/ui/Pressable.svelte';
  import Skeleton from '$lib/ui/Skeleton.svelte';
  import EmptyState from '$lib/ui/EmptyState.svelte';
  import Sheet from '$lib/ui/Sheet.svelte';
  import ListGroup from '$lib/ui/ListGroup.svelte';
  import ListRow from '$lib/ui/ListRow.svelte';
  import Button from '$lib/ui/Button.svelte';
  import HoldButton from '$lib/ui/HoldButton.svelte';
  import SearchField from '$lib/ui/SearchField.svelte';
  import ContextMenu, { type MenuItem } from '$lib/ui/ContextMenu.svelte';
  import FileIcon from './everyday/FileIcon.svelte';
  import FileThumb, { thumbUrl } from './everyday/FileThumb.svelte';
  import AiAnswer from './everyday/AiAnswer.svelte';
  import { filePrefs, saveFilePrefs } from './everyday/prefs.svelte';
  import {
    KIND_LABEL, SORT_DESC_DEFAULT, SORT_LABEL, badName, baseName, crumbs, kindOf, parentPath, sortEntries, textual, thumbable, when,
    type SortKey,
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
    query = '';
    void load();
  });

  // ---------------------------------------------------------------- derived
  const QUICK_GLYPH: Record<string, IconName> = {
    desktop: 'screen', downloads: 'download', documents: 'file', pictures: 'image', videos: 'play', music: 'music', home: 'user',
  };
  const quick = $derived((roots?.quick ?? []).filter((r) => r.path));
  const downloadsDir = $derived(roots?.quick.find((r) => r.id === 'downloads')?.path ?? roots?.home ?? null);
  const protectedPaths = $derived(new Set([...(roots?.quick ?? []), ...(roots?.drives ?? []), ...(roots?.other ?? [])].map((r) => (r.path ?? '').replace(/[\\/]+$/, '').toLowerCase())));
  const isProtected = (p: string) => protectedPaths.has(p.replace(/[\\/]+$/, '').toLowerCase());

  const trail = $derived(mode === 'folder' ? crumbs(listing?.path ?? path, roots) : []);
  const title = $derived(mode === 'root' ? 'Files' : mode === 'recent' ? 'Recent' : (trail.at(-1)?.name ?? baseName(path)));

  let query = $state('');
  const source = $derived(mode === 'folder' ? (listing?.entries ?? null) : mode === 'recent' ? recent : null);
  const shown = $derived.by(() => {
    if (!source) return null;
    const q = query.trim().toLowerCase();
    const list = q ? source.filter((e) => e.name.toLowerCase().includes(q)) : source;
    return mode === 'recent' && filePrefs.sort === 'name' && !filePrefs.desc ? list : sortEntries(list, filePrefs.sort, filePrefs.desc, mode === 'folder');
  });
  const counts = $derived.by(() => {
    const l = source ?? [];
    const dirs = l.filter((e) => e.kind === 'dir').length;
    return { dirs, files: l.length - dirs, size: l.reduce((n, e) => n + (e.kind === 'dir' ? 0 : (e.size ?? 0)), 0) };
  });
  const subtitle = $derived.by(() => {
    if (mode === 'root' || !source) return undefined;
    const n = source.length;
    return n === 0 ? 'Empty' : `${n} ${n === 1 ? 'item' : 'items'}`;
  });

  // ---------------------------------------------------------------- navigation
  function openFolder(p: string) {
    haptic('tick');
    nav.push('files', { path: p });
  }
  function openEntry(e: FileEntry) {
    if (e.kind === 'dir') openFolder(e.path);
    else openDetail(e);
  }
  let crumbEl = $state<HTMLElement>();
  $effect(() => {
    void trail.length;
    if (crumbEl) crumbEl.scrollLeft = crumbEl.scrollWidth;
  });

  // ---------------------------------------------------------------- sort / view menu
  let viewMenu = $state<ContextMenu>();
  function setSort(k: SortKey) {
    if (filePrefs.sort === k) filePrefs.desc = !filePrefs.desc;
    else {
      filePrefs.sort = k;
      filePrefs.desc = SORT_DESC_DEFAULT[k];
    }
    saveFilePrefs();
  }
  const viewItems = $derived<MenuItem[]>([
    ...(['name', 'date', 'size', 'kind'] as SortKey[]).map((k) => ({
      label: filePrefs.sort === k ? `${SORT_LABEL[k]} · ${k === 'name' || k === 'kind' ? (filePrefs.desc ? 'Z–A' : 'A–Z') : k === 'date' ? (filePrefs.desc ? 'Newest' : 'Oldest') : filePrefs.desc ? 'Largest' : 'Smallest'}` : SORT_LABEL[k],
      icon: filePrefs.sort === k ? ((filePrefs.desc ? 'arrow-down' : 'arrow-up') as IconName) : undefined,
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

  // ---------------------------------------------------------------- file actions
  const BLOB_MAX = 64 * 1024 * 1024;
  async function fetchBlob(e: FileEntry): Promise<Blob> {
    const r = await api.get<Response>('/files/download', { query: { path: e.path }, raw: true, timeoutMs: 120_000 });
    return r.blob();
  }
  function save(href: string, name: string) {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  let busy = $state<Record<string, boolean>>({});
  async function download(e: FileEntry) {
    if ((e.size ?? 0) > BLOB_MAX) {
      save(authedUrl('/files/download', { path: e.path }), e.name);
      toast.show(`Downloading ${e.name}…`, { icon: 'download' });
      return;
    }
    busy['dl' + e.path] = true;
    try {
      const u = URL.createObjectURL(await fetchBlob(e));
      save(u, e.name);
      setTimeout(() => URL.revokeObjectURL(u), 60_000);
      haptic('success');
    } catch (x) {
      toast.error(x);
    } finally {
      busy['dl' + e.path] = false;
    }
  }
  async function share(e: FileEntry) {
    busy['sh' + e.path] = true;
    try {
      const blob = await fetchBlob(e);
      const file = new File([blob], e.name, { type: e.mime ?? blob.type });
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: e.name });
      } else {
        const u = URL.createObjectURL(blob);
        save(u, e.name);
        setTimeout(() => URL.revokeObjectURL(u), 60_000);
        toast.show('Sharing isn’t available here, so it was downloaded', { icon: 'download' });
      }
    } catch (x) {
      if ((x as DOMException)?.name !== 'AbortError') toast.error(x);
    } finally {
      busy['sh' + e.path] = false;
    }
  }
  async function openOnPc(e: FileEntry) {
    try {
      await api.post('/files/open', { path: e.path });
      haptic('success');
      toast.show(`Opened ${e.name} on your PC`, { icon: 'screen' });
    } catch (x) {
      toast.error(x);
    }
  }
  function copyPath(e: FileEntry) {
    navigator.clipboard?.writeText(e.path).then(
      () => toast.success('Path copied', { icon: 'copy' }),
      () => toast.warning('Couldn’t copy'),
    );
  }

  function menuFor(e: FileEntry): MenuItem[] {
    const dir = e.kind === 'dir';
    const prot = isProtected(e.path);
    return [
      dir ? { label: 'Open', icon: 'folder', run: () => openFolder(e.path) } : { label: 'Quick Look', icon: 'eye', run: () => openDetail(e) },
      { label: 'Open on PC', icon: 'screen', run: () => openOnPc(e) },
      ...(!dir
        ? [
            { label: 'Download', icon: 'download' as IconName, run: () => download(e) },
            { label: 'Share', icon: 'share' as IconName, disabled: (e.size ?? 0) > BLOB_MAX, run: () => share(e) },
          ]
        : []),
      ...(!dir && textual(e) && aiOn ? [{ label: 'Summarize', icon: 'sparkle' as IconName, run: () => openDetail(e, true) }] : []),
      ...(mode === 'recent' ? [{ label: 'Show in Folder', icon: 'folder' as IconName, run: () => showInFolder(e) }] : []),
      { label: 'Copy Path', icon: 'copy', run: () => copyPath(e) },
      ...(!prot
        ? [
            { label: 'Rename', icon: 'edit' as IconName, run: () => startRename(e) },
            { label: 'Move to Recycle Bin', icon: 'trash' as IconName, destructive: true, run: () => askDelete(e) },
          ]
        : []),
    ];
  }
  function showInFolder(e: FileEntry) {
    const p = parentPath(e.path);
    if (p) openFolder(p);
  }

  // ---------------------------------------------------------------- detail sheet
  let detailOpen = $state(false);
  let sel = $state<FileEntry | null>(null);
  let preview = $state<{ kind: 'image'; url: string } | { kind: 'text'; text: string; more: boolean } | null>(null);
  let previewErr = $state(false);
  let sumNonce = $state(0);
  let wantSum = false;
  let previewCtl: AbortController | null = null;

  function openDetail(e: FileEntry, summarize = false) {
    sel = e;
    preview = null;
    previewErr = false;
    sumNonce = 0;
    wantSum = summarize;
    detailOpen = true;
    previewCtl?.abort();
    const ctl = (previewCtl = new AbortController());
    if (thumbable(e)) {
      void thumbUrl(e.path, e.modified_ms, 1024).then((u) => {
        if (ctl.signal.aborted) return;
        if (u) preview = { kind: 'image', url: u };
        else previewErr = true;
      });
    } else if (textual(e)) {
      api
        .get<Response>('/files/download', { query: { path: e.path }, raw: true, headers: { Range: 'bytes=0-65535' }, signal: ctl.signal })
        .then((r) => r.text())
        .then((t) => {
          if (ctl.signal.aborted) return;
          preview = { kind: 'text', text: t.slice(0, 65536), more: (e.size ?? 0) > 65536 };
          if (wantSum) sumNonce = Date.now();
        })
        .catch(() => !ctl.signal.aborted && (previewErr = true));
    }
  }
  const sumContext = $derived(
    sel && preview?.kind === 'text'
      ? { topic: 'file', title: sel.name, data: { name: sel.name, path: sel.path, size: sel.size, truncated: preview.more, text: preview.text.slice(0, 16000) } }
      : { topic: 'file' },
  );
  const fullDate = (ms: number | null) => {
    if (!ms) return '–';
    const d = new Date(ms);
    const w = when(ms);
    if (/^(Today|Yesterday)/.test(w)) return w;
    return d.toLocaleString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}), hour: 'numeric', minute: '2-digit' });
  };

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
    detailOpen = false;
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
        const dir = listing?.path ?? path;
        await api.post<FileEntry>('/files/mkdir', { parent: dir, name });
        toast.success(`Created “${name}”`, { icon: 'folder' });
      } else if (nameTarget) {
        const r = await api.post<FileEntry>('/files/rename', { path: nameTarget.path, new_name: name });
        if (sel?.path === nameTarget.path) sel = r;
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

  // ---------------------------------------------------------------- delete
  let delOpen = $state(false);
  let delTarget = $state<FileEntry | null>(null);
  let delBusy = $state(false);
  function askDelete(e: FileEntry) {
    detailOpen = false;
    delTarget = e;
    delOpen = true;
  }
  async function doDelete() {
    const e = delTarget;
    if (!e) return;
    delBusy = true;
    try {
      const r = await api.post<DeleteResult>('/files/delete', { paths: [e.path] });
      haptic('success');
      delOpen = false;
      if (listing) listing = { ...listing, entries: listing.entries.filter((x) => x.path !== e.path) };
      if (recent) recent = recent.filter((x) => x.path !== e.path);
      toast.success(r.permanent ? `Deleted “${e.name}”` : `Moved “${e.name}” to the Recycle Bin`, { icon: 'trash' });
      void load(true);
    } catch (x) {
      haptic('error');
      toast.error(x);
    } finally {
      delBusy = false;
    }
  }

  // ---------------------------------------------------------------- display helpers
  const meta = (e: FileEntry) =>
    e.kind === 'dir' ? when(e.modified_ms) || 'Folder' : [bytes(e.size), when(e.modified_ms)].filter(Boolean).join(' · ');
  const short = (ms: number | null) => when(ms).replace(/^Today /, '').replace(/^Yesterday .*/, 'Yesterday');
  const where = (e: FileEntry) => {
    const p = parentPath(e.path);
    return p ? (roots?.quick.find((r) => r.path && r.path.toLowerCase() === p.toLowerCase())?.name ?? baseName(p)) : '';
  };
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
</script>

<input class="fpick" type="file" multiple bind:this={picker} onchange={onPicked} tabindex="-1" aria-hidden="true" />

{#snippet actions()}
  {#if enabled}
    {#if mode === 'folder'}
      <Button variant="plain" round icon="upload" label="Upload from phone" disabled={!!up || !listing} onclick={() => pickUpload(listing?.path ?? null)} />
    {:else if mode === 'root'}
      <Button variant="plain" round icon="upload" label="Upload to Downloads" disabled={!!up || !downloadsDir} onclick={() => pickUpload(downloadsDir)} />
    {/if}
    {#if mode !== 'root'}
      <ContextMenu bind:this={viewMenu} items={viewItems}>
        <Button variant="plain" round icon="ellipsis" label="Sort and view options" onclick={() => viewMenu?.show()} />
      </ContextMenu>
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

{#snippet fileRow(e: FileEntry)}
  <ContextMenu title={e.name} items={menuFor(e)}>
    <Pressable class="frow" feedback="highlight" onclick={() => openEntry(e)} label="{e.name}, {e.kind === 'dir' ? 'folder' : KIND_LABEL[kindOf(e)]}">
      <span class="fl">{@render thumbFor(e, 40)}</span>
      <span class="fm">
        <span class="fn" class:hid={e.hidden}>{e.name}</span>
        <span class="fs">{mode === 'recent' ? [where(e), short(e.modified_ms), bytes(e.size)].filter(Boolean).join(' · ') : meta(e)}</span>
      </span>
      {#if e.kind === 'dir'}
        <span class="fc" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
      {/if}
    </Pressable>
  </ContextMenu>
{/snippet}

{#snippet fileCell(e: FileEntry)}
  <ContextMenu title={e.name} items={menuFor(e)}>
    <Pressable class="fcell" onclick={() => openEntry(e)} label="{e.name}, {e.kind === 'dir' ? 'folder' : KIND_LABEL[kindOf(e)]}">
      <span class="fca">
        {#if e.kind === 'dir'}
          <FileIcon kind="folder" size={76} />
        {:else if thumbable(e)}
          <FileThumb entry={e} size={112} fill radius={12} />
        {:else}
          <FileIcon kind={kindOf(e)} ext={e.ext} size={68} />
        {/if}
      </span>
      <span class="fcn" class:hid={e.hidden}>{e.name}</span>
      <span class="fcs">{e.kind === 'dir' ? short(e.modified_ms) : bytes(e.size)}</span>
    </Pressable>
  </ContextMenu>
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
  <div class="fsk surface" aria-hidden="true">
    {#each [62, 44, 70, 52, 38, 58] as w}
      <div class="fskr"><Skeleton w={40} h={40} r="10px" /><span class="fskt"><Skeleton w="{w}%" h={14} r="7px" /><Skeleton w="{w / 2 + 8}%" h={11} r="6px" /></span></div>
    {/each}
  </div>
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
              <ContextMenu title={e.name} items={menuFor(e)}>
                <Pressable class="rc" onclick={() => openDetail(e)} label="{e.name}, {KIND_LABEL[kindOf(e)]}, {when(e.modified_ms)}">
                  <span class="rca" class:img={thumbable(e)}>
                    {#if thumbable(e)}
                      <FileThumb entry={e} size={104} fill radius={14} />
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

      {#if roots && (roots.drives.length || roots.other.length)}
        <ListGroup header="Drives">
          {#each [...roots.drives, ...roots.other] as r (r.id)}
            {@const f = driveFrac(r.total, r.free)}
            <Pressable class="drv" feedback="highlight" onclick={() => r.path && openFolder(r.path)} disabled={!r.path} label="{r.name}{r.free != null ? `, ${bytes(r.free, 0)} free` : ''}">
              <span class="dri tone-{r.kind === 'wsl' ? 'good' : r.kind === 'removable' ? 'warn' : 'neutral'}" aria-hidden="true">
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
              <span class="fc" aria-hidden="true"><Icon name="chevron-right" size={15} stroke={2.25} /></span>
            </Pressable>
          {/each}
        </ListGroup>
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

    {#if source && source.length > 6}
      <div class="fsearch"><SearchField bind:value={query} placeholder={mode === 'recent' ? 'Search recent files' : `Search ${title}`} /></div>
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
    {:else if !shown}
      {@render listSkeleton()}
    {:else if !source?.length}
      <EmptyState
        icon={mode === 'recent' ? 'clock' : 'folder'}
        title={mode === 'recent' ? 'No recent files' : 'This folder is empty'}
        body={mode === 'recent' ? 'Files you open or change on your PC will appear here.' : 'Upload photos or files from your phone, or create a new folder.'}
      >
        {#snippet action()}
          {#if mode === 'folder'}
            <div class="ebtns">
              <Button variant="tinted" icon="upload" disabled={!!up} onclick={() => pickUpload(listing?.path ?? path)}>Upload</Button>
              <Button variant="gray" icon="plus" onclick={startMkdir}>New Folder</Button>
            </div>
          {/if}
        {/snippet}
      </EmptyState>
    {:else if !shown.length}
      <EmptyState compact icon="search" title="No results" body="Nothing in {title} matches “{query.trim()}”." />
    {:else}
      <div class="fbar">
        <Pressable class="fbt" onclick={() => setSort(filePrefs.sort)} label="Sorted by {SORT_LABEL[filePrefs.sort]}, tap to reverse">
          Sorted by {SORT_LABEL[filePrefs.sort]}
          <Icon name={filePrefs.desc ? 'arrow-down' : 'arrow-up'} size={13} stroke={2.4} />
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
            {@render fileRow(e)}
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
</Page>

<!-- ============================================================ detail -->
<Sheet bind:open={detailOpen} title={sel?.name ?? ''} subtitle={sel ? `${KIND_LABEL[kindOf(sel)]} · ${bytes(sel.size)}` : undefined} onclose={() => previewCtl?.abort()}>
  {#if sel}
    {@const e = sel}
    <div class="pv" class:pvimg={thumbable(e)} class:pvtxt={textual(e)}>
      {#if thumbable(e)}
        {#if preview?.kind === 'image'}
          <img src={preview.url} alt={e.name} />
        {:else if previewErr}
          <FileIcon kind="image" ext={e.ext} size={96} />
        {:else}
          <Skeleton w="100%" h={240} r="14px" />
        {/if}
      {:else if textual(e)}
        {#if preview?.kind === 'text'}
          <pre class="pvt">{preview.text}{preview.more ? '\n…' : ''}</pre>
        {:else if previewErr}
          <div class="pvic"><FileIcon kind={kindOf(e)} ext={e.ext} size={88} /><span>Preview unavailable</span></div>
        {:else}
          <div class="pvsk"><Skeleton w="82%" h={12} r="6px" /><Skeleton w="64%" h={12} r="6px" /><Skeleton w="90%" h={12} r="6px" /><Skeleton w="48%" h={12} r="6px" /></div>
        {/if}
      {:else}
        <div class="pvic"><FileIcon kind={kindOf(e)} ext={e.ext} size={96} /></div>
      {/if}
    </div>

    <div class="acts">
      <Pressable class="act" onclick={() => download(e)} disabled={busy['dl' + e.path]} label="Download to phone">
        <span class="aci">{#if busy['dl' + e.path]}<span class="spin"></span>{:else}<Icon name="download" size={22} stroke={2} />{/if}</span>
        <span class="acl">Download</span>
      </Pressable>
      <Pressable class="act" onclick={() => share(e)} disabled={busy['sh' + e.path] || (e.size ?? 0) > BLOB_MAX} label="Share">
        <span class="aci">{#if busy['sh' + e.path]}<span class="spin"></span>{:else}<Icon name="share" size={22} stroke={2} />{/if}</span>
        <span class="acl">Share</span>
      </Pressable>
      <Pressable class="act" onclick={() => openOnPc(e)} label="Open on PC">
        <span class="aci"><Icon name="screen" size={22} stroke={2} /></span>
        <span class="acl">Open on PC</span>
      </Pressable>
    </div>

    {#if textual(e) && aiOn}
      {#if sumNonce}
        <div class="fai"><AiAnswer context={sumContext} question="Summarize this file in a few bullet points. Mention anything I need to act on." title="Summary" nonce={sumNonce} onclose={() => (sumNonce = 0)} /></div>
      {:else}
        <div class="fai"><Button full variant="tinted" icon="sparkle" disabled={preview?.kind !== 'text'} onclick={() => (sumNonce = Date.now())}>Summarize This File</Button></div>
      {/if}
    {/if}

    <ListGroup>
      <ListRow title="Kind" value={KIND_LABEL[kindOf(e)]} />
      <ListRow title="Size" value={e.size != null ? `${bytes(e.size)}` : '–'} />
      <ListRow title="Modified" value={fullDate(e.modified_ms)} />
      {#if parentPath(e.path)}
        <ListRow title="Where" value={where(e)} onclick={() => ((detailOpen = false), showInFolder(e))} chevron />
      {/if}
    </ListGroup>
    <Pressable class="fpath" onclick={() => copyPath(e)} label="Copy path">
      <span class="fpt">{e.path}</span>
      <span class="fpc" aria-hidden="true"><Icon name="copy" size={16} stroke={2} /></span>
    </Pressable>

    {#if !isProtected(e.path)}
      <div class="sbtns">
        <Button full variant="gray" icon="edit" onclick={() => startRename(e)}>Rename</Button>
        <HoldButton full tone="bad" icon="trash" label="Move to Recycle Bin" holdingLabel="Keep holding…" busy={delBusy} onconfirm={() => ((delTarget = e), doDelete().then(() => (detailOpen = false)))} />
      </div>
    {/if}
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

<!-- ============================================================ delete -->
<Sheet bind:open={delOpen} title="Move to Recycle Bin?">
  {#if delTarget}
    <div class="dlh">
      {#if delTarget.kind === 'dir'}<FileIcon kind="folder" size={52} />{:else}<FileThumb entry={delTarget} size={52} />{/if}
      <span class="dlt">
        <span class="dln">{delTarget.name}</span>
        <span class="dls">{delTarget.kind === 'dir' ? 'Folder and everything in it' : `${KIND_LABEL[kindOf(delTarget)]} · ${bytes(delTarget.size)}`}</span>
      </span>
    </div>
    <p class="dlp">You can restore it from the Recycle Bin on your PC.</p>
    <div class="sbtns">
      <HoldButton full tone="bad" icon="trash" label="Hold to Move to Recycle Bin" holdingLabel="Keep holding…" busy={delBusy} onconfirm={doDelete} />
      <Button full variant="gray" onclick={() => (delOpen = false)}>Cancel</Button>
    </div>
  {/if}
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
    background: none;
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
  :global(.drv + .drv)::before {
    content: '';
    position: absolute;
    left: calc(var(--sp-4) + 44px);
    right: 0;
    top: 0;
    border-top: 0.5px solid var(--separator);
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
  .fsk {
    border-radius: var(--r-card);
    overflow: hidden;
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

  /* ------------------------------------------------------------ detail sheet */
  .pv {
    display: grid;
    place-items: center;
    margin-bottom: var(--sp-4);
  }
  .pvimg img {
    display: block;
    width: 100%;
    max-height: 44vh;
    object-fit: contain;
    border-radius: 14px;
    background: var(--fill-3);
    animation: ev-fade 280ms var(--ease-out);
  }
  .pvtxt {
    place-items: stretch;
  }
  .pvt {
    margin: 0;
    max-height: 28vh;
    overflow: auto;
    padding: 14px 16px;
    border-radius: 14px;
    background: var(--fill-3);
    font-family: var(--font-mono);
    font-size: 12.5px;
    line-height: 1.55;
    color: var(--label-2);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    animation: ev-fade 280ms var(--ease-out);
  }
  .pvsk {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 16px;
    border-radius: 14px;
    background: var(--fill-3);
  }
  .pvic {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: var(--sp-4) 0;
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  @keyframes ev-fade {
    from {
      opacity: 0;
    }
  }
  .acts {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-bottom: var(--sp-4);
  }
  :global(.act) {
    display: flex !important;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 12px 6px 10px !important;
    border-radius: 14px;
    background: var(--fill-3);
  }
  .aci {
    display: grid;
    place-items: center;
    width: 26px;
    height: 26px;
    color: var(--accent);
  }
  .acl {
    font-size: var(--fs-footnote);
    font-weight: var(--w-semibold);
    color: var(--label);
  }
  .spin {
    width: 20px;
    height: 20px;
    border-radius: 50%;
    border: 2.4px solid var(--accent-soft);
    border-top-color: var(--accent);
    animation: ev-spin 800ms linear infinite;
  }
  @keyframes ev-spin {
    to {
      transform: rotate(360deg);
    }
  }
  .fai {
    margin-bottom: var(--sp-4);
  }
  :global(.fpath) {
    display: flex !important;
    align-items: flex-start;
    gap: 10px;
    width: 100%;
    margin: calc(-1 * var(--sp-3)) 0 var(--sp-5);
    padding: 10px var(--sp-4) !important;
    border-radius: 12px;
    text-align: left;
  }
  .fpt {
    flex: 1;
    min-width: 0;
    font-family: var(--font-mono);
    font-size: var(--fs-footnote);
    color: var(--label-3);
    overflow-wrap: anywhere;
  }
  .fpc {
    flex: none;
    color: var(--accent);
    display: grid;
    padding-top: 1px;
  }
  .sbtns {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding-bottom: var(--sp-2);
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

  /* ------------------------------------------------------------ delete sheet */
  .dlh {
    display: flex;
    align-items: center;
    gap: 14px;
    padding: 4px 0 var(--sp-3);
  }
  .dlt {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .dln {
    font-size: var(--fs-headline);
    font-weight: var(--w-semibold);
    color: var(--label);
    overflow-wrap: anywhere;
  }
  .dls {
    font-size: var(--fs-footnote);
    color: var(--label-3);
  }
  .dlp {
    font-size: var(--fs-subhead);
    color: var(--label-2);
    margin-bottom: var(--sp-5);
  }

  :global([data-motion='reduce']) .upb > span,
  :global([data-motion='reduce']) .flist,
  :global([data-motion='reduce']) .fgrid {
    transition: none;
  }
  :global([data-motion='reduce']) .pvimg img,
  :global([data-motion='reduce']) .pvt {
    animation: none;
  }
</style>
