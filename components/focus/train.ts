// The painted rails are calibrated in the 1672 x 941 artwork's coordinates.
// Sample the centreline at equal time intervals, widening towards the camera.
const rail = [
  [1116, 678, 4], [1162, 689, 5], [1205, 700, 6], [1249, 711, 8],
  [1295, 724, 10], [1340, 741, 13], [1373, 764, 15], [1382, 792, 18],
  [1362, 826, 22], [1311, 868, 27], [1225, 918, 34], [1100, 977, 42], [942, 1045, 52],
]

function point(t: number) {
  const i = Math.max(1, Math.min(rail.length - 3, Math.floor(t)))
  const u = Math.max(0, Math.min(t - i, 1))
  const [x, y, w] = rail[i].map((b, k) => {
    const a = rail[i-1][k], c = rail[i+1][k], d = rail[i+2][k]
    return b + .5 * u * (c - a + u * (2*a - 5*b + 4*c - d + u * (3*b - a - 3*c + d)))
  })
  return { x, y, w }
}

type Vertex = [number, number]

export function train(ctx: CanvasRenderingContext2D, seconds: number) {
  const front = seconds * .78
  if (front < 1 || front > 15) return
  ctx.save()
  // The gantries and foreground railings sit in front of the train.
  ctx.beginPath()
  ctx.rect(1150, 640, 270, 310)
  for (const [x, y, w, h] of [[1316,685,6,197],[1225,777,11,172],[1322,798,98,4],[1205,644,3,72]]) {
    ctx.rect(x,y,w,h)
  }
  ctx.clip("evenodd")

  function polygon(color: string, ...corners: Vertex[]) {
    ctx.fillStyle = color
    ctx.beginPath()
    for (const [x,y] of corners) ctx.lineTo(x,y)
    ctx.closePath()
    ctx.fill()
  }

  // Project the carriage's width perpendicular to its heading on the track
  // plane. The visible side changes as the train rounds the bend.
  const squash = .43
  for (let n = 4; n >= 0; n--) {
    const t = front - n*.77
    if (t <= 1 || t > 11.75) continue
    const a = point(t - .74), b = point(t)
    const dx = b.x - a.x, dy = (b.y - a.y)/squash
    const length = Math.hypot(dx,dy) || 1
    const acrossX = dy/length, acrossY = -dx*squash/length
    function corner(u: number, offset: number, h: number): Vertex {
      const w = a.w+(b.w-a.w)*u
      return [a.x+dx*u + w*offset*acrossX, a.y+(b.y-a.y)*u + w*(offset*acrossY-h)]
    }
    const side = dx >= 0 ? -.48 : .48
    function wall(from: number, to: number, bottom: number, top: number, color: string) {
      polygon(color, corner(from,side,bottom),corner(to,side,bottom),corner(to,side,top),corner(from,side,top))
    }
    function face(l: number, r: number, bottom: number, top: number, color: string) {
      polygon(color,corner(1,l,bottom),corner(1,r,bottom),corner(1,r,top),corner(1,l,top))
    }
    ctx.globalAlpha = Math.min(1, (t - 1) * 1.8)
    wall(0,1,.04,1,"#1f3546")
    wall(0,1,.14,.92,"#345061")
    wall(0,1,.24,.32,"#df673d")
    for (let j = 0; j < 7; j++) {
      const start = .045 + j*.132
      wall(start,start+.104,.41,.81,"#0c2132")
      wall(start+.008,start+.096,.46,.76,(n+j)%4 ? "#ffd89b" : "#ce9055")
    }
    wall(0,1,.9,.96,"#a6c0c7")
    polygon("#4b687a",corner(0,-.48,.96),corner(1,-.48,.96),corner(1,.48,.96),corner(0,.48,.96))
    polygon("#73909d",corner(0,-.31,.97),corner(1,-.31,.97),corner(1,.31,.97),corner(0,.31,.97))
    for (const u of [.17,.58]) {
      polygon("#385261",corner(u,-.25,1),corner(u+.24,-.25,1),corner(u+.24,.25,1),corner(u,.25,1))
    }
    face(-.48,.48,.05,.96,"#142b3b")
    if (n) continue
    face(-.47,.47,.12,.94,"#527586")
    face(-.42,.42,.4,.86,"#0a1928")
    face(-.03,.03,.4,.86,"#334d5e")
    face(-.45,.45,.27,.34,"#e37d44")
    face(-.18,.18,.74,.83,"#ffb262")
    ctx.globalCompositeOperation = "lighter"
    for (const side of [-.29,.29]) {
      const [x,y] = corner(1,side,.2)
      ctx.fillStyle = "#fff6cd"
      ctx.beginPath()
      ctx.arc(x,y,b.w*.085,0,Math.PI*2)
      ctx.fill()
    }
    const r = point(front + .38)
    for (const [x,y,radius,alpha] of [[b.x,b.y-.2*b.w,b.w*1.5,.67],[r.x,r.y,r.w*1.6,.35]]) {
      const glow = ctx.createRadialGradient(x,y,0,x,y,radius)
      glow.addColorStop(0, `rgba(255,181,95,${alpha})`)
      glow.addColorStop(1, "rgba(255,154,71,0)")
      ctx.fillStyle = glow
      ctx.fillRect(x-radius,y-radius,2*radius,2*radius)
    }
  }
  ctx.restore()
}
