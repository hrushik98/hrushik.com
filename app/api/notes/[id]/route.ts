import type { NextRequest } from "next/server"
import { requireUnlocked } from "@/lib/notes/auth"
import { ConflictError, getNotesStore } from "@/lib/notes/store"
import { MAX_NOTE_BYTES, NOTE_ID_RE } from "@/lib/notes/text"

const noStore = { "Cache-Control": "no-store" }

function badId() {
  return Response.json({ error: "bad note id" }, { status: 400, headers: noStore })
}

export async function GET(_req: NextRequest, ctx: RouteContext<"/api/notes/[id]">) {
  const locked = await requireUnlocked()
  if (locked) return locked
  const { id } = await ctx.params
  if (!NOTE_ID_RE.test(id)) return badId()
  const note = await getNotesStore().get(id)
  if (!note) return Response.json({ error: "not found" }, { status: 404, headers: noStore })
  return Response.json({ note }, { headers: noStore })
}

// Save. Body: { body: string, ifVersion?: string | null }. ifVersion null means
// "create", a string means "only if nobody saved since", absent means overwrite.
export async function PUT(req: NextRequest, ctx: RouteContext<"/api/notes/[id]">) {
  const locked = await requireUnlocked()
  if (locked) return locked
  const { id } = await ctx.params
  if (!NOTE_ID_RE.test(id)) return badId()

  const payload = (await req.json().catch(() => null)) as { body?: unknown; ifVersion?: unknown } | null
  const body = payload?.body
  const ifVersion = payload && "ifVersion" in payload ? payload.ifVersion : undefined
  if (typeof body !== "string" || !(ifVersion === undefined || ifVersion === null || typeof ifVersion === "string")) {
    return Response.json({ error: "bad request" }, { status: 400, headers: noStore })
  }
  if (Buffer.byteLength(body) > MAX_NOTE_BYTES) {
    return Response.json({ error: "note is too long" }, { status: 413, headers: noStore })
  }

  try {
    const meta = await getNotesStore().save(id, body, { ifVersion })
    return Response.json({ meta }, { headers: noStore })
  } catch (err) {
    if (err instanceof ConflictError) {
      return Response.json({ error: "conflict", current: err.current }, { status: 409, headers: noStore })
    }
    throw err
  }
}

export async function DELETE(_req: NextRequest, ctx: RouteContext<"/api/notes/[id]">) {
  const locked = await requireUnlocked()
  if (locked) return locked
  const { id } = await ctx.params
  if (!NOTE_ID_RE.test(id)) return badId()
  await getNotesStore().remove(id)
  return Response.json({ ok: true }, { headers: noStore })
}
