import type { Metadata } from "next"
import { Anek_Latin, Anek_Telugu } from "next/font/google"
import Link from "next/link"
import { Film } from "@/components/bettrwrite/film"
import { Hero } from "@/components/bettrwrite/hero"
import { Install, type Way } from "@/components/bettrwrite/install"
import { Key } from "@/components/bettrwrite/keycap"
import { MenuDemo } from "@/components/bettrwrite/menu-demo"
import { Reveal } from "@/components/bettrwrite/reveal"
import { Signature } from "@/components/bettrwrite/signature"
import styles from "@/components/bettrwrite/bettrwrite.module.css"

const latin = Anek_Latin({ subsets: ["latin"], variable: "--font-anek" })
const telugu = Anek_Telugu({ subsets: ["telugu"], variable: "--font-anek-te", preload: false })

const REPO = "https://github.com/hrushik98/bettrWrite"
const TITLE = "bettrWrite: fix your writing in any Linux app"
const DESCRIPTION =
  "Select text in any Linux app, press Ctrl+Alt+E, and AI fixes it right where you typed it. Free, open source, and written in Rust."
const IMAGE = { url: "/bettrwrite/og.jpg", width: 1200, height: 630, alt: "bettrWrite. Fixes your writing in any Linux app" }

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  keywords: ["bettrWrite", "Linux grammar checker", "AI writing", "Rust", "DeepSeek", "Ollama", "Wayland", "X11", "open source"],
  alternates: { canonical: "/bettrwrite" },
  openGraph: { title: TITLE, description: DESCRIPTION, type: "website", url: "/bettrwrite", siteName: "hrushik.com", images: [IMAGE] },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [IMAGE] },
}

/** Rendered again at most once an hour, so a new release shows up without a deploy. */
export const revalidate = 3600

