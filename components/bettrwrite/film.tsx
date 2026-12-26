"use client"

import { type MouseEvent, useRef, useState } from "react"
import styles from "./bettrwrite.module.css"

const MP4 = "/bettrwrite/film.mp4"

export function Film() {
  const video = useRef<HTMLVideoElement>(null)
  const [stage, setStage] = useState<"idle" | "loading" | "started">("idle")

  const play = async (event: MouseEvent) => {
    if (!video.current || event.ctrlKey || event.metaKey || event.shiftKey) return
    // The browser can't play either format, and play() would wait forever. Let the link open the film.
    if (!video.current.canPlayType("video/mp4") && !video.current.canPlayType("video/webm")) return
    event.preventDefault()
    setStage("loading")
    try {
      await video.current.play()
      setStage("started")
    } catch {
      // It can't play in the page, so open the film itself instead of doing nothing.
      setStage("idle")
      window.location.assign(MP4)
    }
  }

  return (
    <div className={styles.film}>
      <video
        ref={video}
        poster="/bettrwrite/poster.jpg"
        preload="metadata"
        playsInline
        controls={stage === "started"}
        width={1920}
        height={1080}
        aria-label="bettrWrite launch film, 30 seconds, music only"
      >
        <source src={MP4} type="video/mp4" />
        {/* For browsers without H.264, such as some Chromium builds on Linux */}
        <source src="/bettrwrite/film.webm" type="video/webm" />
      </video>
      {stage === "started" ? null : (
        // A link, so a click still opens the film when the page's scripts haven't loaded
        <a href={MP4} className={styles.play} onClick={play}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path d="M7 4.5v15l13-7.5z" fill="currentColor" /></svg>
          {stage === "loading" ? "Loading…" : <>Play the film <span>0:30</span></>}
        </a>
      )}
    </div>
  )
}
