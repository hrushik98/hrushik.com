import { useState } from "react"
import { modes, parsePreferences, presets, type TimerPreferences } from "@/lib/focus/timer"
import s from "./focus.module.css"

const switches = [
  ["autoBreak", "Start breaks automatically"],
  ["autoFocus", "Start focus automatically"],
  ["chime", "End chime"],
] as const

export function Timing({ preferences, save }: { preferences: TimerPreferences; save: (p: TimerPreferences) => void }) {
  const [values, setValues] = useState(preferences)
  return (
    <form className={s.timing} onSubmit={(event) => { event.preventDefault(); save(values) }}>
      <div className={s.presets}>
        {Object.entries(presets).map(([label, preset]) => (
          <button type="button" key={label} aria-pressed={modes.every((m) => preset[m] === values.durations[m])}
            onClick={() => setValues({ ...values, durations: preset })}>
            {label}<span>{preset.Focus} / {preset["Short break"]}</span>
          </button>
        ))}
      </div>
      <div className={s.lengths}>
        {modes.map((mode) => (
          <label key={mode}>
            {mode}
            <input type="number" min={1} max={99} required inputMode="numeric" aria-label={mode + " minutes"}
              value={values.durations[mode] || ""} onChange={(e) =>
                setValues({ ...values, durations: { ...values.durations, [mode]: Number(e.target.value) } })} />
          </label>
        ))}
      </div>
      <p className={s.hint}>Times in minutes. Changing the current duration resets it.</p>
      {switches.map(([name, text]) => (
        <button type="button" key={name} role="switch" className={s.switch} aria-checked={values[name]}
          onClick={() => setValues({ ...values, [name]: !values[name] })}>
          {text} <i />
        </button>
      ))}
      <div className={s.row}>
        <button type="button" onClick={() => setValues(parsePreferences(null))}>Use defaults</button>
        <button className={s.save} type="submit">Save</button>
      </div>
    </form>
  )
}
