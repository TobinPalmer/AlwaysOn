// Wallet address + pool URL checks for the coin sheet. Format per coin, plus the bech32 checksum for
// Pearl (prl1…), so a typo is caught before BzMiner mines to nowhere. Monero/Ergo use base58 with a
// keccak/blake2b checksum — we check the shape only (length, prefix, alphabet).

const BECH32 = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const B58 = '[1-9A-HJ-NP-Za-km-z]';

function polymod(values: number[]): number {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) {
    const b = chk >>> 25;
    chk = (((chk & 0x1ffffff) << 5) ^ v) >>> 0;
    for (let i = 0; i < 5; i++) if ((b >>> i) & 1) chk = (chk ^ G[i]) >>> 0;
  }
  return chk;
}

/** true when `addr` (already lowercase) carries a valid bech32 or bech32m checksum. */
export function bech32Ok(addr: string): boolean {
  const sep = addr.lastIndexOf('1');
  if (sep < 1 || addr.length - sep < 7) return false;
  const hrp = addr.slice(0, sep);
  const data: number[] = [];
  for (const ch of addr.slice(sep + 1)) {
    const v = BECH32.indexOf(ch);
    if (v < 0) return false;
    data.push(v);
  }
  const exp = [...[...hrp].map((c) => c.charCodeAt(0) >> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
  const pm = polymod([...exp, ...data]);
  return pm === 1 || pm === 0x2bc830a3;
}

interface Rule {
  /** shown under the field when the shape is wrong */
  hint: string;
  test: (a: string) => string | null;
}

const RULES: Record<string, Rule> = {
  prl: {
    hint: 'Pearl addresses start with prl1',
    test: (a) => {
      const lc = a.toLowerCase();
      if (a !== lc && a !== a.toUpperCase()) return 'Mixed upper and lower case — paste the address exactly as your wallet shows it.';
      if (!lc.startsWith('prl1')) return 'Pearl addresses start with prl1.';
      if (!new RegExp(`^prl1[${BECH32}]+$`).test(lc)) return 'Contains characters a Pearl address can’t have (b, i, o or 1 after the prefix).';
      if (lc.length < 42 || lc.length > 90) return `Wrong length for a Pearl address (${lc.length} characters).`;
      if (!bech32Ok(lc)) return 'Checksum doesn’t match — there’s probably a typo.';
      return null;
    },
  },
  xmr: {
    hint: 'Monero addresses start with 4 or 8',
    test: (a) => {
      if (!/^[48]/.test(a)) return 'Monero addresses start with 4 (or 8 for subaddresses).';
      if (!new RegExp(`^${B58}+$`).test(a)) return 'Contains characters a Monero address can’t have (0, O, I or l).';
      if (a.length !== 95 && !(a.length === 106 && a.startsWith('4'))) return `Monero addresses are 95 characters — this one is ${a.length}.`;
      return null;
    },
  },
  erg: {
    hint: 'Ergo addresses start with 9',
    test: (a) => {
      if (!a.startsWith('9')) return 'Ergo payout addresses start with 9.';
      if (!new RegExp(`^${B58}+$`).test(a)) return 'Contains characters an Ergo address can’t have (0, O, I or l).';
      if (a.length !== 51) return `Ergo addresses are 51 characters — this one is ${a.length}.`;
      return null;
    },
  },
};

export const walletHint = (coin: string) => RULES[coin]?.hint ?? 'Paste your wallet address';

/** null when fine (or empty, or a coin we don't know), else a one-line reason. */
export function walletError(coin: string, addr: string): string | null {
  const a = addr.trim();
  if (!a) return null;
  if (/\s/.test(a)) return 'Addresses can’t contain spaces.';
  const r = RULES[coin];
  return r ? r.test(a) : /^[\w.:-]{16,128}$/.test(a) ? null : 'That doesn’t look like a wallet address.';
}

/** Pull an address out of a scanned QR: plain text or a payment URI (`monero:4…?tx_amount=…`). */
export function walletFromQr(raw: string): string {
  const t = raw.trim();
  const m = /^[a-z][a-z0-9+.-]*:(?:\/\/)?([^?&\s]+)/i.exec(t);
  return m && !/^stratum/i.test(t) ? m[1] : t;
}

export const POOL_RE = /^stratum(\+(tcp|ssl|tls))?:\/\/[^\s:/]+:\d{2,5}$/;
export function poolError(url: string): string | null {
  const v = url.trim();
  if (!v) return null;
  if (!/^stratum/i.test(v)) return 'Pool addresses start with stratum+tcp:// or stratum+ssl://';
  if (!/:\d{2,5}$/.test(v)) return 'Add the port, like :3333 at the end.';
  return POOL_RE.test(v) ? null : 'Should look like stratum+tcp://host:port';
}
