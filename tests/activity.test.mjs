// Run with node --experimental-strip-types --test tests/activity.test.mjs
import assert from "node:assert/strict"
import test from "node:test"
import {
  DEFAULT_GOAL,
  MAX_GOAL,
  MAX_HISTORY_DAYS,
  MAX_SESSIONS,
  MIN_GOAL,
  addFocusSession,
  clampGoal,
  dayKey,
  emptyState,
  nextMidnightDelay,
  parseActivity,
  recordFocus,
  shiftLocalDay,
  summarizeActivity,
  updateGoal,
} from "../lib/focus/activity.ts"

test("parseActivity handles missing, malformed and corrupt payloads safely", () => {
  const now = new Date(2026, 11, 29, 15, 0, 0).getTime()
  assert.deepEqual(parseActivity(null, now), emptyState())
  assert.deepEqual(parseActivity("", now), emptyState())
  assert.deepEqual(parseActivity("{not json", now), emptyState())
  assert.deepEqual(parseActivity("[]", now), emptyState())
  assert.deepEqual(parseActivity("42", now), emptyState())

  const dirty = JSON.stringify({
    goal: 99,
    sessions: [
      { minutes: 25, endedAt: now - 1000 },
      { minutes: 25, endedAt: now - 1000 },
      { minutes: 0, endedAt: now - 2000 },
      { minutes: -10, endedAt: now - 3000 },
      { minutes: 999, endedAt: now - 4000 },
      { minutes: "25", endedAt: now - 5000 },
      { minutes: 15, endedAt: -1 },
      null,
    ],
  })
  const parsed = parseActivity(dirty, now)
  assert.equal(parsed.goal, MAX_GOAL)
  assert.deepEqual(parsed.sessions, [{ minutes: 25, endedAt: now - 1000 }])
})

test("goal clamps to 1..16 and defaults on invalid input", () => {
  assert.equal(clampGoal(undefined), DEFAULT_GOAL)
  assert.equal(clampGoal(Number.NaN), DEFAULT_GOAL)
  assert.equal(clampGoal("8"), DEFAULT_GOAL)
  assert.equal(clampGoal(0), MIN_GOAL)
  assert.equal(clampGoal(-5), MIN_GOAL)
  assert.equal(clampGoal(20), MAX_GOAL)
  assert.equal(clampGoal(6.6), 7)

  const state = updateGoal(emptyState(), 12)
  assert.equal(state.goal, 12)
  assert.equal(updateGoal(state, 12), state)
})

test("addFocusSession deduplicates by endedAt and rejects invalid input", () => {
  const now = new Date(2026, 11, 29, 15, 0, 0).getTime()
  const base = emptyState()
  assert.equal(addFocusSession(base, 0, now, now), base)
  assert.equal(addFocusSession(base, -5, now, now), base)
  assert.equal(addFocusSession(base, Number.POSITIVE_INFINITY, now, now), base)
  assert.equal(addFocusSession(base, 25, -1, now), base)

  const once = addFocusSession(base, 25, now - 500.4, now)
  assert.equal(once.sessions.length, 1)
  assert.equal(once.sessions[0].endedAt, Math.round(now - 500.4))
  assert.equal(addFocusSession(once, 30, Math.round(now - 500.4), now), once)
})

test("history stays bounded by age and maximum session count", () => {
  const now = new Date(2026, 11, 29, 12, 0, 0).getTime()
  const tooOld = shiftLocalDay(new Date(now), -MAX_HISTORY_DAYS).getTime()
  const inside = shiftLocalDay(new Date(now), -(MAX_HISTORY_DAYS - 1)).getTime()

  let state = emptyState()
  state = addFocusSession(state, 25, tooOld, now)
  assert.equal(state.sessions.length, 0)
  state = addFocusSession(state, 25, inside, now)
  assert.equal(state.sessions.length, 1)

  const many = Array.from({ length: MAX_SESSIONS + 25 }, (_, i) => ({
    minutes: 20,
    endedAt: now - (MAX_SESSIONS + 25 - i) * 1000,
  }))
  const parsed = parseActivity(JSON.stringify({ version: 1, goal: 4, sessions: many }), now)
  assert.equal(parsed.sessions.length, MAX_SESSIONS)
  assert.equal(parsed.sessions[0].endedAt, many[25].endedAt)
  assert.equal(parsed.sessions[MAX_SESSIONS - 1].endedAt, many[many.length - 1].endedAt)
})

test("local calendar stepping handles month, year and DST boundaries", () => {
  const newYears = new Date(2027, 0, 1, 0, 30, 0)
  assert.equal(dayKey(shiftLocalDay(newYears, -1).getTime()), "2026-12-31")
  assert.equal(dayKey(shiftLocalDay(newYears, -7).getTime()), "2026-12-25")

  // Verify spring-forward and fall-back local day keys never skip or duplicate days.
  const spring = new Date(2026, 2, 9, 12, 0, 0)
  const springKeys = Array.from({ length: 7 }, (_, i) => dayKey(shiftLocalDay(spring, i - 6).getTime()))
  assert.deepEqual(springKeys, [
    "2026-03-03",
    "2026-03-04",
    "2026-03-05",
    "2026-03-06",
    "2026-03-07",
    "2026-03-08",
    "2026-03-09",
  ])

  const fallBack = new Date(2026, 10, 2, 12, 0, 0)
  const fallKeys = Array.from({ length: 7 }, (_, i) => dayKey(shiftLocalDay(fallBack, i - 6).getTime()))
  assert.deepEqual(fallKeys, [
    "2026-10-27",
    "2026-10-28",
    "2026-10-29",
    "2026-10-30",
    "2026-10-31",
    "2026-11-01",
    "2026-11-02",
  ])

  const delay = nextMidnightDelay(new Date(2026, 10, 1, 23, 59, 0).getTime())
  assert.equal(delay, 60_000)
})

test("summarizeActivity builds seven-day totals and accessible labels", () => {
  const now = new Date(2026, 11, 29, 18, 0, 0).getTime()
  const threeDaysAgo = shiftLocalDay(new Date(now), -3).getTime()
  const eightDaysAgo = shiftLocalDay(new Date(now), -8).getTime()

  let state = emptyState()
  state = addFocusSession(state, 25, now - 60_000, now)
  state = addFocusSession(state, 15, now - 30_000, now)
  state = addFocusSession(state, 50, threeDaysAgo, now)
  state = addFocusSession(state, 40, eightDaysAgo, now)

  const summary = summarizeActivity(state, now)
  assert.equal(summary.goal, DEFAULT_GOAL)
  assert.equal(summary.todaySessions, 2)
  assert.equal(summary.todayMinutes, 40)
  assert.equal(summary.weekSessions, 3)
  assert.equal(summary.weekMinutes, 90)
  assert.equal(summary.maxMinutes, 50)
  assert.equal(summary.totalStoredSessions, 4)
  assert.equal(summary.days.length, 7)
  assert.equal(summary.days[6].isToday, true)
  assert.match(summary.days[6].fullLabel, /^Today, .*: 40 minutes, 2 sessions$/)
  assert.match(summary.days[3].fullLabel, /: 50 minutes, 1 session$/)
  assert.match(summary.days[0].fullLabel, /: no focus sessions$/)
})

test("recordFocus is a safe no-op without window storage", () => {
  assert.doesNotThrow(() => recordFocus(25, Date.now()))
})
