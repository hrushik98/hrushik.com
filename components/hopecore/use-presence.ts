"use client"

import { useEffect, useState } from "react"
import { HOPECORE_PRESENCE_URL } from "@/lib/hopecore"

type Status = "connecting" | "live" | "offline"

type PresenceState = {
  count: number | null
  status: Status
}

/**
 * Live "people on this page" count.
 *
 * A WebSocket to the hopecore worker (Durable Object) broadcasts the current
 * number of open sockets. It reconnects with backoff and refreshes when the
 * tab becomes visible again.
 */
export function usePresence(): PresenceState {
  const [count, setCount] = useState<number | null>(null)
  const [status, setStatus] = useState<Status>("connecting")

  useEffect(() => {
    let stopped = false
    let socket: WebSocket | null = null
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0

    const connectSocket = () => {
      if (stopped) return

      setStatus((current) => (current === "live" ? current : "connecting"))

      let ws: WebSocket
      try {
        ws = new WebSocket(HOPECORE_PRESENCE_URL)
      } catch {
        scheduleReconnect()
        return
      }

      socket = ws

      const connectTimeout = setTimeout(() => {
        if (ws.readyState === WebSocket.CONNECTING) ws.close()
      }, 10_000)

      ws.onopen = () => {
        clearTimeout(connectTimeout)
        attempts = 0
        setStatus("live")
      }

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as { type?: string; count?: number }
          if (typeof data.count === "number") {
            setCount(data.count)
            setStatus("live")
          }
        } catch {
          // Ignore pongs and malformed frames.
        }
      }

      ws.onclose = () => {
        clearTimeout(connectTimeout)
        if (stopped || ws !== socket) return
        setStatus("offline")
        scheduleReconnect()
      }

      ws.onerror = () => {
        if (ws === socket) ws.close()
      }
    }

    const scheduleReconnect = () => {
      if (stopped) return
      attempts += 1
      const delay = Math.min(1000 * 2 ** Math.min(attempts, 4), 12000)
      retryTimer = setTimeout(connectSocket, delay)
    }

    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible" || stopped) return
      if (!socket || socket.readyState === WebSocket.CLOSED || socket.readyState === WebSocket.CLOSING) {
        if (retryTimer) clearTimeout(retryTimer)
        connectSocket()
      }
    }

    connectSocket()
    document.addEventListener("visibilitychange", onVisibilityChange)

    return () => {
      stopped = true
      document.removeEventListener("visibilitychange", onVisibilityChange)
      if (retryTimer) clearTimeout(retryTimer)
      socket?.close()
    }
  }, [])

  return { count, status }
}
