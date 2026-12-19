import { requireUnlocked } from "@/lib/notes/auth"
import { getNotesStore } from "@/lib/notes/store"

export async function GET() {
  const locked = await requireUnlocked()
  if (locked) return locked
  const notes = await getNotesStore().list()
  return Response.json({ notes }, { headers: { "Cache-Control": "no-store" } })
}
