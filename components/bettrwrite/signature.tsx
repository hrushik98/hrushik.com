"use client"

import { useEffect, useRef, useState } from "react"
import { Key } from "./keycap"
import styles from "./bettrwrite.module.css"

/** The app corrects its own name, then undo brings it back. */
export function Signature() {
  const [stage, setStage] = useState<"name" | "selected" | "fixed">("name")
  const box = useRef<HTMLButtonElement>(null)
  const timers = useRef<number[]>([])

  const play = () => {
    timers.current.forEach(clearTimeout)
    const at = (ms: number, run: () => void) => window.setTimeout(run, ms)
    timers.current = [at(200, () => setStage("selected")), at(900, () => setStage("fixed")), at(2700, () => setStage("name"))]
  }

  useEffect(() => {
    const node = box.current
    if (!node) return
    const watch = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        play()
        watch.disconnect()
      }
    }, { threshold: 0.9 })
    watch.observe(node)
    return () => {
      watch.disconnect()
      timers.current.forEach(clearTimeout)
    }
  }, [])

  return (
    <>
      <button ref={box} type="button" className={styles.signature} data-stage={stage} onClick={play} aria-label="bettrWrite. Play the name joke again">
        <span aria-hidden>
          <span className={styles.sigName}>bett<span className={styles.sigE}>e</span>r</span><span className={styles.sigWrite}>Write</span>
        </span>
      </button>
      <p className={styles.sigNote}>
        Yes, it really tries to fix its own name. That&apos;s what <Key dark>Ctrl</Key> <Key dark>Alt</Key> <Key dark>Z</Key> is for.
      </p>
    </>
  )
}
