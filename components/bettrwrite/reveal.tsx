"use client"

import { Fragment, useEffect, useRef } from "react"
import { Key } from "./keycap"
import styles from "./bettrwrite.module.css"

/** A paragraph whose words light up while it scrolls by. Words in [brackets] are keys. */
export function Reveal({ text }: { text: string }) {
  const box = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    const node = box.current
    if (!node || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return
    const words = [...node.querySelectorAll<HTMLElement>("[data-word]")]
    let frame = 0
    const paint = () => {
      frame = 0
      const { top, height } = node.getBoundingClientRect()
      const view = window.innerHeight
      const lit = ((view * 0.82 - top) / (height + view * 0.22)) * words.length
      words.forEach((word, i) => word.toggleAttribute("data-dim", i >= lit))
    }
    const onScroll = () => {
      frame ||= requestAnimationFrame(paint)
    }
    paint()
    window.addEventListener("scroll", onScroll, { passive: true })
    window.addEventListener("resize", onScroll)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("scroll", onScroll)
      window.removeEventListener("resize", onScroll)
    }
  }, [])

  return (
    <p ref={box} className={styles.reveal}>
      {text.split(" ").map((word, i) => {
        const key = word.match(/^\[(.+)\](.*)$/)
        return (
          <Fragment key={i}>
            <span data-word className={styles.word}>{key ? <><Key>{key[1]}</Key>{key[2]}</> : word}</span>{" "}
          </Fragment>
        )
      })}
    </p>
  )
}
