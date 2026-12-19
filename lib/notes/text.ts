// Shared by the server (to store a title and preview with each note, so the
// list needs one storage call) and the client (to update the list as you type).

export type NoteMeta = {
  id: string
  title: string
  preview: string
  /** ISO timestamp of the last save. */
  updated: string
  /** Opaque storage version, used to detect edits from another device. */
  version: string
}

export type Note = NoteMeta & { body: string }

export const NOTE_ID_RE = /^[a-z0-9]{8,40}$/
export const MAX_NOTE_BYTES = 1024 * 1024

export function newNoteId(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 16)
}

// Turn one markdown line into plain text good enough for a list label.
function plain(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "") // images
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // links
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, "") // block markers
    .replace(/[*_~`]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

export function deriveTitleAndPreview(body: string): { title: string; preview: string } {
  const lines = body
    .split("\n")
    .filter((l) => !/^\s*(```|~~~|---+\s*$)/.test(l))
    .map(plain)
    .filter(Boolean)
  const title = (lines[0] ?? "").slice(0, 100)
  const preview = lines.slice(1).join(" ").slice(0, 140)
  return { title, preview }
}
