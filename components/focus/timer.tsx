"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Pause, Play, RotateCcw, SkipForward, X } from "lucide-react"
import { advance, defaults, displayTime, idle, modes, toggle, type Durations, type Timer } from "@/lib/focus/timer"
import s from "./focus.module.css"

const storageKey = "focus.timer.v1"

function restore() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey) || "null") as Timer | null
    if (saved && modes.includes(saved.mode) && [1, 2, 3, 4].includes(saved.round)
      && modes.every((m) => Number.isInteger(saved.durations[m]) && saved.durations[m] >= 1 && saved.durations[m] <= 99)
      && Number.isFinite(saved.remaining) && (saved.deadline === null || Number.isFinite(saved.deadline))) {
      return saved.deadline !== null && saved.deadline <= Date.now() ? advance(saved) : saved
    }
  } catch { /* Storage may be disabled. */ }
  return idle()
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
}

export function Pomodoro({ settings, closeSettings, onStart }: Props) {
  const [timer, setTimer] = useState(() => idle())
  const [now, setNow] = useState(0)
  const [ready, setReady] = useState(false)
  const audio = useRef<AudioContext | null>(null)
  const { deadline, mode, round, durations } = timer
  const running = deadline !== null
  const time = displayTime(deadline === null ? timer.remaining : deadline - now)

  useEffect(() => {
    const resume = () => {
      setTimer(restore())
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
      setTimer(advance)
      if (audio.current) bell(audio.current)
    }
    const interval = window.setInterval(tick, 250)
    document.addEventListener("visibilitychange", tick)
    return () => {
      clearInterval(interval)
      document.removeEventListener("visibilitychange", tick)
    }
  }, [deadline])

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
      <div className={s.modes} role="group" aria-label="Timer mode">
        {modes.map((name) => (
          <button key={name} type="button" aria-pressed={name === mode}
            onClick={() => { if (name !== mode) setTimer(idle(name, round, durations)) }}>
            {name}
          </button>
        ))}
      </div>
      <div className={s.time} role="timer" aria-label={time}>{time.slice(0, 2)}<span>:</span>{time.slice(3)}</div>
      <div className={s.controls}>
        <button type="button" className={s.circle} title="Reset timer" aria-label="Reset timer"
          onClick={() => setTimer(idle(mode, round, durations))}><RotateCcw size={20} /></button>
        <button type="button" className={s.start} onClick={startPause}>
          {running ? <Pause size={19} fill="currentColor" /> : <Play size={19} fill="currentColor" />}
          {running ? "Pause" : timer.remaining < durations[mode] * 60_000 ? "Resume" : "Start"}
        </button>
        <button type="button" className={s.circle} title="Skip interval" aria-label="Skip interval"
          onClick={() => setTimer(advance)}><SkipForward size={20} /></button>
      </div>
      <div className={s.round} role="status">
        <span className="sr-only">{mode}, </span>
        <span className={s.dots} aria-hidden>{[1, 2, 3, 4].map((n) => <i key={n} data-active={n <= round} />)}</span>
        Session {round} of 4
      </div>
      {settings && <Settings durations={durations} close={closeSettings}
        save={(updated) => {
          if (updated[mode] !== durations[mode]) setTimer(idle(mode, round, updated))
          else setTimer((prev) => ({ ...prev, durations: updated }))
          closeSettings()
        }} />}
    </section>
  )
}

function Settings({ durations, close, save }: { durations: Durations; close: () => void; save: (d: Durations) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [values, setValues] = useState(durations)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog className={s.dialog} ref={dialog} aria-labelledby="settings-title" onCancel={close}
      onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <form onSubmit={(e) => { e.preventDefault(); save(values) }}>
        <div className={s.row}>
          <h2 id="settings-title">Timer settings</h2>
          <button type="button" className={s.icon} aria-label="Close settings" onClick={close}><X size={18} /></button>
        </div>
        <p>Changing the current duration resets its timer.</p>
        {modes.map((name) => (
          <label className={s.row} key={name}>
            {name}
            <span><input type="number" inputMode="numeric" value={values[name] || ""} min={1} max={99} required
              onChange={(e) => setValues({ ...values, [name]: Number(e.target.value) })} /> min</span>
          </label>
        ))}
        <div className={s.row}>
          <button type="button" onClick={() => setValues(defaults)}>Use defaults</button>
          <button className={s.save} type="submit">Save</button>
        </div>
      </form>
    </dialog>
  )
}
