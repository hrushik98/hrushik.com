"use client"

import { useState } from "react"
import styles from "./bettrwrite.module.css"

export type Way = { id: string; name: string; lines: string[]; note?: string }

export function Install({ ways }: { ways: Way[] }) {
  const [open, setOpen] = useState(ways[0].id)
  const [copied, setCopied] = useState(false)
  const way = ways.find((w) => w.id === open) ?? ways[0]

  const copy = async () => {
    await navigator.clipboard.writeText(way.lines.join("\n"))
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className={styles.terminal}>
      <div className={styles.terminalBar}>
        {ways.length > 1 ? (
          <div className={styles.tabs}>
            {ways.map((w) => (
              <button key={w.id} type="button" aria-pressed={w.id === way.id} onClick={() => setOpen(w.id)}>{w.name}</button>
            ))}
          </div>
        ) : (
          <span className={styles.terminalName}>{way.name}</span>
        )}
        <button type="button" className={styles.copy} onClick={copy}>
          <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre tabIndex={0}>
        {way.lines.map((line) => (
          <code key={line}><i aria-hidden>$ </i>{line}{"\n"}</code>
        ))}
      </pre>
      {way.note ? <p>{way.note}</p> : null}
    </div>
  )
}
