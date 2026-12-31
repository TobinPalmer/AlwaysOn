// Store route counts, never route parameters, account names or message content.
type Year = { visits: Record<string, number>; days: string[] };
type History = Record<string, Year>;
const key = 'ao.stats.v1';

function read(): History {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? '{}');
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value as History).filter(([year, record]) =>
        /^\d{4}$/.test(year) && Array.isArray(record?.days) && record.visits && typeof record.visits === 'object'
      ));
    }
  } catch { /* Private browsing may disable storage. */ }
  return {};
}

export const usage = $state({ history: read(), persistent: true });

export function recordVisit(path: string, now = new Date()) {
  const year = String(now.getFullYear());
  const day = `${now.getMonth() + 1}-${now.getDate()}`;
  const history = usage.persistent ? read() : usage.history;
  const bucket = history[year] ??= { visits: {}, days: [] };
  bucket.visits[path] = (bucket.visits[path] ?? 0) + 1;
  if (!bucket.days.includes(day)) bucket.days.push(day);
  usage.history = history;
  try { localStorage.setItem(key, JSON.stringify(history)); }
  catch { usage.persistent = false; }
}
