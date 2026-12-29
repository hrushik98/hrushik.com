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
