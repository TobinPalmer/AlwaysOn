import base from './coffee-menu.json';

export type Menu = typeof base;
export const menuKey = (street: string) => 'ao.coffee.catalog.2.' + street;
export function readLocal<T>(key: string, fallback: T): T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
  catch { return fallback; }
}

type Updates = Record<string, { names: string[]; checked: number }>;
export function catalog(street: string): Menu {
  const updates = readLocal<Updates>(menuKey(street), {});
  return base.map(group => {
    const names = updates[group.category]?.names ?? [];
    const extra = names.filter(n => !group.items.some(item => item.name === n));
    return { ...group, items: [...group.items, ...extra.map(name => ({ name, image: '' }))] };
  });
}

// APK pages are partial. A page never invalidates drinks below the fold.
export function remember(street: string, category: string, names: string[], login = false) {
  if (!names?.length || !category || !street) return;
  const key = menuKey(street);
  const updates = readLocal<Updates>(key, {});
  const old = updates[category];
  if (login && old && Date.now() - old.checked < 86400000) return;
  const previous = old && Date.now() - old.checked < 7 * 86400000 ? old.names : [];
  updates[category] = { names: [...new Set([...previous, ...names])], checked: Date.now() };
  try { localStorage.setItem(key, JSON.stringify(updates)); } catch { return; }
}
