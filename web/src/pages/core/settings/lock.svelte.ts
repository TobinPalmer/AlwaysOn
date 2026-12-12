// App lock (Face ID / Touch ID / device passcode) built on WebAuthn platform passkeys.
//
//   await lockSupport()              → { ok } | { ok:false, reason }
//   await registerPasskey()          → credential id (base64url) — call from a tap
//   await verifyPasskey(id)          → true when the user verified on this device
//   armLock()                        mount the lock overlay; lock now + on return after auto-lock
//   disarmLock()                     stop locking (when the user turns it off)
//
// The check is local (the phone proves the user is present before showing data); the agent token
// still guards the API. A server-verified flow is a backend gap: POST /auth/webauthn/{register,
// challenge,verify} so a stolen token alone can't open the app.
//
// Session.boot() imports this lazily and calls armLock() when settings.security.lock is on, so
// App.svelte needs no change.

import { mount } from 'svelte';
import { settings } from '$lib/core/settings.svelte.js';
import { transport } from '$lib/core/transport';
import LockScreen from './LockScreen.svelte';

export type LockSupport = { ok: true } | { ok: false; reason: 'insecure' | 'browser' | 'none' };

const mock = () => transport().kind === 'mock';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function b64url(buf: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(buf)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const random = (n: number) => crypto.getRandomValues(new Uint8Array(new ArrayBuffer(n)));

/** What the biometric is called on this phone. */
export const biometricName = (() => {
  if (typeof navigator === 'undefined') return 'Face ID';
  const ua = navigator.userAgent;
  if (/iPhone|iPad/.test(ua)) return 'Face ID';
  if (/Macintosh/.test(ua)) return 'Touch ID';
  if (/Android/.test(ua)) return 'Fingerprint';
  if (/Windows/.test(ua)) return 'Windows Hello';
  return 'Face ID';
})();

export async function lockSupport(): Promise<LockSupport> {
  if (mock()) return { ok: true };
  if (!isSecureContext) return { ok: false, reason: 'insecure' };
  if (typeof PublicKeyCredential === 'undefined' || !navigator.credentials) return { ok: false, reason: 'browser' };
  try {
    const ok = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    return ok ? { ok: true } : { ok: false, reason: 'none' };
  } catch {
    return { ok: false, reason: 'browser' };
  }
}

/** Create a platform passkey that requires user verification (Face ID). Must run inside a tap. */
export async function registerPasskey(device = 'This phone'): Promise<string> {
  if (mock()) {
    await sleep(900);
    return 'mock-' + b64url(random(12).buffer);
  }
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: random(32),
      rp: { name: 'AlwaysOn', id: location.hostname },
      user: { id: random(16), name: `alwayson@${location.hostname}`, displayName: `AlwaysOn on ${device}` },
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 }, // ES256
        { type: 'public-key', alg: -257 }, // RS256
      ],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      attestation: 'none',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!cred) throw new Error('No passkey was created.');
  return b64url(cred.rawId);
}

/** Ask the phone to verify the user with the registered passkey. */
export async function verifyPasskey(id: string, signal?: AbortSignal): Promise<boolean> {
  if (mock()) {
    await sleep(800);
    return true;
  }
  const res = (await navigator.credentials.get({
    signal,
    publicKey: {
      challenge: random(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: fromB64url(id), transports: ['internal'] }],
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredential | null;
  if (!res) return false;
  const flags = new Uint8Array((res.response as AuthenticatorAssertionResponse).authenticatorData)[32] ?? 0;
  return (flags & 0x04) !== 0; // UV bit: the user was verified, not just present
}

/** Human message for a WebAuthn failure. */
export function passkeyError(e: unknown): string {
  const name = (e as DOMException)?.name;
  if (name === 'NotAllowedError') return `${biometricName} was cancelled or timed out.`;
  if (name === 'InvalidStateError') return 'A passkey for AlwaysOn already exists on this phone.';
  if (name === 'SecurityError') return 'This address can’t use passkeys. Open AlwaysOn over HTTPS (your Tailscale address).';
  if (name === 'NotSupportedError') return 'This phone doesn’t support passkeys here.';
  return (e as Error)?.message || 'Something went wrong.';
}

// ───────────────────────────── lock state ─────────────────────────────

class LockState {
  locked = $state(false);
  armed = $state(false);
}
export const lock = new LockState();

let hiddenAt = 0;
let mounted = false;

function onVisibility() {
  if (!lock.armed) return;
  if (document.visibilityState === 'hidden') {
    hiddenAt = Date.now();
    if (settings.security.autoLockMin === 0) setLocked(true); // hide content from the app switcher
  } else if (hiddenAt) {
    const away = Date.now() - hiddenAt;
    if (away >= settings.security.autoLockMin * 60_000) setLocked(true);
    hiddenAt = 0;
  }
}

function setLocked(v: boolean) {
  lock.locked = v;
  const app = document.getElementById('app');
  if (app) app.inert = v;
}

/** Credential belongs to this origin (passkeys are scoped to the host name). */
export function lockUsableHere(): boolean {
  const s = settings.security;
  return !!(s.lock && s.credentialId && (!s.credentialHost || s.credentialHost === location.hostname));
}

export function armLock(lockNow = true) {
  if (!lockUsableHere()) return;
  if (!mounted) {
    mounted = true;
    mount(LockScreen, { target: document.body });
    document.addEventListener('visibilitychange', onVisibility);
  }
  lock.armed = true;
  if (lockNow) setLocked(true);
}

export function disarmLock() {
  lock.armed = false;
  setLocked(false);
}

export function lockNow() {
  if (lock.armed) setLocked(true);
}

/** Verify and unlock. Returns an error message, null on success, or undefined when aborted. */
export async function unlock(signal?: AbortSignal): Promise<string | null | undefined> {
  if (signal?.aborted) return;
  const id = settings.security.credentialId;
  if (!id) {
    setLocked(false);
    return null;
  }
  try {
    const ok = await verifyPasskey(id, signal);
    if (signal?.aborted) return;
    if (!ok) return `${biometricName} didn’t verify you.`;
    setLocked(false);
    return null;
  } catch (e) {
    if (signal?.aborted) return;
    return passkeyError(e);
  }
}
