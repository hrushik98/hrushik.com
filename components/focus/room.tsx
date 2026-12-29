"use client"

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react"
import { useRouter } from "next/navigation"
import Link from "next/link"
import {
  ArrowLeft, ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, MapPin,
  Maximize, Minimize, Moon, Pause, Play, Settings2, Volume1, Volume2, VolumeX,
} from "lucide-react"
import { recordFocus } from "@/lib/focus/activity"
import { Scene } from "./scene"
import { SettingsDialog, usePreferences } from "./preferences"
import { useSound, type Cue } from "./sound"
import { Pomodoro } from "./timer"
import s from "./focus.module.css"

function Unlock({ success }: { success: () => void }) {
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const field = event.currentTarget.elements.namedItem("password") as HTMLInputElement
    setBusy(true)
    setError("")
    try {
      const res = await fetch("/focus/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: field.value }),
      })
      if (res.ok) return success()
      setError((await res.json()).error)
      field.select()
    } catch {
      setError("Couldn’t connect. Try again.")
    }
    setBusy(false)
  }

  return (
    <form className={s.unlock} method="post" onSubmit={submit}>
      <LockKeyhole aria-hidden size={25} strokeWidth={1.6} />
      <h1>Welcome back</h1>
      <p>Enter your password to unlock Focus.</p>
      <input hidden type="text" name="username" value="Focus" readOnly autoComplete="username" />
      <div className={s.field}>
        <input type={visible ? "text" : "password"} name="password" aria-label="Password" autoComplete="current-password"
          required placeholder="Password" aria-describedby="unlock-error" spellCheck="false" autoCapitalize="none" />
        <button type="button" className={s.icon} aria-label={visible ? "Hide password" : "Show password"}
          onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={18} /> : <Eye size={18} />}</button>
        <button type="submit" className={s.go} disabled={busy} aria-label="Unlock Focus">
          {busy ? <LoaderCircle size={20} className={s.loading} /> : <ArrowRight size={21} />}
        </button>
      </div>
      <span id="unlock-error" role="alert">{error}</span>
    </form>
  )
}

function Tokyo() {
  const [time, setTime] = useState("")
  useEffect(() => {
    const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Tokyo" })
    const update = () => setTime(clock.format(new Date()))
    const frame = requestAnimationFrame(update)
    const interval = setInterval(update, 10_000)
    return () => { cancelAnimationFrame(frame); clearInterval(interval) }
  }, [])
  return <div className={s.location}><MapPin size={15} /> Tokyo, Japan <span>{time}</span></div>
}

function Fullscreen() {
  const [supported, setSupported] = useState(false)
  const [full, setFull] = useState(false)
  useEffect(() => {
    const update = () => {
      setSupported(Boolean(document.fullscreenEnabled))
      setFull(Boolean(document.fullscreenElement))
    }
    const frame = requestAnimationFrame(update)
    document.addEventListener("fullscreenchange", update)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener("fullscreenchange", update)
    }
  }, [])
  if (!supported) return null
  const label = full ? "Exit full screen" : "Full screen"
  return <button type="button" aria-label={label} title={label} className={s.circle}
    onClick={() => void (full ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {})}>
    {full ? <Minimize size={18} /> : <Maximize size={18} />}
  </button>
}

