"use client"

import { useRef, useState } from "react"
import styles from "./bettrwrite.module.css"

export function Film() {
  const video = useRef<HTMLVideoElement>(null)
  const [started, setStarted] = useState(false)
  return (
    <div className={styles.film}>
      <video
        ref={video}
        src="/bettrwrite/film.mp4"
        poster="/bettrwrite/poster.jpg"
        preload="none"
        playsInline
        controls={started}
        width={1920}
        height={1080}
        onPlay={() => setStarted(true)}
        aria-label="bettrWrite launch film, 30 seconds, music only"
      />
      {started ? null : (
        <button type="button" className={styles.play} onClick={() => void video.current?.play()}>
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path d="M7 4.5v15l13-7.5z" fill="currentColor" /></svg>
          Play the film
          <span>0:30</span>
        </button>
      )}
    </div>
  )
}
