"use client"

import { useState } from "react"
import { Check, PencilLine, Plus } from "lucide-react"
import s from "./focus.module.css"

// Keep the task in this unlocked page only. It never enters history or storage.
export function Intention() {
  const [value, setValue] = useState("")
  const [editing, setEditing] = useState(false)
  if (!editing) return (
    <button className={s.intention} type="button" onClick={() => setEditing(true)}
      aria-label={value ? "Edit intention" : "Set intention"} title={value || "Set intention"}>
      {value ? <PencilLine size={14} /> : <Plus size={15} />}
      <span>{value || "Set intention"}</span>
    </button>
  )
  return (
    <form className={s.intention} onSubmit={(e) => {
      e.preventDefault()
      setValue(String(new FormData(e.currentTarget).get("task") || "").trim())
      setEditing(false)
    }}>
      <input name="task" defaultValue={value} maxLength={72} placeholder="What are you working on?"
        aria-label="Session intention" autoComplete="off" autoFocus onKeyDown={(e) => {
          if (e.key === "Escape") setEditing(false)
        }} />
      <button className={s.icon} type="submit" aria-label="Save intention"><Check size={17} /></button>
    </form>
  )
}
