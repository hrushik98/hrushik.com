// Run with node --experimental-strip-types --test tests/focus.test.mjs
import assert from "node:assert/strict"
import test from "node:test"
import { audioRange } from "../lib/focus/range.ts"
import { advance, displayTime, idle, modes, parsePreferences, presets, shouldAutoStart, toggle } from "../lib/focus/timer.ts"

test("pause and resume use absolute time, including across missed ticks", () => {
  const running = toggle(idle(), 1_000)
  const paused = toggle(running, 65_100)
  assert.equal(displayTime(paused.remaining), "23:56")
  const resumed = toggle(paused, 900_000)
  assert.equal(resumed.deadline, 900_000 + paused.remaining)
  assert.deepEqual(toggle(resumed, resumed.deadline + 2000), idle("Short break"))
  assert.equal(displayTime(-500), "00:00")
})

test("four focus periods earn three short breaks and then a long break", () => {
  let timer = idle()
  for (let round = 1; round <= 4; round++) {
    assert.deepEqual(timer, idle("Focus", round))
    const rest = advance(timer)
    assert.deepEqual(rest, idle(round === 4 ? "Long break" : "Short break", round))
    timer = advance(rest)
  }
  assert.deepEqual(timer, idle())
})

test("custom durations persist across intervals", () => {
  const durations = { Focus: 50, "Short break": 10, "Long break": 20 }
  const timer = idle("Focus", 4, durations)
  assert.equal(displayTime(advance(timer).remaining), "20:00")
  assert.equal(displayTime(advance(advance(timer)).remaining), "50:00")
})

test("inclusive byte ranges support initial probes, seeks and the final byte", () => {
  assert.deepEqual(audioRange("bytes=0-0", 100), { start: 0, end: 0 })
  assert.deepEqual(audioRange("bytes=80-120", 100), { start: 80, end: 99 })
  assert.deepEqual(audioRange("bytes=-10", 100), { start: 90, end: 99 })
  assert.deepEqual(audioRange("bytes=99-", 100), { start: 99, end: 99 })
  const a = audioRange("bytes=0-", 86_403_389)
  const b = audioRange(`bytes=${a.end + 1}-`, 86_403_389)
  assert.equal(a.end + 1, b.start)
  assert.ok(b.end < 86_403_389)
})

test("unsatisfiable, multipart and malformed ranges fail closed", () => {
  for (const header of ["bytes=100-", "bytes=-0", "bytes=60-5", "bytes=-", "bytes=0-1,2-3", "abc"]) {
    assert.equal(audioRange(header, 100), null)
  }
})

test("auto-start is opt-in per mode and damaged preferences stay safe", () => {
  const base = parsePreferences("bad json")
  assert.deepEqual(base.durations, presets.Classic)
  assert.equal(base.chime, true)
  for (const mode of modes) assert.equal(shouldAutoStart(mode, base), false)
  const settings = parsePreferences(JSON.stringify({
    durations: { ...presets.Deep, Focus: -1 }, autoBreak: true, autoFocus: "true", chime: false,
  }))
  assert.deepEqual(settings.durations, { Focus: 25, "Short break": 10, "Long break": 20 })
  assert.equal(settings.chime, false)
  assert.equal(shouldAutoStart("Short break", settings), true)
  assert.equal(shouldAutoStart("Long break", settings), true)
  assert.equal(shouldAutoStart("Focus", settings), false)
})
