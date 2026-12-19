"use client"

import { useCallback, useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from "react"
import { useRouter } from "next/navigation"
import { ArrowLeft, ImagePlus, Lock, Plus, Search, Trash2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { deriveTitleAndPreview, newNoteId, type Note, type NoteMeta } from "@/lib/notes/text"
import { NoteMarkdown } from "./note-markdown"

type Mode = "edit" | "preview"
type Status = "idle" | "loading" | "saving" | "saved" | "unsaved" | "offline" | "conflict"

/** The note open in the editor. version null: never saved. */
type Open = { id: string; body: string; version: string | null }

/**
 * Every keystroke is also kept in localStorage until the server has it, so a
 * dropped connection or a closed tab never loses text. base is the version the
 * edit started from: restoring a draft over a newer server copy surfaces as a
 * conflict instead of silently overwriting.
 */
type Draft = { body: string; base: string | null }
const DRAFT_PREFIX = "notes:draft:"
const MODE_KEY = "notes:mode"
const SAVE_DELAY_MS = 700
const RETRY_DELAY_MS = 4000

function readDraft(id: string): Draft | null {
  try {
    const raw = localStorage.getItem(DRAFT_PREFIX + id)
    return raw ? (JSON.parse(raw) as Draft) : null
  } catch {
    return null
  }
}
function writeDraft(id: string, draft: Draft) {
  try {
    localStorage.setItem(DRAFT_PREFIX + id, JSON.stringify(draft))
  } catch {
    // Storage full or disabled: the server copy is still the source of truth.
  }
}
function clearDraft(id: string) {
  try {
    localStorage.removeItem(DRAFT_PREFIX + id)
  } catch {}
}
function allDraftIds(): string[] {
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(DRAFT_PREFIX))
      .map((k) => k.slice(DRAFT_PREFIX.length))
  } catch {
    return []
  }
}

function localMeta(id: string, body: string): NoteMeta {
  return { id, ...deriveTitleAndPreview(body), updated: new Date().toISOString(), version: "" }
}

function upsert(list: NoteMeta[], meta: NoteMeta): NoteMeta[] {
  return [meta, ...list.filter((n) => n.id !== meta.id)]
}

