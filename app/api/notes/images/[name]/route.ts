import type { NextRequest } from "next/server"
import { requireUnlocked } from "@/lib/notes/auth"
import { IMAGE_NAME_RE } from "@/lib/notes/images"
import { getNotesStore } from "@/lib/notes/store"

export async function GET(req: NextRequest, ctx: RouteContext<"/api/notes/images/[name]">) {
  const locked = await requireUnlocked()
  if (locked) return locked
  const { name } = await ctx.params
  if (!IMAGE_NAME_RE.test(name)) return new Response("not found", { status: 404 })

  // Names are random and never reused, so the name is a strong ETag. The
  // browser revalidates every view (no-cache), which re-checks the session:
  // once the notes are locked, cached images stop showing too.
  const etag = `"${name}"`
  const headers = { ETag: etag, "Cache-Control": "private, no-cache" }
  if (req.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers })

  const image = await getNotesStore().getImage(name)
  if (!image) return new Response("not found", { status: 404 })
  return new Response(new Uint8Array(image.data), {
    headers: { ...headers, "Content-Type": image.contentType, "X-Content-Type-Options": "nosniff" },
  })
}
