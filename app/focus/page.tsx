import type { Metadata } from "next"
import { focus } from "@/lib/focus/auth"
import { FocusRoom } from "@/components/focus/room"

export const metadata: Metadata = {
  title: "Focus",
  description: "A Pomodoro timer for quiet work.",
  robots: { index: false, follow: false },
  openGraph: null,
  twitter: null,
}

export default async function FocusPage() {
  return <FocusRoom unlocked={await focus.isUnlocked()} />
}
