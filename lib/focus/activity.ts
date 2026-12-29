export const STORAGE_KEY = "focus.activity.v1"
export const ACTIVITY_EVENT = "focus:activity"
export const DEFAULT_GOAL = 4
export const MIN_GOAL = 1
export const MAX_GOAL = 16
export const MAX_SESSIONS = 500
export const MAX_HISTORY_DAYS = 180
export const MAX_SESSION_MINUTES = 180
export const CHART_DAYS = 7

export interface FocusSession {
  minutes: number
  endedAt: number
}

export interface ActivityState {
  version: 1
  goal: number
  sessions: FocusSession[]
}

export interface DayTotal {
  key: string
  label: string
  fullLabel: string
  sessions: number
  minutes: number
  isToday: boolean
}

export interface ActivitySummary {
  goal: number
  todaySessions: number
  todayMinutes: number
  weekSessions: number
  weekMinutes: number
  maxMinutes: number
  days: DayTotal[]
  totalStoredSessions: number
}

const empty: ActivityState = { version: 1, goal: DEFAULT_GOAL, sessions: [] }
let memoryRaw: string | null = null

export function emptyState(): ActivityState {
  return { version: 1, goal: DEFAULT_GOAL, sessions: [] }
}

export function clampGoal(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_GOAL
  return Math.min(MAX_GOAL, Math.max(MIN_GOAL, Math.round(value)))
}

export function dayKey(timestamp: number): string {
  const date = new Date(timestamp)
  const year = String(date.getFullYear()).padStart(4, "0")
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

export function parseDayKey(key: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day, 12, 0, 0, 0)
  if (Number.isNaN(date.getTime())) return null
  return date.getTime()
}

// Local noon avoids DST midnight shifts when stepping by calendar days.
export function shiftLocalDay(base: Date, deltaDays: number): Date {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + deltaDays, 12, 0, 0, 0)
}

export function nextMidnightDelay(now: number): number {
  const current = new Date(now)
  const next = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1, 0, 0, 0, 0)
  const delay = next.getTime() - now
  return Number.isFinite(delay) && delay > 1000 ? delay : 1000
}

function normalizeMinutes(minutes: unknown): number | null {
  if (typeof minutes !== "number" || !Number.isFinite(minutes)) return null
  const rounded = Math.round(minutes)
  if (rounded < 1 || rounded > MAX_SESSION_MINUTES) return null
  return rounded
}

function normalizeEndedAt(endedAt: unknown): number | null {
  if (typeof endedAt !== "number" || !Number.isFinite(endedAt) || endedAt < 0) return null
  return Math.round(endedAt)
}

function sanitizeSessions(entries: unknown[], now: number): FocusSession[] {
  const cutoffKey = dayKey(shiftLocalDay(new Date(now), -(MAX_HISTORY_DAYS - 1)).getTime())
  const seen = new Set<number>()
  const valid: FocusSession[] = []

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue
    const record = entry as Record<string, unknown>
    const minutes = normalizeMinutes(record.minutes)
    const endedAt = normalizeEndedAt(record.endedAt)
    if (minutes === null || endedAt === null) continue
    if (seen.has(endedAt)) continue
    if (dayKey(endedAt) < cutoffKey) continue
    seen.add(endedAt)
    valid.push({ minutes, endedAt })
  }

  valid.sort((a, b) => a.endedAt - b.endedAt)
  return valid.length > MAX_SESSIONS ? valid.slice(-MAX_SESSIONS) : valid
}

export function parseActivity(raw: string | null | undefined, now = Date.now()): ActivityState {
  if (!raw || typeof raw !== "string") return emptyState()
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return emptyState()
    const record = parsed as Record<string, unknown>
    const goal = clampGoal(record.goal)
    const sessions = Array.isArray(record.sessions) ? sanitizeSessions(record.sessions, now) : []
    return { version: 1, goal, sessions }
  } catch {
    return emptyState()
  }
}

export function addFocusSession(
  state: ActivityState,
  minutes: number,
  endedAt: number,
  now = Date.now(),
): ActivityState {
  const cleanMinutes = normalizeMinutes(minutes)
  const cleanEndedAt = normalizeEndedAt(endedAt)
  if (cleanMinutes === null || cleanEndedAt === null) return state
  if (state.sessions.some((s) => s.endedAt === cleanEndedAt)) return state

  const nextSessions = sanitizeSessions(
    [...state.sessions, { minutes: cleanMinutes, endedAt: cleanEndedAt }],
    now,
  )
  return { version: 1, goal: clampGoal(state.goal), sessions: nextSessions }
}

