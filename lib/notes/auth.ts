import { passwordGate } from "@/lib/password-gate"

export const notes = passwordGate({
  scope: "notes",
  password: () => process.env.NOTES_PASSWORD,
  path: "/",
  maxAge: 60 * 60 * 24 * 30,
})

export const { configured: notesConfigured, isUnlocked, requireUnlocked } = notes
