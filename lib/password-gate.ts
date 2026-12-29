import "server-only"
import { createHash, createHmac, timingSafeEqual } from "node:crypto"
import { cookies } from "next/headers"
import { NextResponse } from "next/server"

const noStore = { "Cache-Control": "private, no-store" }
const WINDOW_MS = 15 * 60 * 1000

function safeEqual(a: string, b: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest()
  return timingSafeEqual(digest(a), digest(b))
}

interface Gate {
  scope: string
  password: () => string | undefined
  path: string
  maxAge: number
}

// Each gate has a distinct signing context, cookie and per-instance attempt limit.
// Keep the v1 signature compatible with existing notes sessions.
export function passwordGate({ scope, password, path, maxAge }: Gate) {
  const name = `${scope}_session`
  const failures = new Map<string, { count: number; until: number }>()

  function sign(secret: string, expires: number) {
    const key = createHash("sha256").update(`${scope}-session-key:${secret}`).digest()
    return createHmac("sha256", key).update(`v1:${expires}`).digest("base64url")
  }

  async function isUnlocked() {
    const secret = password()
    const token = (await cookies()).get(name)?.value
    if (!secret || !token) return false
    const [raw, signature, extra] = token.split(".")
    const expires = Number(raw)
    if (extra !== undefined || !signature || !Number.isSafeInteger(expires) || expires <= Date.now() / 1000) return false
    return safeEqual(signature, sign(secret, expires))
  }

  function session(token: string) {
    const res = NextResponse.json({ ok: true }, { headers: noStore })
    res.cookies.set(name, token, {
      path,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: token ? maxAge : 0,
    })
    return res
  }

  async function unlock(req: Request) {
    const secret = password()
    if (!secret) return Response.json({ error: "Not configured" }, { status: 503, headers: noStore })
    if (!req.headers.get("content-type")?.startsWith("application/json")) {
      return new Response(null, { status: 415, headers: noStore })
    }
    const body = await req.json().catch(() => null)
    // Cloud Run appends the client address at the end of the forwarded chain.
    const client = req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "unknown"
    const now = Date.now()
    const attempts = failures.get(client)
    const recent = attempts && attempts.until > now ? attempts : { count: 0, until: now + WINDOW_MS }
    if (recent.count >= 5) {
      const seconds = Math.ceil((recent.until - now) / 1000)
      return Response.json(
        { error: `Too many tries. Wait ${Math.ceil(seconds / 60)} min.` },
        { status: 429, headers: { ...noStore, "Retry-After": String(seconds) } },
      )
    }

    if (typeof body?.password !== "string" || !safeEqual(body.password, secret)) {
      if (failures.size >= 10_000) failures.delete(failures.keys().next().value!)
      failures.set(client, { count: recent.count + 1, until: recent.until })
      await new Promise((resolve) => setTimeout(resolve, 600))
      return Response.json({ error: "Incorrect password" }, { status: 401, headers: noStore })
    }

    failures.delete(client)
    const expires = Math.floor(Date.now() / 1000) + maxAge
    return session(`${expires}.${sign(secret, expires)}`)
  }

  return {
    configured: () => Boolean(password()),
    isUnlocked,
    async requireUnlocked() {
      return (await isUnlocked()) ? null : Response.json({ error: "locked" }, { status: 401, headers: noStore })
    },
    unlock,
    lock: () => session(""),
  }
}
