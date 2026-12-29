"use client"

import { useEffect, useRef } from "react"
import { train } from "./train"
import s from "./scene.module.css"

export const weather = ["Still", "Drizzle", "Rain", "Downpour"] as const
export type Weather = (typeof weather)[number]

// Screen-blended light sprites are reused by all buildings and mist layers.
function glow(color: string) {
  const surface = document.createElement("canvas")
  surface.width = surface.height = 128
  const ctx = surface.getContext("2d")!
  const gradient = ctx.createRadialGradient(64,64,0,64,64,64)
  for (const [position, alpha] of [[0,1],[.16,.67],[.5,.21],[1,0]]) {
    gradient.addColorStop(position, `rgba(${color},${alpha})`)
  }
  ctx.fillStyle = gradient
  ctx.fillRect(0,0,128,128)
  return surface
}

const beacons = [[1542,38],[1540,235],[342,377],[380,384],[446,424],[577,566],[859,631],
  [1100,749],[1273,433],[1396,402],[1452,404],[1647,371]]
const windows = [[183,487,81],[253,688,87],[264,883,78],[576,656,22],[798,801,25],[880,787,32],
  [1133,875,18],[1202,863,19],[1447,786,20],[1587,896,57],[1542,416,137],[1544,168,55]]

function animate(canvas: HTMLCanvasElement, intensity: number) {
  const ctx = canvas.getContext("2d", { alpha: true })
  if (!ctx) return
  const ember = glow("255,109,40"), ruby = glow("255,25,18"), haze = glow("118,173,201")
  let width = 0, height = 0, scale = 1, dx = 0, dy = 0
  let frame = 0, previous = 0, elapsed = 0
  const rain = Array.from({ length: 4 }, (_, layer) => ({
    length: [7, 13, 21, 32][layer],
    speed: [355, 535, 743, 960][layer],
    drops: Array.from({ length: [950, 515, 233, 68][layer] },
      () => ({ x: Math.random(), y: Math.random(), v: .78 + Math.random() * .44 })),
  }))
  const splashes = Array.from({ length: 42 }, () => ({
    x: Math.random(), y: Math.random(), phase: Math.random(), speed: .8 + Math.random(),
  }))

  function resize() {
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    // Cap total fill rate even on large Retina displays.
    const density = Math.min(window.devicePixelRatio, 1.6, Math.sqrt(2_600_000 / (w*h)))
    width = canvas.width = Math.round(w*density)
    height = canvas.height = Math.round(h*density)
    scale = Math.max(width/1672, height/941)
    const position = matchMedia("(max-width: 480px)").matches ? .96 :
      matchMedia("(max-aspect-ratio: 17/10)").matches ? .97 : .5
    dx = (width - 1672*scale)*position
    dy = (height - 941*scale)/2
  }

  function paint(c: CanvasRenderingContext2D, t: number, dt: number) {
    c.setTransform(1,0,0,1,0,0)
    c.clearRect(0,0,width,height)
    c.setTransform(scale,0,0,scale,dx,dy)
    train(c, (t + 2.7) % 51)
    c.globalCompositeOperation = "screen"
    for (let i=0; i<9; i++) {
      const x = 190 + i*173 + 114*Math.sin(t*.047 + i*3)
      const y = 446 + 106*Math.sin(t*.08 + i*2)
      c.globalAlpha = .055 + .025*Math.cos(t*.19+i)
      c.drawImage(haze,x-353,y-86,706,172)
    }
    windows.forEach(([x,y,r],i) => {
      c.globalAlpha = .11 + .085*Math.sin(t*(.52+i*.09)+i*5) + .02*Math.cos(t*3.3+i)
      c.drawImage(ember,x-r,y-r,2*r,2*r)
    })
    beacons.forEach(([x,y],i) => {
      const pulse = Math.pow(Math.max(0,Math.sin(t*(i < 2 ? 2.5 : 1.55+i*.047) + (i<2 ? 0 : i*5))), 4)
      c.globalAlpha = .05 + .93*pulse
      const radius = (i === 0 ? 18 : 10) * (1 + pulse*.4)
      c.drawImage(ruby,x-radius,y-radius,2*radius,2*radius)
      c.fillStyle = "#ffc7ac"
      c.fillRect(x-1,y-1,2,2)
    })

    // Elliptical crowns expand on the perspective plane of the wet roof.
    c.lineWidth = .8
    for (const drop of splashes) {
      const progress = (t*drop.speed + drop.phase) % 1
      const x = 20 + drop.x * 471
      const edge = 836 + Math.max(0,x-160)*.24 + (x<170 ? 30 : 0)
      const y = edge + drop.y*(946-edge)
      const radius = 1.2 + 10*Math.sqrt(progress)
      c.globalAlpha = .55 * (1-progress) * Math.min(1,intensity)
      c.strokeStyle = x > 212 && x < 326 ? "#ffda9e" : "#a7daff"
      c.beginPath()
      c.ellipse(x,y,radius,radius*.21,-.05,0,Math.PI*2)
      c.stroke()
    }

    // Draw streaks in batches, with nearer drops falling faster. Wrap them
    // beyond the viewport rather than respawning the whole field per frame.
    c.setTransform(1,0,0,1,0,0)
    c.strokeStyle = "#c1e8ff"
    const wind = -.056 + .039*Math.sin(t*.63) + .021*Math.cos(t*1.27)
    const size = Math.min(1.65,scale)
    rain.forEach((layer,i) => {
      const count = Math.floor(layer.drops.length*intensity*Math.min(1,width/(height*1.5)))
      c.globalAlpha = [.16,.22,.26,.32][i]
      c.lineWidth = Math.max(.62, size*(.57 + i*.21))
      c.beginPath()
      for (let n=0; n<count; n++) {
        const d = layer.drops[n]
        const distance = dt * layer.speed * size * d.v
        d.y = (d.y + distance/(height+70))%1
        d.x = (1 + d.x + wind*distance/width)%1
        const x = d.x*width, y = d.y*(height+70)-35
        const length = layer.length*d.v*size
        c.moveTo(x,y)
        c.lineTo(x+wind*length,y+length)
      }
      c.stroke()
    })
    c.globalAlpha = 1
    c.globalCompositeOperation = "source-over"
  }

  function tick(now: number) {
    frame = requestAnimationFrame(tick)
    if (now-previous < 1000/30 - 1) return
    const dt = Math.min(.08, (now-previous)/1000)
    previous = now
    elapsed += dt
    paint(ctx!, elapsed, dt)
  }
  function visibility() {
    cancelAnimationFrame(frame)
    if (!document.hidden) frame = requestAnimationFrame(tick)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  visibility()
  document.addEventListener("visibilitychange",visibility)
  return () => {
    observer.disconnect()
    cancelAnimationFrame(frame)
    document.removeEventListener("visibilitychange",visibility)
  }
}

export function Scene({ rain, dim }: { rain: Weather; dim: number }) {
  const view = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = view.current
    if (!canvas || rain === "Still") return
    const stop = animate(canvas, { Drizzle: .24, Rain: .58, Downpour: 1 }[rain])
    return () => {
      stop?.()
      canvas.width = canvas.width
    }
  }, [rain])

  return <div className={s.scene} aria-hidden>
    <canvas ref={view} />
    <div style={{ opacity: dim/100 }} />
  </div>
}