function relativeTime(iso: string, now: number): string {
  const then = new Date(iso).getTime()
  const s = Math.max(0, (now - then) / 1000)
  if (s < 60) return "now"
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}d`
  const d = new Date(then)
  const sameYear = d.getFullYear() === new Date(now).getFullYear()
  return d
    .toLocaleDateString("en", { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) })
    .toLowerCase()
}

function setUrlNote(id: string | null, push: boolean) {
  const url = id ? `/notes?n=${id}` : "/notes"
  // Marks entries this app pushed, so "back" can pop them instead of stacking.
  if (push) history.pushState({ notesNote: true }, "", url)
  else history.replaceState(id ? history.state : null, "", url)
}

const STATUS_TEXT: Record<Status, string> = {
  idle: "",
  loading: "loading…",
  saving: "saving…",
  saved: "saved",
  unsaved: "unsaved",
  offline: "offline - will retry",
  conflict: "",
}

export function NotesApp({ initialNotes, initialNote }: { initialNotes: NoteMeta[]; initialNote: Note | null }) {
  const router = useRouter()
  const [notes, setNotes] = useState<NoteMeta[]>(initialNotes)
  const [open, setOpenState] = useState<Open | null>(
    initialNote && { id: initialNote.id, body: initialNote.body, version: initialNote.version },
  )
  const [status, setStatusState] = useState<Status>("idle")
  const [notice, setNotice] = useState<string | null>(null)
  const [conflictVersion, setConflictVersion] = useState<string | null>(null)
  const [mode, setModeState] = useState<Mode>("edit")
  const [query, setQuery] = useState("")
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  // Refs mirror what async code must read at the moment it runs.
  const openRef = useRef(open)
  const statusRef = useRef<Status>("idle")
  const dirtyRef = useRef(false)
  const inFlightRef = useRef<Promise<void> | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const setOpen = useCallback((next: Open | null) => {
    openRef.current = next
    setOpenState(next)
  }, [])

  const setStatus = useCallback((next: Status) => {
    statusRef.current = next
    setStatusState(next)
  }, [])

  const setMode = useCallback((next: Mode | ((m: Mode) => Mode)) => {
    setModeState((prev) => {
      const value = typeof next === "function" ? next(prev) : next
      try {
        localStorage.setItem(MODE_KEY, value)
      } catch {}
      return value
    })
  }, [])

  // Lets saveOnce schedule a retry through the latest flush.
  const flushRef = useRef<() => Promise<void>>(async () => {})

  const flash = useCallback((message: string) => {
    setNotice(message)
    setTimeout(() => setNotice((m) => (m === message ? null : m)), 4000)
  }, [])

  const onLocked = useCallback(() => router.refresh(), [router])

  // ---- saving -------------------------------------------------------------

  const saveOnce = useCallback(async () => {
    const note = openRef.current
    if (!note || !dirtyRef.current) return
    dirtyRef.current = false
    const sent = note.body
    setStatus("saving")
    try {
      const res = await fetch(`/api/notes/${note.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: sent, ifVersion: note.version }),
        // Lets a save started as the tab closes still reach the server.
        keepalive: sent.length < 60_000,
      })
      if (res.status === 401) {
        dirtyRef.current = true
        onLocked()
        return
      }
      if (res.status === 409) {
        dirtyRef.current = true
        const data = (await res.json()) as { current: NoteMeta | null }
        setConflictVersion(data.current?.version ?? null)
        setStatus("conflict")
        return
      }
      if (!res.ok) throw new Error(`save failed: ${res.status}`)
      const { meta } = (await res.json()) as { meta: NoteMeta }
      setNotes((list) => upsert(list, meta))
      const current = openRef.current
      if (current?.id === note.id) {
        setOpen({ ...current, version: meta.version })
        if (current.body === sent) clearDraft(note.id)
        else writeDraft(note.id, { body: current.body, base: meta.version })
      } else {
        clearDraft(note.id)
      }
      setStatus(dirtyRef.current ? "unsaved" : "saved")
    } catch {
      dirtyRef.current = true
      setStatus("offline")
      clearTimeout(timerRef.current)
      timerRef.current = setTimeout(() => void flushRef.current(), RETRY_DELAY_MS)
    }
  }, [onLocked, setOpen, setStatus])

  /** Save now, waiting for any save already running; resolves when settled. */
  const flush = useCallback(async (): Promise<void> => {
    clearTimeout(timerRef.current)
    while (inFlightRef.current) await inFlightRef.current
    if (!dirtyRef.current || statusRef.current === "conflict") return
    const run = saveOnce()
    inFlightRef.current = run
    try {
      await run
    } finally {
      inFlightRef.current = null
    }
    // Typing during the save left new changes behind: save those too.
    const after = statusRef.current as Status // may have changed during the await
    if (dirtyRef.current && after !== "conflict" && after !== "offline") {
      timerRef.current = setTimeout(() => void flushRef.current(), SAVE_DELAY_MS)
    }
  }, [saveOnce])

  useEffect(() => {
    flushRef.current = flush
  }, [flush])

  const scheduleSave = useCallback(() => {
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => void flush(), SAVE_DELAY_MS)
  }, [flush])

  const changeBody = useCallback(
    (body: string) => {
      const note = openRef.current
      if (!note) return
      setOpen({ ...note, body })
      dirtyRef.current = true
      writeDraft(note.id, { body, base: note.version })
      setNotes((list) => {
        const prev = list.find((n) => n.id === note.id)
        const meta = { ...(prev ?? localMeta(note.id, body)), ...deriveTitleAndPreview(body) }
        return list.map((n) => (n.id === note.id ? meta : n))
      })
      if (statusRef.current !== "conflict") {
        setStatus("unsaved")
        scheduleSave()
      }
    },
    [scheduleSave, setOpen, setStatus],
  )

  // ---- opening and closing notes -------------------------------------------

  /** Leave the open note: save it, or drop it if it was never written. */
  const leave = useCallback(async () => {
    const note = openRef.current
    if (!note) return
    if (note.version === null && note.body.trim() === "") {
      dirtyRef.current = false
      clearDraft(note.id)
      setNotes((list) => list.filter((n) => n.id !== note.id))
      return
    }
    await flush()
  }, [flush])

  const showNote = useCallback(
    (note: Open) => {
      // A local draft that differs from the server copy wins; if it was based
      // on an older version, saving it reports a conflict to resolve.
      const draft = readDraft(note.id)
      if (draft && draft.body !== note.body) {
        setOpen({ ...note, body: draft.body, version: draft.base })
        dirtyRef.current = true
        setStatus("unsaved")
        scheduleSave()
      } else {
        if (draft) clearDraft(note.id)
        setOpen(note)
        dirtyRef.current = false
        setStatus("idle")
      }
      setConflictVersion(null)
      setConfirmDelete(false)
    },
    [scheduleSave, setOpen, setStatus],
  )

  const fetchNote = useCallback(
    async (id: string): Promise<Note | null> => {
      const res = await fetch(`/api/notes/${id}`, { cache: "no-store" })
      if (res.status === 401) {
        onLocked()
        return null
      }
      if (!res.ok) return null
      return ((await res.json()) as { note: Note }).note
    },
    [onLocked],
  )

  const openNote = useCallback(
    async (id: string, { push = true } = {}) => {
      if (openRef.current?.id === id) return
      await leave()
      const wasOpen = openRef.current !== null
      const meta = notes.find((n) => n.id === id)
      if (meta?.version === "") {
        // Written here but never saved: it only exists as a local draft.
        showNote({ id, body: "", version: null })
      } else {
        setOpen({ id, body: "", version: null })
        setStatus("loading")
        const note = await fetchNote(id)
        if (openRef.current?.id !== id) return
        if (!note) {
          setOpen(null)
          setStatus("idle")
          flash("that note no longer exists")
          setNotes((list) => list.filter((n) => n.id !== id))
          setUrlNote(null, false)
          return
        }
        showNote({ id, body: note.body, version: note.version })
        if (!note.body.trim()) setMode("edit")
      }
      setUrlNote(id, push && !wasOpen)
    },
    [fetchNote, flash, leave, notes, setMode, setOpen, setStatus, showNote],
  )

  const closeNote = useCallback(async () => {
    await leave()
    setOpen(null)
    setStatus("idle")
    setConfirmDelete(false)
    setUrlNote(null, false)
  }, [leave, setOpen, setStatus])

  const createNote = useCallback(async () => {
    await leave()
    const wasOpen = openRef.current !== null
    const id = newNoteId()
    setNotes((list) => [localMeta(id, ""), ...list])
    setOpen({ id, body: "", version: null })
    dirtyRef.current = false
    setStatus("idle")
    setConflictVersion(null)
    setConfirmDelete(false)
    setMode("edit")
    setQuery("")
    setUrlNote(id, !wasOpen)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }, [leave, setMode, setOpen, setStatus])

  const deleteNote = useCallback(async () => {
    clearTimeout(timerRef.current)
    while (inFlightRef.current) await inFlightRef.current
    const note = openRef.current
    if (!note) return
    if (note.version !== null) {
      const res = await fetch(`/api/notes/${note.id}`, { method: "DELETE" }).catch(() => null)
      if (res?.status === 401) return onLocked()
      if (!res?.ok) return flash("could not delete - check your connection")
    }
    dirtyRef.current = false
    clearDraft(note.id)
    setNotes((list) => list.filter((n) => n.id !== note.id))
    setOpen(null)
    setStatus("idle")
    setConfirmDelete(false)
    setUrlNote(null, false)
  }, [flash, onLocked, setOpen, setStatus])

  const lock = useCallback(async () => {
    await leave()
    if (dirtyRef.current) {
      flash("can't lock yet: changes aren't saved (offline?)")
      return
    }
    // Drafts are note text; don't leave them behind on this device.
    for (const id of allDraftIds()) clearDraft(id)
    await fetch("/api/notes/session", { method: "DELETE" }).catch(() => null)
    router.refresh()
  }, [flash, leave, router])

  // ---- conflicts -----------------------------------------------------------

  const keepMine = useCallback(() => {
    const note = openRef.current
    if (!note) return
    setOpen({ ...note, version: conflictVersion })
    writeDraft(note.id, { body: note.body, base: conflictVersion })
    dirtyRef.current = true
    setConflictVersion(null)
    setStatus("unsaved")
    void flush()
  }, [conflictVersion, flush, setOpen, setStatus])

  const loadTheirs = useCallback(async () => {
    const note = openRef.current
    if (!note) return
    const fresh = await fetchNote(note.id)
    if (!fresh || openRef.current?.id !== note.id) return
    clearDraft(note.id)
    dirtyRef.current = false
    setConflictVersion(null)
    setOpen({ id: fresh.id, body: fresh.body, version: fresh.version })
    setNotes((list) => upsert(list, { ...fresh }))
    setStatus("saved")
  }, [fetchNote, setOpen, setStatus])

  // ---- images ------------------------------------------------------------

  const insertText = useCallback(
    (text: string) => {
      const ta = textareaRef.current
      if (!ta) {
        const note = openRef.current
        if (note) changeBody(note.body + text)
        return
      }
      ta.focus()
      // execCommand keeps the insert on the native undo stack.
      if (!document.execCommand("insertText", false, text)) {
        ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, "end")
        changeBody(ta.value)
      }
    },
    [changeBody],
  )

  const replaceInNote = useCallback(
    async (id: string, from: string, to: string) => {
      const note = openRef.current
      if (note?.id === id) {
        if (!note.body.includes(from)) return
        const ta = textareaRef.current
        const at = note.body.indexOf(from)
        const caret = ta ? [ta.selectionStart, ta.selectionEnd] : null
        changeBody(note.body.replace(from, to))
        if (ta && caret && document.activeElement === ta) {
          const shift = (pos: number) => (pos > at ? pos + to.length - from.length : pos)
          requestAnimationFrame(() => ta.setSelectionRange(shift(caret[0]), shift(caret[1])))
        }
        return
      }
      // The note was closed while the image uploaded: patch the saved copy.
      const saved = await fetchNote(id)
      if (!saved?.body.includes(from)) return
      const res = await fetch(`/api/notes/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: saved.body.replace(from, to), ifVersion: saved.version }),
      })
      if (res.ok) {
        const { meta } = (await res.json()) as { meta: NoteMeta }
        setNotes((list) => upsert(list, meta))
      }
    },
    [changeBody, fetchNote],
  )

  const uploadImages = useCallback(
    async (files: File[]) => {
      const note = openRef.current
      if (!note || files.length === 0) return
      // In preview there is no textarea: insertText appends to the note instead.
      if (mode === "preview") setMode("edit")
      await Promise.all(
        files.map(async (file) => {
          const token = Math.random().toString(36).slice(2, 10)
          const placeholder = `![uploading ${token}…]()`
          // Put each image on its own line.
          const ta = textareaRef.current
          const before = ta ? ta.value.slice(0, ta.selectionStart) : (openRef.current?.body ?? "")
          insertText(`${before === "" || before.endsWith("\n") ? "" : "\n"}${placeholder}\n`)
          let replacement = ""
          try {
            const form = new FormData()
            form.append("file", file)
            const res = await fetch("/api/notes/images", { method: "POST", body: form })
            if (res.status === 401) onLocked()
            const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string }
            if (!res.ok || !data.url) throw new Error(data.error ?? "upload failed")
            replacement = `![image](${data.url})`
          } catch (err) {
            flash(`image not added: ${err instanceof Error ? err.message : "upload failed"}`)
          }
          await replaceInNote(note.id, replacement ? placeholder : `${placeholder}\n`, replacement)
        }),
      )
    },
    [flash, insertText, mode, onLocked, replaceInNote, setMode],
  )

  const imageFiles = (list: FileList | null | undefined) =>
    Array.from(list ?? []).filter((f) => f.type.startsWith("image/"))

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFiles(e.clipboardData.files)
    if (files.length === 0) return
    e.preventDefault()
    void uploadImages(files)
  }

  const onDrop = (e: DragEvent) => {
    setDragging(false)
    const files = imageFiles(e.dataTransfer.files)
    if (files.length === 0) return
    e.preventDefault()
    void uploadImages(files)
  }

  // ---- effects -----------------------------------------------------------

  // Restore the preferred mode, and drafts of notes that never reached the
  // server (written offline, then the tab closed).
  useEffect(() => {
    // localStorage only exists in the browser, so this can't be initial state
    // without a hydration mismatch; restoring it once after mount is the point.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (localStorage.getItem(MODE_KEY) === "preview" && initialNote?.body.trim() !== "") setModeState("preview")
    const known = new Set(initialNotes.map((n) => n.id))
    const orphans = allDraftIds()
      .filter((id) => !known.has(id))
      .map((id) => ({ id, draft: readDraft(id) }))
      .filter((d): d is { id: string; draft: Draft } => d.draft?.base === null && !!d.draft.body.trim())
    if (orphans.length) setNotes((list) => [...orphans.map((o) => localMeta(o.id, o.draft.body)), ...list])
    if (initialNote) showNote({ id: initialNote.id, body: initialNote.body, version: initialNote.version })
    else if (new URLSearchParams(location.search).get("n")) setUrlNote(null, false)
    // Mount only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Pick up edits made on other devices when this tab comes back into view,
  // and save before it goes away.
  useEffect(() => {
    async function refresh() {
      setNow(Date.now())
      const res = await fetch("/api/notes", { cache: "no-store" }).catch(() => null)
      if (res?.status === 401) return onLocked()
      if (!res?.ok) return
      const { notes: server } = (await res.json()) as { notes: NoteMeta[] }
      const onServer = new Set(server.map((n) => n.id))
      setNotes((list) => [...list.filter((n) => n.version === "" && !onServer.has(n.id)), ...server])
      const note = openRef.current
      const fresh = note && server.find((n) => n.id === note.id)
      if (note && fresh && note.version !== null && fresh.version !== note.version && !dirtyRef.current) {
        const full = await fetchNote(note.id)
        if (full && openRef.current?.id === note.id && !dirtyRef.current) {
          setOpen({ id: full.id, body: full.body, version: full.version })
        }
      }
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") void flush()
      else void refresh()
    }
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (!dirtyRef.current) return
      void flush()
      e.preventDefault()
    }
    document.addEventListener("visibilitychange", onVisibility)
    window.addEventListener("beforeunload", onBeforeUnload)
    const tick = setInterval(() => setNow(Date.now()), 60_000)
    return () => {
      document.removeEventListener("visibilitychange", onVisibility)
      window.removeEventListener("beforeunload", onBeforeUnload)
      clearInterval(tick)
    }
  }, [fetchNote, flush, onLocked, setOpen])

  // Browser back/forward moves between the list and a note.
  useEffect(() => {
    function onPop() {
      const id = new URLSearchParams(location.search).get("n")
      if (id) void openNote(id, { push: false })
      else void closeNote()
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [closeNote, openNote])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey
      if (!mod || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === "s") {
        e.preventDefault()
        void flush()
      } else if (key === "e" && openRef.current) {
        e.preventDefault()
        setMode((m) => (m === "edit" ? "preview" : "edit"))
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [flush, setMode])

  useEffect(() => {
    if (mode === "edit" && open) textareaRef.current?.focus({ preventScroll: true })
    // Focus when the note or mode changes, not on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, open?.id])

  // ---- render ------------------------------------------------------------

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return notes
    return notes.filter((n) => `${n.title} ${n.preview}`.toLowerCase().includes(q))
  }, [notes, query])

  const statusText = notice ?? STATUS_TEXT[status]

  return (
    <div className="flex h-dvh overflow-hidden bg-white text-neutral-700">
      {/* Note list */}
      <aside
        className={cn(
          "w-full flex-col border-neutral-100 md:flex md:w-[280px] md:shrink-0 md:border-r",
          open ? "hidden" : "flex",
        )}
      >
        <div className="flex h-12 shrink-0 items-center justify-between pl-4 pr-2">
          <h1 className="text-[15px] font-semibold text-neutral-900">notes</h1>
          <div className="flex items-center gap-0.5">
            <IconButton label="lock notes" onClick={() => void lock()}>
              <Lock className="size-4" />
            </IconButton>
            <IconButton label="new note" onClick={() => void createNote()}>
              <Plus className="size-[18px]" />
            </IconButton>
          </div>
        </div>
        <div className="px-3 pb-2">
          <label className="flex items-center gap-2 rounded-md bg-neutral-100/70 px-2.5 py-1.5 text-neutral-400 focus-within:bg-neutral-100">
            <Search className="size-3.5 shrink-0" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="search"
              aria-label="search notes"
              className="w-full bg-transparent text-base text-neutral-900 outline-none placeholder:text-neutral-400 md:text-[14px]"
            />
          </label>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
          {visible.map((n) => (
            <li key={n.id}>
              <button
                type="button"
                onClick={() => void openNote(n.id)}
                className={cn(
                  "block w-full rounded-md px-2.5 py-2 text-left transition-colors",
                  open?.id === n.id ? "bg-neutral-100" : "hover:bg-neutral-50",
                )}
              >
                <span className="flex items-baseline justify-between gap-3">
                  <span className={cn("truncate text-[14px] font-medium", n.title ? "text-neutral-900" : "text-neutral-400")}>
                    {n.title || "untitled"}
                  </span>
                  <span className="shrink-0 text-[12px] tabular-nums text-neutral-400">
                    {n.version === "" ? "draft" : relativeTime(n.updated, now)}
                  </span>
                </span>
                {n.preview && <span className="mt-0.5 block truncate text-[13px] text-neutral-500">{n.preview}</span>}
              </button>
            </li>
          ))}
          {visible.length === 0 && (
            <li className="px-2.5 py-6 text-center text-[13px] text-neutral-400">
              {query ? "no matching notes" : "no notes yet"}
            </li>
          )}
        </ul>
      </aside>

      {/* Editor */}
      <section className={cn("min-w-0 flex-1 flex-col md:flex", open ? "flex" : "hidden")}>
        {open ? (
          <>
            <div className="flex h-12 shrink-0 items-center gap-2 border-b border-neutral-100 px-2 md:px-4">
              <button
                type="button"
                onClick={() => (history.state?.notesNote ? history.back() : void closeNote())}
                className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[14px] text-neutral-500 transition-colors hover:text-neutral-900 md:hidden"
              >
                <ArrowLeft className="size-4" />
                notes
              </button>
              <span
                aria-live="polite"
                className={cn(
                  "min-w-0 flex-1 truncate text-[13px]",
                  notice || status === "offline" ? "text-amber-700" : "text-neutral-400",
                )}
              >
                {statusText}
              </span>
              {confirmDelete ? (
                <div className="flex items-center gap-1 text-[13px]">
                  <span className="mr-1 text-neutral-500">delete this note?</span>
                  <button
                    type="button"
                    onClick={() => void deleteNote()}
                    className="rounded-md bg-red-600 px-2.5 py-1 font-medium text-white transition-colors hover:bg-red-700"
                  >
                    delete
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDelete(false)}
                    className="rounded-md px-2.5 py-1 text-neutral-600 transition-colors hover:bg-neutral-100"
                  >
                    cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <IconButton label="add image" onClick={() => fileInputRef.current?.click()}>
                    <ImagePlus className="size-4" />
                  </IconButton>
                  <div className="flex rounded-md bg-neutral-100 p-0.5 text-[13px]" role="group" aria-label="view">
                    {(["edit", "preview"] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={mode === m}
                        onClick={() => setMode(m)}
                        className={cn(
                          "rounded px-2.5 py-1 transition-colors",
                          mode === m ? "bg-white text-neutral-900 shadow-sm" : "text-neutral-500 hover:text-neutral-900",
                        )}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <IconButton label="delete note" onClick={() => setConfirmDelete(true)}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                multiple
                hidden
                onChange={(e) => {
                  void uploadImages(imageFiles(e.target.files))
                  e.target.value = ""
                }}
              />
            </div>

            {status === "conflict" && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-[13px] text-amber-900">
                <span className="flex-1">this note was changed on another device.</span>
                <button
                  type="button"
                  onClick={() => void loadTheirs()}
                  className="rounded-md px-2.5 py-1 font-medium transition-colors hover:bg-amber-100"
                >
                  load that version
                </button>
                <button
                  type="button"
                  onClick={keepMine}
                  className="rounded-md bg-amber-900 px-2.5 py-1 font-medium text-white transition-colors hover:bg-amber-800"
                >
                  keep mine
                </button>
              </div>
            )}

            <div
              className="relative min-h-0 flex-1"
              onDragOver={(e) => {
                if (Array.from(e.dataTransfer.types).includes("Files")) {
                  e.preventDefault()
                  setDragging(true)
                }
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false)
              }}
              onDrop={onDrop}
            >
              {status === "loading" ? null : mode === "edit" ? (
                <textarea
                  ref={textareaRef}
                  value={open.body}
                  onChange={(e) => changeBody(e.target.value)}
                  onPaste={onPaste}
                  placeholder={"start typing… markdown works.\npaste, drop or add images."}
                  aria-label="note"
                  spellCheck
                  className="notes-pad block h-full w-full resize-none bg-transparent py-6 text-base leading-7 text-neutral-800 md:text-[15px] outline-none placeholder:text-neutral-300"
                />
              ) : (
                <div className="notes-pad h-full overflow-y-auto py-6">
                  {open.body.trim() ? (
                    <NoteMarkdown content={open.body} />
                  ) : (
                    <p className="text-[15px] text-neutral-300">nothing here yet.</p>
                  )}
                </div>
              )}
              {dragging && (
                <div className="pointer-events-none absolute inset-3 flex items-center justify-center rounded-xl border-2 border-dashed border-neutral-300 bg-white/80 text-[14px] text-neutral-500">
                  drop images to add them
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[14px] text-neutral-400">
            {notice && <p className="text-amber-700">{notice}</p>}
            <p>pick a note, or</p>
            <button
              type="button"
              onClick={() => void createNote()}
              className="rounded-md bg-neutral-900 px-3 py-1.5 font-medium text-white transition-colors hover:bg-neutral-700"
            >
              new note
            </button>
          </div>
        )}
      </section>
    </div>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex size-8 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900"
    >
      {children}
    </button>
  )
}
