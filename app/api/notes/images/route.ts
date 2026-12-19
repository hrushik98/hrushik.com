import type { NextRequest } from "next/server"
import { requireUnlocked } from "@/lib/notes/auth"
import { MAX_IMAGE_BYTES, sniffImage } from "@/lib/notes/images"
import { getNotesStore } from "@/lib/notes/store"

const noStore = { "Cache-Control": "no-store" }

// Upload one image (multipart field "file"). Returns the URL to embed.
export async function POST(req: NextRequest) {
  const locked = await requireUnlocked()
  if (locked) return locked

  const form = await req.formData().catch(() => null)
  const file = form?.get("file")
  if (!(file instanceof Blob)) {
    return Response.json({ error: "no file" }, { status: 400, headers: noStore })
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return Response.json({ error: "image is over 20 MB" }, { status: 413, headers: noStore })
  }
  const data = Buffer.from(await file.arrayBuffer())
  const kind = sniffImage(data)
  if (!kind) {
    return Response.json({ error: "only png, jpeg, gif, webp and avif images" }, { status: 415, headers: noStore })
  }

  const name = `${crypto.randomUUID().replace(/-/g, "")}.${kind.ext}`
  await getNotesStore().saveImage(name, data, kind.type)
  return Response.json({ url: `/api/notes/images/${name}` }, { headers: noStore })
}
