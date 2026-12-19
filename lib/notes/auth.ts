import "server-only"
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { cookies } from "next/headers"

// One password (NOTES_PASSWORD, from Secret Manager in production) unlocks the
// notes. Unlocking sets an HttpOnly cookie holding an expiry signed with a key
// derived from that password, so changing the password locks every device.

export const SESSION_COOKIE = "notes_session"
export const SESSION_MAX_AGE = 60 * 60 * 24 * 30 // 30 days

function password(): string | null {
  return process.env.NOTES_PASSWORD || null
}

export function notesConfigured(): boolean {
  return password() !== null
}

function sign(pw: string, expires: number): string {
  const key = createHash("sha256").update(`notes-session-key:${pw}`).digest()
  return createHmac("sha256", key).update(`v1:${expires}`).digest("base64url")
}

function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest()
  const hb = createHash("sha256").update(b).digest()
  return timingSafeEqual(ha, hb)
}

export function checkPassword(input: string): boolean {
  const pw = password()
  return pw !== null && safeEqual(input, pw)
}

export function newSessionToken(): string {
  const pw = password()
  if (!pw) throw new Error("NOTES_PASSWORD is not set")
  const expires = Math.floor(Date.now() / 1000) + SESSION_MAX_AGE
  return `${expires}.${sign(pw, expires)}`
}

function validToken(token: string | undefined): boolean {
  const pw = password()
  if (!pw || !token) return false
  const [rawExpires, sig] = token.split(".")
  const expires = Number(rawExpires)
  if (!Number.isInteger(expires) || !sig || expires < Date.now() / 1000) return false
  return safeEqual(sig, sign(pw, expires))
}

export async function isUnlocked(): Promise<boolean> {
  const jar = await cookies()
  return validToken(jar.get(SESSION_COOKIE)?.value)
}

export const sessionCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
}

// Failed unlocks per client, per server instance: 5 tries, then a 15 minute
// wait. Cloud Run runs at most a few instances, so this caps guessing hard.
const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILURES = 5
const failures = new Map<string, { count: number; first: number }>()

export function clientKey(headers: Headers): string {
  // Cloud Run's front end appends the real client address last.
  const forwarded = headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean)
  return forwarded?.at(-1) ?? "unknown"
}

export function lockedOutFor(key: string): number {
  const entry = failures.get(key)
  if (!entry) return 0
  const left = entry.first + WINDOW_MS - Date.now()
  if (left <= 0) {
    failures.delete(key)
    return 0
  }
  return entry.count >= MAX_FAILURES ? left : 0
}

export function recordFailure(key: string) {
  const now = Date.now()
  const entry = failures.get(key)
  if (!entry || entry.first + WINDOW_MS < now) failures.set(key, { count: 1, first: now })
  else entry.count += 1
  if (failures.size > 10_000) failures.clear()
}

export function clearFailures(key: string) {
  failures.delete(key)
}

/** For route handlers: a 401 response when locked, otherwise null. */
export async function requireUnlocked(): Promise<Response | null> {
  if (await isUnlocked()) return null
  return Response.json({ error: "locked" }, { status: 401, headers: { "Cache-Control": "no-store" } })
}