async function latestPackage(): Promise<{ version: string; url: string; file: string } | null> {
  try {
    const answer = await fetch("https://api.github.com/repos/hrushik98/bettrWrite/releases/latest", {
      headers: { Accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(5000),
    })
    if (!answer.ok) return null
    const release: { tag_name: string; assets: { name: string; browser_download_url: string }[] } = await answer.json()
    const deb = release.assets.find((asset) => asset.name.endsWith("_amd64.deb"))
    return deb ? { version: release.tag_name, url: deb.browser_download_url, file: deb.name } : null
  } catch {
    return null
  }
}

const FROM_SOURCE: Way = {
  id: "source",
  name: "Build with Rust",
  lines: ["sudo apt install build-essential", `cargo install --locked --git ${REPO}`, "~/.cargo/bin/bettrwrite setup"],
  note: "Needs Rust 1.92 or later.",
}

const QUESTIONS: [string, React.ReactNode][] = [
  ["Does it really work in any app?", "Anywhere you can select and paste text: browsers, mail, chat, editors, office apps. Terminals are the exception. They can't replace selected text, so there the result is pasted at the cursor instead."],
  ["What does it cost?", "bettrWrite is free. You bring your own AI key and pay that provider directly for what you use. With a local model through Ollama, you pay nothing."],
  ["Where does my text go?", "Only the text you select is sent, and only to the AI provider you picked, plus any fallback you add yourself. For text that must stay on your computer, use Ollama."],
  ["How long does a fix take?", "Usually 2 to 5 seconds, depending on your provider. Quick fix (Ctrl+Alt+Q) is faster, but misses more."],
  ["Does it work on Wayland?", "Yes. Wayland doesn't let apps listen for hotkeys, so you add them once in your desktop's settings. It's tested on Sway and GNOME's compositor. KDE and Hyprland should work, but haven't been tested yet. Wayland also hides typing and clicks from bettrWrite, so there, wait for the fix before you go on."],
  ["Is there a Mac or Windows version?", "No, just Linux. The code is open, so a port is welcome."],
]

export default async function BettrWritePage() {
  const deb = await latestPackage()
  const ways: Way[] = deb
    ? [{ id: "deb", name: "Debian, Ubuntu, Mint", lines: [`wget ${deb.url}`, `sudo apt install ./${deb.file}`, "bettrwrite setup"], note: `${deb.version}, for 64-bit Intel and AMD computers.` }, FROM_SOURCE]
    : [FROM_SOURCE]

  return (
    <div className={`${latin.variable} ${telugu.variable} ${styles.page}`}>
      <a href="#main" className={styles.skip}>Skip to content</a>
      <header className={styles.nav}>
        <a href="#main" className={styles.brand}>bettr<b>Write</b></a>
        <nav className={styles.pill} aria-label="Page">
          <a href="#try">Try it</a>
          <a href="#questions">Questions</a>
          <a href="#install" className={styles.pillButton}>Install</a>
        </nav>
        <Link href="/" className={styles.home}>by hrushik</Link>
      </header>

      <main id="main">
        <section className={styles.hero}>
          <Hero>
            <p className={styles.lead}>
              Select text in any Linux app and press the hotkey. AI fixes it right where you typed it. No copying, no pasting, no chat window.
            </p>
            <div className={styles.buttons}>
              <a href="#install" className={styles.primary}>Install it</a>
              <a href="#film" className={styles.secondary}>Watch the film</a>
              <a href={REPO} className={styles.secondary}>GitHub</a>
            </div>
            <ul className={styles.facts}>
              <li>Free and open source</li>
              <li>Written in Rust</li>
              <li>Bring your own AI</li>
            </ul>
          </Hero>
        </section>

        <section id="film" className={styles.filmSection} aria-label="Launch film">
          <Film />
        </section>

        <section className={styles.revealSection}>
          <Reveal text="You typed it fast and it shows. Select it, press [Ctrl] [Alt] [E] and the fixed version lands in the same spot. Changed your mind? [Ctrl] [Alt] [Z] brings yours back." />
        </section>

        <section id="try" className={styles.dark}>
          <div className={styles.inner}>
            <h2 className={styles.h2}>Or just tell it what&nbsp;to&nbsp;do.</h2>
            <p className={styles.sub}>
              <Key dark>Ctrl</Key> <Key dark>Alt</Key> <Key dark>Space</Key> opens a menu. Pick an action, or type your own.
            </p>
            <MenuDemo />
            <p className={styles.fine}>Real answers from bettrWrite with DeepSeek, recorded for this page. Waiting time shortened.</p>
          </div>
        </section>

        <section className={styles.inner}>
          <h2 className={styles.h2}>Careful with your words.</h2>
          <div className={styles.bento}>
            <article className={styles.wide}>
              <h3>Keep typing. It backs off.</h3>
              <p>If you type, click or switch windows while it works, nothing gets replaced. The result waits on your clipboard instead.</p>
              <div className={styles.artClip} aria-hidden>
                <span>and another th<i /></span>
                <span>Result copied. Paste it when you&apos;re ready.</span>
              </div>
            </article>
            <article>
              <h3>Undo, everywhere.</h3>
              <p>Even in apps that have no undo of their own. You have 10 minutes to change your mind.</p>
              <div className={styles.artKeys} aria-hidden><Key>Ctrl</Key><Key>Alt</Key><Key>Z</Key></div>
            </article>
            <article>
              <h3>Your AI, your choice.</h3>
              <p>DeepSeek, OpenAI, anything with an OpenAI-compatible API, or a local model with Ollama.</p>
              <ul className={styles.artList} aria-hidden><li>DeepSeek</li><li>OpenAI</li><li>Ollama</li><li>OpenRouter</li></ul>
            </article>
            <article className={styles.wide}>
              <h3>Make your own actions.</h3>
              <p>Five lines in a text file, and it&apos;s on your keyboard.</p>
              <pre className={styles.artCode} tabIndex={0}><code>{`[[actions]]
id = "friendly"
name = "Make it friendlier"
prompt = "Rewrite the text so it sounds warm and friendly."
hotkey = "ctrl+alt+g"`}</code></pre>
            </article>
          </div>
        </section>

        <section className={`${styles.inner} ${styles.compare}`}>
          <h2 className={styles.h2}>Two steps. Not seven.</h2>
          <div className={styles.columns}>
            <div className={styles.old}>
              <h3>With a chat window</h3>
              <ol><li>Copy the text</li><li>Find the chat tab</li><li>Paste it</li><li>Type &quot;fix the grammar&quot;</li><li>Copy the answer</li><li>Go back to your app</li><li>Paste it over the original</li></ol>
            </div>
            <div className={styles.new}>
              <h3>With bettrWrite</h3>
              <ol><li>Select the text</li><li>Press <Key>Ctrl</Key> <Key>Alt</Key> <Key>E</Key></li></ol>
              <p>That&apos;s it. You never left the app.</p>
            </div>
          </div>
        </section>

        <section id="install" className={`${styles.inner} ${styles.install}`}>
          <h2 className={styles.h2}>Install it once. Use it everywhere.</h2>
          <p className={styles.sub}>Setup asks for your AI provider and key, then starts bettrWrite now and at every login.</p>
          {deb ? (
            <div className={styles.buttons}>
              <a href={deb.url} className={styles.primary}>Download the .deb</a>
            </div>
          ) : null}
          <Install ways={ways} />
          <p className={styles.fine}>
            On Wayland, <a href={`${REPO}#wayland`}>add the hotkeys in your desktop&apos;s settings</a>.
          </p>
        </section>

        <section id="questions" className={`${styles.inner} ${styles.faq}`}>
          <h2 className={styles.h2}>Questions, answered.</h2>
          <div>
            {QUESTIONS.map(([question, answer]) => (
              <details key={question} name="questions">
                <summary>{question}<i aria-hidden /></summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </section>
      </main>

      <footer className={styles.footer}>
        <Signature />
        <div className={styles.buttons}>
          <a href="#install" className={styles.primaryLight}>Install it</a>
          <a href={REPO} className={styles.ghost}>Star it on GitHub</a>
        </div>
        <div className={styles.legal}>
          <span>MIT licensed</span>
          <Link href="/">Made by Hrushik</Link>
        </div>
      </footer>
    </div>
  )
}
