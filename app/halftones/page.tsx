/* eslint-disable @next/next/no-img-element */
import type { Metadata } from "next"
import Link from "next/link"
import { HALFTONES, halftoneUrl } from "@/lib/halftones"

const description = "Old paintings and prints, remade as single-ink halftones."
const cover = HALFTONES.find((h) => h.id === "23") ?? HALFTONES[0]

export const metadata: Metadata = {
  title: "halftones - hrushik",
  description,
  alternates: { canonical: "/halftones" },
  openGraph: {
    title: "halftones",
    description,
    type: "website",
    url: "https://www.hrushik.com/halftones",
    siteName: "hrushik.com",
    images: [{ url: halftoneUrl(cover.key, 2048), width: 2048, height: 1152 }],
  },
  twitter: {
    card: "summary_large_image",
    title: "halftones",
    description,
    images: [halftoneUrl(cover.key, 2048)],
  },
}

export default function HalftonesPage() {
  return (
    <main className="px-6 pt-14 pb-24 text-[15px] leading-[1.7] text-neutral-700">
      <header className="mx-auto max-w-6xl">
        <Link
          href="/"
          className="text-neutral-500 underline-offset-2 hover:text-neutral-900 hover:underline"
        >
          &larr; back
        </Link>
        <h1 className="mt-10 text-lg font-semibold leading-snug text-neutral-900">halftones</h1>
        <p className="mt-2 max-w-xl text-pretty">
          old paintings and prints, remade as single-ink halftones. i make these on demand, mostly as
          covers for my focus music. click one to open it full size.
        </p>
      </header>

      <ul className="mx-auto mt-10 grid max-w-6xl gap-x-6 gap-y-10 md:grid-cols-2">
        {HALFTONES.map((h, i) => (
          <li key={h.id}>
            <a
              href={halftoneUrl(h.key, 2048)}
              target="_blank"
              rel="noopener"
              className="block outline-offset-4 focus-visible:outline-2 focus-visible:outline-neutral-900"
            >
              <img
                src={halftoneUrl(h.key, 1024)}
                srcSet={`${halftoneUrl(h.key, 1024)} 1024w, ${halftoneUrl(h.key, 2048)} 2048w`}
                sizes="(min-width: 1200px) 564px, (min-width: 768px) 46vw, 92vw"
                width={2048}
                height={1152}
                alt={`${h.ink} halftone of ${h.title}${h.artist ? ` by ${h.artist}` : ""}`}
                loading={i < 4 ? "eager" : "lazy"}
                decoding="async"
                className="aspect-video w-full object-cover"
                style={{ backgroundColor: h.color }}
              />
            </a>
            <p className="mt-3 leading-snug text-neutral-900">{h.title}</p>
            <p className="mt-1 text-[13px] leading-snug text-neutral-500">
              after {h.artist || "an unknown artist"}, {h.date}
              {h.page && (
                <>
                  {" · "}
                  <a href={h.page} target="_blank" rel="noopener" className="link hover:text-neutral-900">
                    {h.source}
                  </a>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>

      <footer className="mx-auto mt-16 max-w-6xl border-t border-neutral-100 pt-6 text-[13px] text-neutral-500">
        <Link href="/" className="hover:text-neutral-900">
          hrushik.com
        </Link>{" "}
        · the originals are public domain (cc0), shared by the museums linked above
      </footer>
    </main>
  )
}
