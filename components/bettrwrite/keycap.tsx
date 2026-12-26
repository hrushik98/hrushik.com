import styles from "./bettrwrite.module.css"

type Look = { top: string; light: string; side: string; deep: string }

const LOOKS: Record<string, Look> = {
  Ctrl: { top: "#4b7cf0", light: "#7ea3ff", side: "#2c55b8", deep: "#1f3f8c" },
  Alt: { top: "#2fb574", light: "#6fdca2", side: "#1d8351", deep: "#136040" },
  E: { top: "#ff6a5e", light: "#ff9d90", side: "#cf4239", deep: "#9c2c26" },
}

/** A key of the hotkey, drawn as a character. Its pupils follow --look-x / --look-y. */
export function Keycap({ name }: { name: "Ctrl" | "Alt" | "E" }) {
  const c = LOOKS[name]
  const id = `cap-${name}`
  return (
    <svg viewBox="0 0 240 236" className={styles.capArt} aria-hidden>
      <defs>
        <linearGradient id={`${id}-top`} x1="0" y1="0" x2="0.4" y2="1">
          <stop offset="0" stopColor={c.light} />
          <stop offset="0.55" stopColor={c.top} />
        </linearGradient>
        <linearGradient id={`${id}-side`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={c.side} />
          <stop offset="1" stopColor={c.deep} />
        </linearGradient>
      </defs>
      <path
        d="M46 22h148c14 0 23 8 26 22l16 142c3 26-12 44-38 44H42c-26 0-41-18-38-44L20 44c3-14 12-22 26-22Z"
        fill={`url(#${id}-side)`}
      />
      <rect x="30" y="8" width="180" height="172" rx="34" fill={`url(#${id}-top)`} />
      <path d="M62 17h116c14 0 21 6 23 16-3-6-10-9-22-9H61c-12 0-19 3-22 9 2-10 9-16 23-16Z" fill="#fff" opacity=".5" />
      <text x="52" y="51" className={styles.capLegend}>{name}</text>

      <g transform="translate(0 12)">
      <g className={styles.eyes}>
        {[88, 152].map((x) => (
          <g key={x}>
            <circle cx={x} cy="98" r="25" fill="#fff" />
            <g className={styles.pupil}>
              <circle cx={x} cy="98" r="12.5" fill="#101116" />
              <circle cx={x + 4.5} cy="93" r="4" fill="#fff" />
            </g>
          </g>
        ))}
      </g>

      {name === "Ctrl" ? (
        <>
          <g fill="none" stroke="#101116" strokeWidth="6">
            <rect x="56" y="70" width="62" height="56" rx="18" />
            <rect x="122" y="70" width="62" height="56" rx="18" />
            <path d="M118 94q2-4 4 0" />
          </g>
          <path d="M104 149h32" stroke="#101116" strokeWidth="6" strokeLinecap="round" />
        </>
      ) : null}
      {name === "Alt" ? (
        <>
          <path d="M66 66q18-13 38-4" stroke="#0d3d28" strokeWidth="7" strokeLinecap="round" fill="none" />
          <path d="M104 146q17 9 32-5" stroke="#0d3d28" strokeWidth="6" strokeLinecap="round" fill="none" />
        </>
      ) : null}
      {name === "E" ? <path d="M96 138h48c0 17-11 27-24 27s-24-10-24-27Z" fill="#5c1512" /> : null}
      {name === "E" ? <path d="M108 158c4-6 20-6 24 0-3 5-7 7-12 7s-9-2-12-7Z" fill="#ffc2ba" /> : null}
      </g>
    </svg>
  )
}

/** Small key cap for running text. */
export function Key({ children, dark }: { children: string; dark?: boolean }) {
  return <kbd className={dark ? `${styles.key} ${styles.keyDark}` : styles.key}>{children}</kbd>
}
