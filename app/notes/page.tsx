import type { Metadata, Viewport } from "next"
import { connection } from "next/server"
import { isUnlocked, notesConfigured } from "@/lib/notes/auth"
import { getNotesStore } from "@/lib/notes/store"
import { NOTE_ID_RE } from "@/lib/notes/text"
import { NotesApp } from "@/components/notes/notes-app"
import { UnlockForm } from "@/components/notes/unlock-form"

export const metadata: Metadata = {
  title: "notes",
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
}

export default async function NotesPage({ searchParams }: PageProps<"/notes">) {
  // Render per request: the password and bucket only exist at runtime, so a
  // build-time prerender would bake in "not set up".
  await connection()
  if (!notesConfigured()) {
    return (
      <main className="flex min-h-dvh items-center justify-center px-6 text-[14px] text-neutral-500">
        notes are not set up on this server.
      </main>
    )
  }
  if (!(await isUnlocked())) return <UnlockForm />

  const { n } = await searchParams
  const store = getNotesStore()
  const requested = typeof n === "string" && NOTE_ID_RE.test(n) ? n : null
  const [notes, initialNote] = await Promise.all([
    store.list(),
    requested ? store.get(requested) : Promise.resolve(null),
  ])
  return <NotesApp initialNotes={notes} initialNote={initialNote} />
}
