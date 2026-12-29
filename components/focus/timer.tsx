"use client"

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import { Pause, Play, RotateCcw, SkipForward } from "lucide-react"
import { advance, displayTime, idle, modes, parsePreferences, shouldAutoStart, toggle, type Timer } from "@/lib/focus/timer"
import { GlassTabs } from "./glass-tabs"
import { Timing } from "./timing"
import { Intention } from "./intention"
import s from "./focus.module.css"

const storageKey = "focus.timer.v1"

const preferencesKey = "focus.preferences.v1"

function restore() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null") as Timer | null
    if (saved && modes.includes(saved.mode) && [1, 2, 3, 4].includes(saved.round)
      && modes.every((m) => Number.isInteger(saved.durations[m]) && saved.durations[m] >= 1 && saved.durations[m] <= 99)
      && Number.isFinite(saved.remaining) && (saved.deadline === null || Number.isFinite(saved.deadline))) {
      return saved
    }
  } catch { /* Storage may be disabled. */ }
  return null
}

function bell(context: AudioContext) {
  const tone = context.createOscillator()
  const gain = context.createGain()
  const now = context.currentTime
  tone.frequency.value = 740
  gain.gain.setValueAtTime(0, now)
  gain.gain.linearRampToValueAtTime(0.13, now + 0.02)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.7)
  tone.connect(gain).connect(context.destination)
  tone.start()
  tone.stop(now + 1.8)
}

interface Props {
  settings: boolean
  closeSettings: () => void
  onStart: () => void
  onComplete: (minutes: number, endedAt: number) => void
  renderSettings: (form: ReactNode) => ReactNode
}

export function Pomodoro({ settings, closeSettings, onStart, onComplete, renderSettings }: Props) {
  const [timer, setTimer] = useState(() => idle())
  const [prefs, setPrefs] = useState(() => parsePreferences(null))
  const [now, setNow] = useState(0)
  const [ready, setReady] = useState(false)
  const audio = useRef<AudioContext | null>(null)
  const { deadline, mode, round, durations } = timer
  const running = deadline !== null
  const left = deadline === null ? timer.remaining : deadline - now
  const time = displayTime(left)
  const progress = Math.max(0, Math.min(1, 1 - left / (durations[mode] * 60_000)))

  useEffect(() => {
    const resume = () => {
      let raw = null
      try { raw = localStorage.getItem(preferencesKey) } catch { /* Optional */ }
      const preferences = parsePreferences(raw)
      const saved = restore()
      setPrefs(preferences)
      setTimer(saved ?? idle("Focus", 1, preferences.durations))
      setNow(Date.now())
      setReady(true)
    }
    const frame = requestAnimationFrame(resume)
    return () => {
      cancelAnimationFrame(frame)
      void audio.current?.close()
    }
  }, [])

  useEffect(() => {
    if (ready) {
      try { sessionStorage.setItem(storageKey, JSON.stringify(timer)) } catch { /* Optional */ }
    }
  }, [ready, timer])

  useEffect(() => {
    document.title = `${time} · ${mode}`
    return () => { document.title = "Focus" }
  }, [time, mode])

  useEffect(() => {
    if (deadline === null) return
    let finished = false
    const tick = () => {
      const current = Date.now()
      setNow(current)
      if (current < deadline || finished) return
      finished = true
      if (mode === "Focus") onComplete(durations.Focus, deadline)
      const next = advance(timer)
      // After a long sleep, stop at the next interval. Do not log unattended rounds.
      const recent = current - deadline < 10_000
      setTimer(recent && shouldAutoStart(next.mode, prefs) ? toggle(next, current) : next)
      if (recent && prefs.chime && audio.current) bell(audio.current)
    }
    const interval = window.setInterval(tick, 250)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [deadline, mode, durations, timer, onComplete, prefs])

  const startPause = useCallback(() => {
    const current = Date.now()
    if (!running) {
      onStart()
      if (window.AudioContext) {
        audio.current ??= new AudioContext()
        void audio.current.resume().catch(() => {})
      }
    }
    setNow(current)
    setTimer((previous) => toggle(previous, current))
  }, [onStart, running])

  useEffect(() => {
    function keyDown(e: KeyboardEvent) {
      if (settings || e.repeat || e.code !== "Space" || e.target !== document.body) return
      e.preventDefault()
      startPause()
    }
    window.addEventListener("keydown", keyDown)
    return () => window.removeEventListener("keydown", keyDown)
  }, [settings, startPause])

  return (
    <section className={s.timer} aria-label="Pomodoro">
      <GlassTabs label="Timer mode" items={modes} value={mode}
        select={(name) => setTimer(idle(name, round, durations))} />
      <div key={mode} className={s.time} role="timer" aria-label={time}>{time.slice(0, 2)}<span>:</span>{time.slice(3)}</div>
      <div className={s.progress} data-visible={running || progress > 0} aria-hidden>
        <i style={{ transform: `scaleX(${progress})` }} />
      </div>
      <div className={s.controls}>
        <button type="button" className={s.circle} data-cue="reset" title="Reset timer" aria-label="Reset timer"
          onClick={() => setTimer(idle(mode, round, durations))}><RotateCcw size={20} /></button>
        <button type="button" className={s.start} data-cue={running ? "pause" : "start"} onClick={startPause}>
          {running ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
          {running ? "Pause" : timer.remaining < durations[mode] * 60_000 ? "Resume" : "Start"}
        </button>
        <button type="button" className={s.circle} data-cue="slide" title="Skip interval" aria-label="Skip interval"
          onClick={() => setTimer(advance)}><SkipForward size={20} /></button>
      </div>
      <div className={s.round} role="status">
        <span className="sr-only">{mode}, </span>
        <span className={s.dots} aria-hidden>{[1, 2, 3, 4].map((n) => <i key={n} data-active={n <= round} />)}</span>
        Session {round} of 4
      </div>
      <Intention />
      {settings && renderSettings(<Timing preferences={{ ...prefs, durations }} save={(updated) => {
        try { localStorage.setItem(preferencesKey, JSON.stringify(updated)) } catch { /* Optional */ }
        setPrefs(updated)
        setTimer((prev) => updated.durations[prev.mode] !== prev.durations[prev.mode]
          ? idle(prev.mode, prev.round, updated.durations)
          : { ...prev, durations: updated.durations })
        closeSettings()
      }} />)}
    </section>
  )
}