export function updateGoal(state: ActivityState, goal: number): ActivityState {
  const nextGoal = clampGoal(goal)
  if (nextGoal === state.goal) return state
  return { ...state, version: 1, goal: nextGoal }
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`
}

export function summarizeActivity(
  state: ActivityState,
  now = Date.now(),
  daysCount = CHART_DAYS,
): ActivitySummary {
  const count = Math.max(1, Math.round(daysCount))
  const base = new Date(now)
  const shortDay = new Intl.DateTimeFormat(undefined, { weekday: "short" })
  const longDay = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" })

  const buckets = new Map<string, { sessions: number; minutes: number }>()
  const windowDays: { key: string; date: Date; isToday: boolean }[] = []

  for (let i = 0; i < count; i++) {
    const date = shiftLocalDay(base, i - (count - 1))
    const key = dayKey(date.getTime())
    buckets.set(key, { sessions: 0, minutes: 0 })
    windowDays.push({ key, date, isToday: i === count - 1 })
  }

  for (const session of state.sessions) {
    const bucket = buckets.get(dayKey(session.endedAt))
    if (!bucket) continue
    bucket.sessions += 1
    bucket.minutes += session.minutes
  }

  let weekSessions = 0
  let weekMinutes = 0
  let maxMinutes = 0

  const days: DayTotal[] = windowDays.map(({ key, date, isToday }) => {
    const bucket = buckets.get(key) ?? { sessions: 0, minutes: 0 }
    weekSessions += bucket.sessions
    weekMinutes += bucket.minutes
    if (bucket.minutes > maxMinutes) maxMinutes = bucket.minutes
    const dayName = longDay.format(date)
    const prefix = isToday ? `Today, ${dayName}` : dayName
    const fullLabel = bucket.sessions === 0
      ? `${prefix}: no focus sessions`
      : `${prefix}: ${plural(bucket.minutes, "minute")}, ${plural(bucket.sessions, "session")}`
    return {
      key,
      label: shortDay.format(date),
      fullLabel,
      sessions: bucket.sessions,
      minutes: bucket.minutes,
      isToday,
    }
  })

  const today = days[days.length - 1]
  return {
    goal: clampGoal(state.goal),
    todaySessions: today?.sessions ?? 0,
    todayMinutes: today?.minutes ?? 0,
    weekSessions,
    weekMinutes,
    maxMinutes,
    days,
    totalStoredSessions: state.sessions.length,
  }
}

function writeState(state: ActivityState): void {
  const serialized = JSON.stringify(state)
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(STORAGE_KEY, serialized)
    memoryRaw = null
  } catch {
    memoryRaw = serialized
  }
  window.dispatchEvent(new Event(ACTIVITY_EVENT))
}

export function getActivitySnapshot(): string {
  if (memoryRaw !== null) return memoryRaw
  if (typeof window === "undefined") return ""
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? ""
  } catch {
    return ""
  }
}

export function getActivityServerSnapshot(): string {
  return ""
}

export function subscribeActivity(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return
    memoryRaw = null
    listener()
  }
  window.addEventListener("storage", onStorage)
  window.addEventListener(ACTIVITY_EVENT, listener)
  return () => {
    window.removeEventListener("storage", onStorage)
    window.removeEventListener(ACTIVITY_EVENT, listener)
  }
}

export function getDaySnapshot(): string {
  if (typeof window === "undefined") return ""
  return dayKey(Date.now())
}

export function getDayServerSnapshot(): string {
  return ""
}

export function subscribeDay(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {}
  let timeoutId: number | undefined
  const schedule = () => {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    timeoutId = window.setTimeout(() => {
      listener()
      schedule()
    }, nextMidnightDelay(Date.now()))
  }
  const onWake = () => {
    listener()
    schedule()
  }
  schedule()
  window.addEventListener("focus", onWake)
  document.addEventListener("visibilitychange", onWake)
  return () => {
    if (timeoutId !== undefined) window.clearTimeout(timeoutId)
    window.removeEventListener("focus", onWake)
    document.removeEventListener("visibilitychange", onWake)
  }
}

export function recordFocus(minutes: number, endedAt: number): void {
  if (typeof window === "undefined") return
  const now = Date.now()
  const current = parseActivity(getActivitySnapshot(), now)
  const next = addFocusSession(current, minutes, endedAt, now)
  if (next !== current) writeState(next)
}

export function setDailyGoal(goal: number): void {
  if (typeof window === "undefined") return
  const now = Date.now()
  const current = parseActivity(getActivitySnapshot(), now)
  const next = updateGoal(current, goal)
  if (next !== current) writeState(next)
}

export function getEmptySummary(): ActivitySummary {
  return {
    goal: empty.goal,
    todaySessions: 0,
    todayMinutes: 0,
    weekSessions: 0,
    weekMinutes: 0,
    maxMinutes: 0,
    days: [],
    totalStoredSessions: 0,
  }
}
