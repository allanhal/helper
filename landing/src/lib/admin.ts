import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

// The password may be short, so guessing is what has to be prevented. Sessions are random and
// kept in memory: a cookie derived from the password could be used to work the password out.

export const SESSION_COOKIE = "helper-admin";
export const SESSION_SECONDS = 30 * 24 * 3600;

const WINDOW_MS = 3_600_000;
const MAX_FAILURES_PER_ADDRESS = 5;
const MAX_FAILURES = 30; // from everywhere, since addresses are cheap

const shared = globalThis as typeof globalThis & {
  adminState?: { sessions: Map<string, number>; failures: { address: string; at: number }[] };
};
const state = (shared.adminState ??= { sessions: new Map(), failures: [] });

const hash = (text: string) => createHash("sha256").update(text).digest();

export type LoginResult = { ok: true; token: string } | { ok: false; reason: "wrong" | "locked" | "off" };

export function logIn(password: string, address: string): LoginResult {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected) return { ok: false, reason: "off" };
  const now = Date.now();
  state.failures = state.failures.filter((f) => now - f.at < WINDOW_MS);
  const own = state.failures.filter((f) => f.address === address).length;
  if (own >= MAX_FAILURES_PER_ADDRESS || state.failures.length >= MAX_FAILURES) return { ok: false, reason: "locked" };
  if (!timingSafeEqual(hash(password), hash(expected))) {
    state.failures.push({ address, at: now });
    return { ok: false, reason: "wrong" };
  }
  const token = randomBytes(32).toString("hex");
  state.sessions.set(token, now + SESSION_SECONDS * 1000);
  return { ok: true, token };
}

export function isLoggedIn(token: string | undefined): boolean {
  const expires = token ? state.sessions.get(token) : undefined;
  return expires !== undefined && expires > Date.now();
}

export function logOut(token: string | undefined) {
  if (token) state.sessions.delete(token);
}
