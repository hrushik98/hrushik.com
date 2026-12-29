import { Storage } from "@google-cloud/storage"
import { focus } from "@/lib/focus/auth"
import { audioRange } from "@/lib/focus/range"

const storage = new Storage()
const noStore = { "Cache-Control": "private, no-store" }

async function stream(req: Request) {
  const locked = await focus.requireUnlocked()
  if (locked) return locked

  const bucket = process.env.FOCUS_BUCKET
  if (!bucket) return new Response(null, { status: 503, headers: noStore })
  const file = storage.bucket(bucket).file("tokyo-hour.mp3")
  const [meta] = await file.getMetadata()
  const size = Number(meta.size)
  const headers = new Headers({ ...noStore, "Accept-Ranges": "bytes", "Content-Type": "audio/mpeg" })
  const requested = req.headers.get("range")
  const range = requested && req.method === "GET" ? audioRange(requested, size) : undefined
  if (range === null) {
    headers.set("Content-Range", `bytes */${size}`)
    return new Response(null, { status: 416, headers })
  }
  if (range) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`)
  headers.set("Content-Length", String(range ? range.end - range.start + 1 : size))
  if (req.method === "HEAD") return new Response(null, { headers })

  // A seek or tab close can cancel the response with a read still in flight.
  const source = file.createReadStream(range)
  const chunks = source[Symbol.asyncIterator]()
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await chunks.next()
      if (cancelled) return
      if (chunk.done) controller.close()
      else controller.enqueue(chunk.value)
    },
    cancel() {
      cancelled = true
      source.destroy()
    },
  })
  return new Response(body, { status: range ? 206 : 200, headers })
}

export const GET = stream
export const HEAD = stream
