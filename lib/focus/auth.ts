import { passwordGate } from "@/lib/password-gate"

export const focus = passwordGate({
  scope: "focus",
  password: () => process.env.FOCUS_PASSWORD,
  path: "/focus",
  maxAge: 60 * 60 * 12,
})
