"use client"

import { usePresence } from "./use-presence"

export function PresenceBadge() {
  const { count, status } = usePresence()
  const live = status === "live" && count !== null
  const label =
    status === "offline"
      ? "reconnecting to everyone else"
      : count === null
        ? "finding everyone else"
        : `${count} keeping going right now`

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      title={label}
      className="inline-flex items-center gap-2 rounded-full border border-[#e3dacb] bg-white/55 px-3.5 py-1.5 text-[12px] text-neutral-500 shadow-[0_1px_0_rgba(255,255,255,0.7)_inset] backdrop-blur-sm"
    >
      <span className="relative flex size-1.5 shrink-0" aria-hidden>
        {live && (
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60 motion-reduce:animate-none" />
        )}
        <span
          className={`relative inline-flex size-1.5 rounded-full ${
            live ? "bg-emerald-500" : "bg-amber-400"
          }`}
        />
      </span>
      <span className="tabular-nums font-medium text-neutral-700">{count ?? "—"}</span>
      <span>keeping going right now</span>
    </div>
  )
}
