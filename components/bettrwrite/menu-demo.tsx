"use client"

import { useEffect, useRef, useState } from "react"
import { Key } from "./keycap"
import styles from "./bettrwrite.module.css"

const DRAFT =
  "hey sorry for the late reply, me and tom was stuck in meetings all day. can you sent me the report before friday? its kinda urgent, the client keep asking about it"

/** Unedited answers from bettrWrite's prompts and DeepSeek. */
const ACTIONS: { name: string; typed?: boolean; keys?: string[]; lang?: string; answer: string }[] = [
  {
    name: "Fix grammar and spelling",
    keys: ["Ctrl", "Alt", "E"],
    answer:
      "hey sorry for the late reply, Tom and I were stuck in meetings all day. can you send me the report before Friday? it's kinda urgent, the client keeps asking about it",
  },
  {
    name: "Make formal",
    answer:
      "Hello, apologies for the late reply; Tom and I were in meetings all day. Could you please send me the report before Friday? It is quite urgent, as the client keeps asking about it.",
  },
  {
    name: "translate to telugu",
    typed: true,
    lang: "te",
    answer:
      "హే, ఆలస్యంగా రిప్లై ఇచ్చినందుకు క్షమించండి, నేను మరియు టామ్ రోజంతా మీటింగ్స్లో చిక్కుకుపోయాము. శుక్రవారం కంటే ముందు రిపోర్ట్ నాకు పంపించగలరా? ఇది కొంచెం అర్జెంట్, క్లయింట్ దాని గురించి అడుగుతూనే ఉన్నారు",
  },
  {
    name: "3 bullet points",
    typed: true,
    answer:
      "- Apologies for the late reply; Tom and I were stuck in meetings all day.\n- Could you send me the report before Friday?\n- It’s urgent because the client keeps asking about it.",
  },
  {
    name: "sound like a pirate",
    typed: true,
    answer:
      "Ahoy, sorry fer the late reply, me an’ Tom were stuck in meetings all day. Can ye send me the report afore Friday? It be mighty urgent, the client keeps askin’ about it.",
  },
]

export function MenuDemo() {
  const [picked, setPicked] = useState<number | null>(null)
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState(false)
  const [shown, setShown] = useState<number | null>(null)
  const timers = useRef<number[]>([])
  const stop = () => timers.current.forEach(clearTimeout)
  useEffect(() => stop, [])

  const run = (index: number) => {
    stop()
    const { name, typed } = ACTIONS[index]
    const step = 34
    const wait = typed ? name.length * step + 160 : 0
    setPicked(index)
    setQuery("")
    setBusy(!typed)
    timers.current = typed ? [...name].map((_, i) => window.setTimeout(() => setQuery(name.slice(0, i + 1)), (i + 1) * step)) : []
    timers.current.push(
      window.setTimeout(() => setBusy(true), wait),
      window.setTimeout(() => {
        setBusy(false)
        setShown(index)
      }, wait + 750),
    )
  }
  const undo = () => {
    stop()
    setBusy(false)
    setQuery("")
    setPicked(null)
    setShown(null)
  }

  const result = shown === null ? null : ACTIONS[shown]
  const waiting = picked !== null && picked !== shown
  return (
    <div className={styles.demo}>
      <div className={styles.note}>
        <div className={styles.noteBar}>
          <span>Message to Priya</span>
          <button type="button" onClick={undo} disabled={result === null}>
            Undo <span className={styles.undoKeys}><Key dark>Ctrl</Key> <Key dark>Alt</Key> <Key dark>Z</Key></span>
          </button>
        </div>
        <p aria-live="polite" lang={result?.lang} className={styles.noteText}>
          <span key={shown ?? "draft"} data-selected={waiting} data-new={result !== null}>{result ? result.answer : DRAFT}</span>
        </p>
        <p className={styles.status} data-busy={busy}>
          {busy ? "Working on it..." : result ? "Replaced, right where it was." : "Pick something from the menu."}
        </p>
      </div>
      <div className={styles.menu}>
        <div className={styles.query} data-empty={!query}>{query || "Search, or type what to do..."}<i aria-hidden /></div>
        <ul>
          {ACTIONS.map((action, i) => (
            <li key={action.name}>
              <button type="button" aria-pressed={picked === i} onClick={() => run(i)}>
                <span className={styles.number}>{i + 1}</span>
                {action.typed ? <span className={styles.tell}>Tell the AI</span> : null}
                <span>{action.name}</span>
                {action.keys ? <span className={styles.rowKeys}>{action.keys.map((k) => <Key dark key={k}>{k}</Key>)}</span> : null}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
