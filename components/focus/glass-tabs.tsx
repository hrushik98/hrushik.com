"use client"

import { useLayoutEffect, useRef } from "react"
import s from "./glass-tabs.module.css"

interface Props<T extends string> {
  label: string
  items: readonly T[]
  value: T
  select: (value: T) => void
  compact?: boolean
  disabled?: boolean
}

export function GlassTabs<T extends string>({ label, items, value, select, compact, disabled }: Props<T>) {
  const group = useRef<HTMLDivElement>(null)
  const glass = useRef<HTMLSpanElement>(null)
  const active = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const holder = group.current!
    const bubble = glass.current!
    const target = active.current!
    const align = () => {
      bubble.style.left = target.offsetLeft + "px"
      bubble.style.width = target.offsetWidth + "px"
    }

    // Measure the *current* shape before cancelling so repeated taps redirect
    // the moving lens without snapping back to the previous button.
    const old = bubble.getBoundingClientRect()
    const from = old.left - holder.getBoundingClientRect().left - holder.clientLeft
    const to = target.offsetLeft
    const width = target.offsetWidth
    const distance = to - from
    bubble.getAnimations().forEach((motion) => motion.cancel())
    align()
    if (old.width && Math.abs(distance) > 1 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const stretch = Math.min(52, Math.abs(distance)*.33)
      const middle = (old.width + width)/2 + stretch
      const frames = [
        { left: from + "px", width: old.width + "px", transform: "scaleY(1)" },
        { left: (from+to-stretch)/2 + "px", width: middle + "px", transform: "scaleY(.86)", offset: .38 },
        { left: to + Math.sign(distance)*3 + 2 + "px", width: width-4 + "px", transform: "scaleY(1.055)", offset: .73 },
        { left: to + "px", width: width + "px", transform: "scaleY(1)" },
      ]
      bubble.animate(frames, { duration: 470, easing: "cubic-bezier(.22,.7,.27,1)" })
      bubble.firstElementChild?.animate([
        { transform: "translateX(-105%)", opacity: .15 },
        { opacity: 1, offset: .42 },
        { transform: "translateX(105%)", opacity: .1 },
      ], { duration: 490, direction: distance > 0 ? "normal" : "reverse" })
    }
    const observer = new ResizeObserver(align)
    observer.observe(holder)
    for (const button of holder.querySelectorAll("button")) observer.observe(button)
    return () => observer.disconnect()
  }, [value])

  return (
    <div className={s.tabs} role="group" aria-label={label} ref={group} data-compact={compact}>
      <span ref={glass} className={s.lens} aria-hidden><i /></span>
      {items.map((name) => (
        <button key={name} ref={name === value ? active : undefined} type="button" disabled={disabled}
          aria-pressed={name === value} data-cue={name === value ? "silent" : "slide"}
          onClick={() => { if (name !== value) select(name) }}>
          {name}
        </button>
      ))}
    </div>
  )
}
