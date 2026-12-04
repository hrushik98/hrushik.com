/**
 * hopecore — tiny CDN + live presence worker.
 *
 *   GET /img/<key>   → R2 object, edge-cached forever
 *   GET /presence    → WebSocket (JSON {count}) or JSON snapshot
 *   GET /health      → liveness check
 *
 * Deploy from this directory with `npx wrangler deploy`.
 */

export interface Env {
  IMAGES: R2Bucket
  PRESENCE: DurableObjectNamespace
}

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, HEAD, OPTIONS",
  "access-control-allow-headers": "content-type",
} as const

function json(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...CORS_HEADERS,
      ...(init.headers ?? {}),
    },
  })
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS })
    }

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "hopecore", at: new Date().toISOString() })
    }

    if (url.pathname === "/presence" || url.pathname === "/presence/") {
      const stub = env.PRESENCE.get(env.PRESENCE.idFromName("global"))
      return stub.fetch(request)
    }

    if (url.pathname.startsWith("/img/")) {
      const key = decodeURIComponent(url.pathname.slice("/img/".length))

      if (!key || key.includes("..") || key.startsWith("/")) {
        return new Response("Not found", { status: 404 })
      }

      const cache = caches.default
      const cacheKey = new Request(url.toString(), { method: "GET" })
      const hit = await cache.match(cacheKey)
      if (hit) return hit

      const object = await env.IMAGES.get(key)
      if (!object) {
        return new Response("Not found", { status: 404, headers: CORS_HEADERS })
      }

      const headers = new Headers(CORS_HEADERS)
      object.writeHttpMetadata(headers)
      headers.set("etag", object.httpEtag)
      headers.set("content-length", String(object.size))
      headers.set("cache-control", "public, max-age=31536000, immutable")
      headers.set("x-content-type-options", "nosniff")

      const response = new Response(object.body, { headers })
      ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}))
      return response
    }

    return new Response("Not found", { status: 404, headers: CORS_HEADERS })
  },
}

export default worker

type SocketAttachment = { joinedAt: number }

/**
 * A single Durable Object holds every open presence socket. Hibernation keeps
 * idle sockets free; the object wakes up when someone joins or leaves.
 */
export class Presence {
  private readonly state: DurableObjectState

  constructor(state: DurableObjectState) {
    this.state = state
  }

  async fetch(request: Request): Promise<Response> {
    const upgrade = request.headers.get("Upgrade")?.toLowerCase()

    if (upgrade !== "websocket") {
      return json({ count: this.liveSockets().length })
    }

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair)

    this.state.acceptWebSocket(server)
    server.serializeAttachment({ joinedAt: Date.now() } satisfies SocketAttachment)

    this.broadcast()
    return new Response(null, { status: 101, webSocket: client })
  }

  private liveSockets(): WebSocket[] {
    return this.state.getWebSockets().filter((ws) => ws.readyState === WebSocket.OPEN)
  }

  private broadcast() {
    const sockets = this.liveSockets()
    const message = JSON.stringify({ type: "count", count: sockets.length, at: Date.now() })

    for (const ws of sockets) {
      try {
        ws.send(message)
      } catch {
        // A dead socket will be cleaned up by the runtime.
      }
    }
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === "ping") {
      try {
        ws.send(JSON.stringify({ type: "pong", at: Date.now() }))
      } catch {
        // ignore
      }
    }
  }

  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code, "closed")
    } catch {
      // already closed
    }
    this.broadcast()
  }

  webSocketError(ws: WebSocket) {
    try {
      ws.close(1011, "error")
    } catch {
      // already closed
    }
    this.broadcast()
  }
}
