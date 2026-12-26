"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Keycap } from "./keycap"
import styles from "./bettrwrite.module.css"

const KEYS = ["Ctrl", "Alt", "E"] as const
type KeyName = (typeof KEYS)[number]
type Stage = "typo" | "selected" | "fixed"

/** The headline has a typo, and the hotkey fixes it: by itself once, then on every press. */
export function Hero({ children }: { children: React.ReactNode }) {
  const [stage, setStage] = useState<Stage>("typo")
  const [down, setDown] = useState<KeyName[]>([])
  const timers = useRef<number[]>([])
  const caps = useRef<HTMLDivElement>(null)

  const play = useCallback((delay: number) => {
    timers.current.forEach(clearTimeout)
    const at = (ms: number, run: () => void) => window.setTimeout(run, delay + ms)
    timers.current = [
      at(0, () => setStage("selected")),
      at(480, () => setDown(["Ctrl"])),
      at(630, () => setDown(["Ctrl", "Alt"])),
      at(780, () => setDown(["Ctrl", "Alt", "E"])),
      at(1050, () => setStage("fixed")),
      at(1300, () => setDown([])),
    ]
  }, [])

  const press = useCallback(() => {
    setStage("typo")
    play(450)
  }, [play])

  useEffect(() => {
    play(1500)
    return () => timers.current.forEach(clearTimeout)
  }, [play])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.code === "KeyE" && !event.repeat) {
        event.preventDefault()
        press()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [press])

  useEffect(() => {
    if (!window.matchMedia("(hover: hover)").matches) return
    const onMove = (event: PointerEvent) => {
      caps.current?.querySelectorAll<HTMLElement>("button").forEach((cap) => {
        const box = cap.getBoundingClientRect()
        const x = event.clientX - (box.left + box.width / 2)
        const y = event.clientY - (box.top + box.height * 0.42)
        const far = Math.hypot(x, y) || 1
        const reach = Math.min(1, far / 160) * 11
        cap.style.setProperty("--look-x", `${(x / far) * reach}px`)
        cap.style.setProperty("--look-y", `${(y / far) * reach}px`)
      })
    }
    window.addEventListener("pointermove", onMove, { passive: true })
    return () => window.removeEventListener("pointermove", onMove)
  }, [])

  return (
    <>
      <h1 className={styles.h1}>
        <span className="sr-only">Write it wrong. Fix it in one hotkey.</span>
        <span aria-hidden className={styles.typoLine} data-stage={stage}>
          Write it{" "}
          <span className={styles.swap}>
            <span className={styles.wrongWord}>rong</span>
            <span className={styles.rightWord}>wrong</span>
          </span>
          .
        </span>
        <span aria-hidden className={styles.h1Second}>
          Fix it in <span className={styles.blueText}>one hotkey.</span>
        </span>
      </h1>
      {children}
      <div ref={caps} className={styles.caps} role="group" aria-label="Press the hotkey to fix the headline">
        {KEYS.map((name) => (
          <button key={name} type="button" className={styles.cap} data-down={down.includes(name)} onClick={press} aria-label={`${name} key: fix the headline`}>
            <Keycap name={name} />
          </button>
        ))}
      </div>
      <p className={styles.capsHint}>
        <span className={styles.finePointer}>Press us. Ctrl+Alt+E on your keyboard works too.</span>
        <span className={styles.coarsePointer}>Tap us. We fix the headline.</span>
      </p>
    </>
  )
}
