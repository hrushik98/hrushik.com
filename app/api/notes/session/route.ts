import { NextResponse, type NextRequest } from "next/server"
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE,
  checkPassword,
  clearFailures,
  clientKey,
  lockedOutFor,
  newSessionToken,
  notesConfigured,
  recordFailure,
  sessionCookieOptions,
} from "@/lib/notes/auth"

const noStore = { "Cache-Control": "no-store" }

// Unlock: exchange the password for a session cookie.
export async function POST(req: NextRequest) {
  if (!notesConfigured()) {
    return NextResponse.json({ error: "notes are not set up" }, { status: 503, headers: noStore })
  }
  const key = clientKey(req.headers)
  const wait = lockedOutFor(key)
  if (wait > 0) {
    const minutes = Math.ceil(wait / 60_000)
    return NextResponse.json(
      { error: `too many tries - wait ${minutes} min` },
      { status: 429, headers: { ...noStore, "Retry-After": String(Math.ceil(wait / 1000)) } },
    )
  }

  const body = (await req.json().catch(() => null)) as { password?: unknown } | null
  const input = typeof body?.password === "string" ? body.password : ""
  if (!checkPassword(input)) {
    recordFailure(key)
    await new Promise((r) => setTimeout(r, 600))
    return NextResponse.json({ error: "wrong password" }, { status: 401, headers: noStore })
  }

  clearFailures(key)
  const res = NextResponse.json({ ok: true }, { headers: noStore })
  res.cookies.set(SESSION_COOKIE, newSessionToken(), { ...sessionCookieOptions, maxAge: SESSION_MAX_AGE })
  return res
}

// Lock: drop the session cookie.
export async function DELETE() {
  const res = NextResponse.json({ ok: true }, { headers: noStore })
  res.cookies.set(SESSION_COOKIE, "", { ...sessionCookieOptions, maxAge: 0 })
  return res
}
