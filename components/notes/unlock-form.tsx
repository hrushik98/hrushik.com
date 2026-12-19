"use client"

import { useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"

export function UnlockForm() {
  const router = useRouter()
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy || !password) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/notes/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      })
      if (res.ok) {
        router.refresh()
        return
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      setError(data.error ?? "could not unlock")
      setPassword("")
    } catch {
      setError("network error - try again")
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-6">
      <form onSubmit={submit} className="w-full max-w-[280px]">
        <h1 className="text-[15px] font-semibold text-neutral-900">notes</h1>
        <p className="mt-1 text-[13px] text-neutral-400">locked</p>
        {/* Lets password managers file the password under a name. */}
        <input type="text" name="username" autoComplete="username" value="notes" readOnly hidden />
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder="password"
          aria-label="password"
          className="mt-6 w-full rounded-md border border-neutral-200 px-3 py-2 text-base text-neutral-900 md:text-[15px] outline-none transition-colors placeholder:text-neutral-400 focus:border-neutral-400"
        />
        <button
          type="submit"
          disabled={busy || !password}
          className="mt-3 w-full rounded-md bg-neutral-900 px-3 py-2 text-[14px] font-medium text-white transition-colors hover:bg-neutral-700 disabled:bg-neutral-300"
        >
          {busy ? "unlocking…" : "unlock"}
        </button>
        <p role="alert" className="mt-3 h-5 text-[13px] text-red-600">
          {error}
        </p>
      </form>
    </main>
  )
}
