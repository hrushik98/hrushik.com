"use client"

import { useCallback, useEffect, useRef } from "react"

export type Cue = "tap" | "slide" | "start" | "pause" | "reset" | "lock"

// Short, non-musical contact sounds. Shape pitch and gain rather than loading
// a new media element for each interaction.
const contours: Record<Cue, [number, number, number, number]> = {
  tap: [780, 394, .07, .04],
  slide: [385, 980, .19, .057],
  start: [320, 620, .17, .06],
  pause: [490, 275, .14, .06],
  reset: [615, 185, .19, .044],
  lock: [260, 120, .12, .05],
}

function cue(context: AudioContext, kind: Cue) {
  const [from, to, duration, level] = contours[kind]
  const time = context.currentTime
  const wave = context.createOscillator()
  const gain = context.createGain()
  wave.frequency.setValueAtTime(from, time)
  wave.frequency.exponentialRampToValueAtTime(to, time + duration*.63)
  gain.gain.setValueAtTime(0, time)
  gain.gain.linearRampToValueAtTime(level, time+.008)
  gain.gain.exponentialRampToValueAtTime(.0001, time+duration)
  wave.connect(gain).connect(context.destination)
  wave.start(time)
  wave.stop(time+duration+.01)
}

// Fine stereo spray with scattered, damped impacts. One looping buffer, no
// per-drop timers and no background downloads or extra work on the server.
function makeRain(context: AudioContext) {
  const rate = 24000
  const bed = context.createBuffer(2, rate * 13, rate)
  for (let channel=0; channel<2; channel++) {
    const samples = bed.getChannelData(channel)
    let low = 0, mid = 0
    for (let i=0; i<samples.length; i++) {
      const noise = Math.random() * 2 - 1
      low += .046 * (noise-low)
      mid += .29 * (noise-mid)
      samples[i] = low*.72 + mid*.32 + noise*.045
    }
    for (let i=0; i<1600; i++) {
      const start = Math.floor(Math.random() * (samples.length-2100))
      const rateFactor = (.7+Math.random()) / 300
      const pitch = .17 + Math.random()*.87
      const amp = .03 + .17*Math.random()**3
      for (let j=0; j<1900; j++) {
        samples[start+j] += amp*Math.min(j/20,1)*Math.exp(-j*rateFactor)*Math.sin(j*pitch)
      }
    }
  }
  const source = context.createBufferSource()
  source.buffer = bed
  source.loop = true
  const gain = context.createGain()
  gain.gain.value = 0
  source.connect(gain).connect(context.destination)
  source.start()
  return { source, gain }
}

export function useSound(enabled: boolean, level: number) {
  const context = useRef<AudioContext | null>(null)
  const rain = useRef<ReturnType<typeof makeRain> | null>(null)

  const prepare = useCallback(() => {
    if (!window.AudioContext) return
    try {
      const ctx = context.current ??= new AudioContext()
      if (ctx.state === "suspended") void ctx.resume().catch(() => {})
      if (level > 0 && !rain.current) rain.current = makeRain(ctx)
      rain.current?.gain.gain.setTargetAtTime(level / 275, ctx.currentTime, .09)
      return ctx
    } catch { /* Playback controls should still work without Web Audio. */ }
  }, [level])

  const sound = useCallback((kind: Cue) => {
    if (!enabled && !level) return
    const ctx = prepare()
    if (ctx && enabled) cue(ctx, kind)
  }, [enabled, level, prepare])

  useEffect(() => {
    if (!level) {
      const bed = rain.current
      if (bed) {
        const now = bed.gain.context.currentTime
        bed.gain.gain.setTargetAtTime(0, now, .05)
        bed.source.stop(now + .4)
        rain.current = null
      }
      return
    }
    prepare()
    function resume() { prepare() }
    window.addEventListener("pointerdown", resume)
    window.addEventListener("keydown", resume)
    return () => {
      window.removeEventListener("pointerdown", resume)
      window.removeEventListener("keydown", resume)
    }
  }, [level, prepare])

  useEffect(() => () => {
    void context.current?.close()
    context.current = null
    rain.current = null
  }, [])
  return sound
}
