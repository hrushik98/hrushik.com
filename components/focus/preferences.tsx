"use client"

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { X, Volume2, CloudRain, SunDim } from "lucide-react"
import { Activity } from "./activity"
import { GlassTabs } from "./glass-tabs"
import { weather, type Weather } from "./scene"
import s from "./focus.module.css"

interface Preferences {
  weather: Weather
  dim: number
  rain: number
  volume: number
  effects: boolean
}

const storageKey = "focus.scene.v1"
const defaults: Preferences = { weather: "Rain", dim: 0, rain: 0, volume: .45, effects: true }
const reducedQuery = "(prefers-reduced-motion: reduce)"

function subscribe(listener: () => void) {
  const media = matchMedia(reducedQuery)
  media.addEventListener("change", listener)
  return () => media.removeEventListener("change", listener)
}

function loadPreferences() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || "null")
    const valid = (n: unknown, max: number) => typeof n === "number" && n >= 0 && n <= max
    if (saved && weather.includes(saved.weather) && valid(saved.dim, 80) && valid(saved.rain, 100)
      && valid(saved.volume, 1) && typeof saved.effects === "boolean") return saved as Preferences
  } catch { /* Keep the defaults when private storage is unavailable. */ }
  return defaults
}

export function usePreferences() {
  const [prefs, setPrefs] = useState(defaults)
  const [ready, setReady] = useState(false)
  const reduced = useSyncExternalStore(subscribe, () => matchMedia(reducedQuery).matches, () => true)
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setPrefs(loadPreferences())
      setReady(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  function change(part: Partial<Preferences>) {
    const values = { ...prefs, ...part }
    setPrefs(values)
    try { localStorage.setItem(storageKey, JSON.stringify(values)) } catch { /* In-memory settings still work. */ }
  }
  return { prefs, change, ready, reduced }
}

interface SettingsProps extends ReturnType<typeof usePreferences> {
  close: () => void
  children: ReactNode
}

const tabs = ["Timer", "Scene", "Activity"] as const

export function SettingsDialog({ children, prefs, change, reduced, close }: SettingsProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [tab, setTab] = useState<(typeof tabs)[number]>("Timer")
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])

  return (
    <dialog ref={dialog} className={s.dialog} aria-labelledby="settings-title" onCancel={close}
      onClick={(e) => { if (e.target === e.currentTarget) close() }}>
      <div className={s.inside}>
        <div className={s.row}>
          <h2 id="settings-title">Settings</h2>
          <button type="button" className={s.icon} aria-label="Close settings" onClick={close}><X size={18} /></button>
        </div>
        <GlassTabs label="Settings sections" items={tabs} value={tab} select={setTab} compact />
        <div className={s.panel} hidden={tab !== "Timer"}>{children}</div>
        {tab === "Scene" && <div className={s.panel}>
          <div className={s.weather}>City animation</div>
          <GlassTabs label="City animation" items={weather} value={reduced ? "Still" : prefs.weather} compact
            disabled={reduced} select={(weather) => change({ weather })} />
          {reduced && <p className={s.hint}>Your device has reduced motion turned on.</p>}
          <div className={s.mix}>
            {([
              ["Background dimming", SunDim, prefs.dim, 80, (dim) => change({ dim })],
              ["Rain sound", CloudRain, prefs.rain, 100, (rain) => change({ rain })],
              ["Music", Volume2, Math.round(prefs.volume*100), 100, (value) => change({ volume: value/100 })],
            ] as [string, typeof SunDim, number, number, (next: number) => void][]).map(([label, Icon, value, max, update]) => (
              <label key={label} className={s.slider}>
                <Icon size={16} /> {label} <span>{value}%</span>
                <input type="range" min={0} max={max} value={value} aria-label={label}
                  style={{ backgroundSize: `${value/max*100}% 4px, 100% 4px` }}
                  onChange={(event) => update(Number(event.target.value))} />
              </label>
            ))}
          </div>
          <button className={s.switch} type="button" role="switch" aria-checked={prefs.effects}
            onClick={() => change({ effects: !prefs.effects })}>Interface sounds <i /></button>
          <p className={s.hint}>Saved on this device.</p>
        </div>}
        {tab === "Activity" && <div className={s.panel}>
          <Activity />
          <p className={s.hint}>History stays in this browser.</p>
        </div>}
        <div className={s.keys}>
          <span><kbd>Space</kbd> Timer</span><span><kbd>M</kbd> Music</span>
          <span><kbd>Z</kbd> Zen</span><span><kbd>S</kbd> Settings</span>
        </div>
      </div>
    </dialog>
  )
}
