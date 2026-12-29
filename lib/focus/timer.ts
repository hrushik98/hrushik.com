export const modes = ["Focus", "Short break", "Long break"] as const
export type Mode = (typeof modes)[number]
export const defaults = { Focus: 25, "Short break": 5, "Long break": 15 }
export type Durations = Record<Mode, number>

export interface Timer {
  mode: Mode
  round: number
  durations: Durations
  remaining: number
  deadline: number | null
}

export function idle(mode: Mode = "Focus", round = 1, durations = defaults): Timer {
  return { mode, round, durations, remaining: durations[mode] * 60_000, deadline: null }
}

export function advance(timer: Timer) {
  const { mode, round, durations } = timer
  if (mode === "Focus") return idle(round === 4 ? "Long break" : "Short break", round, durations)
  return idle("Focus", mode === "Long break" || round === 4 ? 1 : round + 1, durations)
}

export function toggle(timer: Timer, now: number): Timer {
  if (timer.deadline === null) return { ...timer, deadline: now + timer.remaining }
  if (timer.deadline <= now) return advance(timer)
  return { ...timer, remaining: timer.deadline - now, deadline: null }
}

export function displayTime(milliseconds: number) {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000)
  return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, "0")).join(":")
}

export const presets = {
  Classic: { ...defaults },
  Deep: { Focus: 50, "Short break": 10, "Long break": 20 },
  Sprint: { Focus: 15, "Short break": 3, "Long break": 10 },
} satisfies Record<string, Durations>

export type TimerPreferences = {
  durations: Durations
  autoBreak: boolean
  autoFocus: boolean
  chime: boolean
}

type Fields = Record<string, unknown>

function parseJson(raw: string | null): unknown {
  try {
    return JSON.parse(raw ?? "null")
  } catch {
    return null
  }
}

function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null ? (value as Fields) : {}
}

function minutes(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 99 ? value : fallback
}

export function parsePreferences(raw: string | null): TimerPreferences {
  const stored = fields(parseJson(raw))
  const durations = fields(stored.durations)
  return {
    durations: {
      Focus: minutes(durations.Focus, defaults.Focus),
      "Short break": minutes(durations["Short break"], defaults["Short break"]),
      "Long break": minutes(durations["Long break"], defaults["Long break"]),
    },
    autoBreak: stored.autoBreak === true,
    autoFocus: stored.autoFocus === true,
    chime: stored.chime !== false,
  }
}

export function shouldAutoStart(next: Mode, prefs: TimerPreferences): boolean {
  return next === "Focus" ? prefs.autoFocus : prefs.autoBreak
}
