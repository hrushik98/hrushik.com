import type { Metadata } from "next"
import Link from "next/link"
import { ArrowLeft, Sparkles } from "lucide-react"
import { HopeCarousel } from "@/components/hopecore/hope-carousel"
import { PresenceBadge } from "@/components/hopecore/presence-badge"
import { HOPECORE_COUNT, HOPECORE_IMAGES } from "@/lib/hopecore-images"
import { hopecoreImageUrl } from "@/lib/hopecore"

export const metadata: Metadata = {
  title: "keep going — hrushik",
  description:
    "A small collection of hope-core for the days that ask a little more. Swipe through, take a breath, stay.",
  alternates: { canonical: "/keep-going" },
  openGraph: {
    title: "keep going",
    description: "A small collection of hope-core for the days that ask a little more.",
    type: "website",
    url: "https://www.hrushik.com/keep-going",
    images: [{ url: hopecoreImageUrl(HOPECORE_IMAGES[0].id, "full", HOPECORE_IMAGES[0].version) }],
  },
  twitter: {
    card: "summary_large_image",
    title: "keep going",
    description: "A small collection of hope-core for the days that ask a little more.",
    images: [hopecoreImageUrl(HOPECORE_IMAGES[0].id, "full", HOPECORE_IMAGES[0].version)],
  },
}

export default function KeepGoingPage() {
  return (
    <main className="relative min-h-dvh overflow-x-hidden bg-[#f5f0e6] text-neutral-800">
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_top,#fdfaf4_0%,transparent_58%),radial-gradient(ellipse_at_bottom_right,#ecdfca_0%,transparent_52%)]"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-gradient-to-b from-white/40 to-transparent"
      />

      <div className="relative mx-auto flex min-h-dvh w-full max-w-2xl flex-col px-5 pt-5 pb-10 sm:px-8 sm:pt-7">
        <header className="flex items-center justify-between">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-[12px] text-neutral-500 transition-colors hover:text-neutral-900"
          >
            <ArrowLeft className="size-3.5" strokeWidth={1.8} />
            hrushik.com
          </Link>
          <span className="inline-flex items-center gap-1.5 text-[10px] tracking-[0.22em] text-neutral-400 uppercase">
            <Sparkles className="size-3" strokeWidth={1.6} />
            hope-core
          </span>
        </header>

        <section className="mt-9 flex flex-col items-center text-center sm:mt-12">
          <PresenceBadge />

          <h1 className="mt-6 font-serif text-[clamp(3.1rem,11vw,4.9rem)] leading-[0.95] tracking-[-0.035em] text-neutral-900">
            keep going.
          </h1>
          <p className="mt-5 max-w-sm text-pretty text-[14px] leading-6 text-neutral-500">
            for the days that ask a little more. swipe through, take a breath, stay a while.
          </p>
        </section>

        <HopeCarousel />

        <footer className="mt-auto flex flex-col items-center gap-2 pt-12 text-center text-[11px] text-neutral-400">
          <p>{HOPECORE_COUNT} little reminders · collected with care</p>
          <p>
            if you&apos;re here, you&apos;re already doing it.{" "}
            <Link
              href="/"
              className="underline decoration-neutral-300 underline-offset-2 transition-colors hover:text-neutral-700"
            >
              back home
            </Link>
          </p>
        </footer>
      </div>
    </main>
  )
}