export function FocusRoom({ unlocked }: { unlocked: boolean }) {
  const router = useRouter()
  const track = useRef<HTMLAudioElement>(null)
  const [settings, setSettings] = useState(false)
  const [zen, setZen] = useState(false)
  const preferences = usePreferences()
  const { prefs, change, reduced, ready } = preferences
  const { volume } = prefs
  const setVolume = (volume: number) => change({ volume })
  const sound = useSound(unlocked && prefs.effects, unlocked ? prefs.rain : 0)
  const [playing, setPlaying] = useState(false)
  const [message, setMessage] = useState("")
  const pausedByUser = useRef(false)
  const previousVolume = useRef(0.45)

  const play = useCallback(() => {
    const audio = track.current
    if (!audio || !audio.paused) return
    if (audio.error) audio.load()
    pausedByUser.current = false
    void audio.play().catch((error) => {
      if (error.name === "NotAllowedError") setMessage("Press play or start the timer to listen")
      else if (error.name !== "AbortError") setMessage("Audio unavailable. Press play to retry.")
    })
  }, [])

  useEffect(() => {
    const audio = track.current
    if (!unlocked || !audio) return
    audio.volume = volume
    audio.muted = volume === 0
    if (volume > 0) previousVolume.current = volume
  }, [unlocked, volume])

  useEffect(() => {
    if (!unlocked || !ready) return
    play()
    // If a locked page is restored from the back/forward cache, recheck the cookie.
    const restored = (e: PageTransitionEvent) => { if (e.persisted) window.location.reload() }
    const locked = (e: StorageEvent) => { if (e.key === "focus.lock") window.location.reload() }
    window.addEventListener("pageshow", restored)
    window.addEventListener("storage", locked)
    return () => {
      window.removeEventListener("pageshow", restored)
      window.removeEventListener("storage", locked)
    }
  }, [unlocked, play, ready])

  useEffect(() => {
    if (!unlocked) return
    function keys(event: KeyboardEvent) {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey ||
        event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return
      const key = event.key.toLowerCase()
      if (key === "s") {
        setSettings(!settings)
      } else if (settings) return
      else if (key === "z" || (zen && key === "escape")) setZen(!zen)
      else if (key === "m") {
        if (track.current?.paused) play()
        else {
          pausedByUser.current = true
          track.current?.pause()
        }
      } else return
      event.preventDefault()
      sound("tap")
    }
    window.addEventListener("keydown", keys)
    return () => window.removeEventListener("keydown", keys)
  }, [unlocked, settings, zen, play, sound])

  async function lock() {
    try {
      const result = await fetch("/focus/session", { method: "DELETE" })
      if (!result.ok) throw new Error()
      track.current?.pause()
      try { localStorage.setItem("focus.lock", String(Date.now())) } catch { /* Optional */ }
      window.location.replace("/focus")
    } catch {
      setMessage("Couldn’t lock. Check your connection and try again.")
    }
  }

  const musicLabel = playing ? "Pause music" : "Play music"
  return (
    <main className={s.room} data-zen={zen} onClickCapture={(event) => {
      if (!unlocked || !(event.target instanceof Element)) return
      const button = event.target.closest("button")
      if (!button || button.disabled || button.dataset.cue === "silent") return
      sound((button.dataset.cue || "tap") as Cue)
    }}>
      <Scene rain={reduced || !ready ? "Still" : prefs.weather} dim={prefs.dim} />
      <header className={s.header}>
        <div className={s.brand}><span aria-hidden />Focus</div>
        <div className={s.tools}>
          {unlocked && <button className={s.circle} type="button" aria-label={zen ? "Exit zen mode" : "Zen mode"}
            aria-pressed={zen} title={zen ? "Exit zen mode (Z)" : "Zen mode (Z)"} data-zen-control
            onClick={() => setZen(!zen)}><Moon size={18} /></button>}
          {unlocked && <button className={s.circle} type="button" aria-label="Timer settings"
            title="Timer settings" onClick={() => setSettings(true)}><Settings2 size={19} /></button>}
          <Fullscreen />
          {unlocked && <button className={s.circle} type="button" aria-label="Lock Focus"
            title="Lock Focus" data-cue="lock" onClick={lock}><LockKeyhole size={17} /></button>}
        </div>
      </header>

      {unlocked
        ? <Pomodoro settings={settings} closeSettings={() => setSettings(false)}
            renderSettings={(panel) => <SettingsDialog {...preferences} close={() => setSettings(false)}>{panel}</SettingsDialog>}
            onComplete={recordFocus}
            onStart={() => { if (!pausedByUser.current) play() }} />
        : <Unlock success={() => router.refresh()} />}

      <footer className={s.footer}>
        {unlocked ? (
          <section className={s.player} aria-label="Music">
            <audio ref={track} src="/focus/audio" loop preload="none"
              onPlaying={() => { setPlaying(true); setMessage("") }}
              onPause={() => setPlaying(false)}
              onError={() => { setPlaying(false); setMessage("Audio unavailable. Press play to retry.") }} />
            <span className={s.record} data-playing={playing} aria-hidden />
            <div className={s.track}>
              <strong>A Quiet Rainy Night in 90s Tokyo</strong>
              <span>Kyoto Rain Lofi</span>
            </div>
            <button type="button" className={s.icon} aria-label={musicLabel} data-cue={playing ? "pause" : "start"} title={musicLabel} onClick={() => {
              if (playing) {
                pausedByUser.current = true
                track.current?.pause()
              } else play()
            }}>
              {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
            </button>
            <div className={s.volume}>
              <button type="button" className={s.icon} aria-label={volume ? "Mute music" : "Unmute music"}
                onClick={() => setVolume(volume ? 0 : previousVolume.current)}>
                {volume === 0 ? <VolumeX size={20} /> : volume < 0.5 ? <Volume1 size={20} /> : <Volume2 size={20} />}
              </button>
              <input type="range" min="0" max="100" aria-label="Music volume" value={Math.round(volume * 100)}
                style={{ backgroundSize: `${volume * 100}% 3px, 100% 3px` }}
                onChange={(e) => setVolume(Number(e.target.value) / 100)} />
            </div>
            <span className={s.message} role="status">{message}</span>
          </section>
        ) : <Link href="/" prefetch={false} className={s.home}><ArrowLeft size={15} /> hrushik.com</Link>}
        <Tokyo />
      </footer>
    </main>
  )
}
