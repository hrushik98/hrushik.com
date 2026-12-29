"use client"

import { useMemo, useSyncExternalStore } from "react"
import { Minus, Plus } from "lucide-react"
import {
  MAX_GOAL,
  MIN_GOAL,
  getActivityServerSnapshot,
  getActivitySnapshot,
  getDayServerSnapshot,
  getDaySnapshot,
  getEmptySummary,
  parseActivity,
  parseDayKey,
  setDailyGoal,
  subscribeActivity,
  subscribeDay,
  summarizeActivity,
} from "@/lib/focus/activity"
import s from "./activity.module.css"

function statusMessage(todaySessions: number, goal: number, weekSessions: number): string {
  if (todaySessions >= goal) return "Daily goal reached."
  if (todaySessions === 0) {
    return weekSessions === 0
      ? "Complete a focus session to start tracking."
      : "No focus sessions yet today."
  }
  const remaining = goal - todaySessions
  return `${remaining} more ${remaining === 1 ? "session" : "sessions"} to reach today's goal.`
}

export function Activity() {
  const raw = useSyncExternalStore(subscribeActivity, getActivitySnapshot, getActivityServerSnapshot)
  const todayKey = useSyncExternalStore(subscribeDay, getDaySnapshot, getDayServerSnapshot)

  const summary = useMemo(() => {
    const now = parseDayKey(todayKey)
    if (now === null) return getEmptySummary()
    return summarizeActivity(parseActivity(raw, now), now)
  }, [raw, todayKey])

  const progress = Math.min(1, summary.todaySessions / summary.goal)
  const goalMet = summary.todaySessions >= summary.goal
  const note = statusMessage(summary.todaySessions, summary.goal, summary.weekSessions)

  return (
    <section className={s.panel} aria-label="Focus activity">
      <div className={s.today}>
        <div className={s.metrics}>
          <span className={s.sessions}>
            <strong className={s.count}>{summary.todaySessions}</strong>
            <span className={s.goalDenom}> / {summary.goal}</span>
            <span className={s.unit}> {summary.todaySessions === 1 && summary.goal === 1 ? "session" : "sessions"}</span>
          </span>
          <span className={s.minutes}>
            <strong>{summary.todayMinutes}</strong> min
          </span>
        </div>

        <div
          className={s.track}
          role="progressbar"
          aria-label="Daily focus goal progress"
          aria-valuemin={0}
          aria-valuemax={summary.goal}
          aria-valuenow={Math.min(summary.todaySessions, summary.goal)}
          aria-valuetext={`${summary.todaySessions} of ${summary.goal} sessions`}
        >
          <div
            className={s.fill}
            data-complete={goalMet}
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>

        <p className={s.note} data-complete={goalMet}>
          {note}
        </p>
      </div>

      <div className={s.chartSection}>
        <div className={s.chartHead}>
          <span className={s.caption}>Last 7 days</span>
          <span className={s.weekTotal}>{summary.weekMinutes} min</span>
        </div>

        <ul className={s.chart} aria-label="Focused minutes over the last 7 days">
          {summary.days.map((day) => {
            const heightPct =
              day.minutes > 0 && summary.maxMinutes > 0
                ? Math.max(8, Math.round((day.minutes / summary.maxMinutes) * 100))
                : 0
            return (
              <li
                key={day.key}
                className={s.col}
                data-today={day.isToday}
                data-empty={day.minutes === 0}
                title={day.fullLabel}
              >
                <span className={s.srOnly}>{day.fullLabel}</span>
                <span className={s.value} aria-hidden="true">
                  {day.minutes > 0 ? day.minutes : ""}
                </span>
                <div className={s.barSlot} aria-hidden="true">
                  <span
                    className={s.bar}
                    style={heightPct > 0 ? { height: `${heightPct}%` } : undefined}
                  />
                </div>
                <span className={s.dayLabel} aria-hidden="true">
                  {day.label}
                </span>
              </li>
            )
          })}
        </ul>
      </div>

      <div className={s.goalRow}>
        <div className={s.goalMeta}>
          <span className={s.goalLabel}>Daily goal</span>
          <span className={s.goalHint}>sessions</span>
        </div>
        <div className={s.stepper} role="group" aria-label="Daily session goal">
          <button
            type="button"
            className={s.step}
            aria-label="Decrease daily goal"
            disabled={summary.goal <= MIN_GOAL}
            onClick={() => setDailyGoal(summary.goal - 1)}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
          <output
            className={s.goalValue}
            aria-live="polite"
            aria-label={`${summary.goal} ${summary.goal === 1 ? "session" : "sessions"} per day`}
          >
            {summary.goal}
          </output>
          <button
            type="button"
            className={s.step}
            aria-label="Increase daily goal"
            disabled={summary.goal >= MAX_GOAL}
            onClick={() => setDailyGoal(summary.goal + 1)}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  )
}
