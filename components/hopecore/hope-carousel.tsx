/* eslint-disable @next/next/no-img-element */
"use client"

import { useCallback, useEffect, useState, type KeyboardEvent } from "react"
import useEmblaCarousel from "embla-carousel-react"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { HOPECORE_IMAGES, type HopeCoreImage } from "@/lib/hopecore-images"
import { hopecoreImageUrl } from "@/lib/hopecore"

function pad(value: number) {
  return value.toString().padStart(2, "0")
}

function HopeCard({
  image,
  index,
  total,
}: {
  image: HopeCoreImage
  index: number
  total: number
}) {
  const src = hopecoreImageUrl(image.id, "full", image.version)
  const srcSet = image.smallWidth
    ? `${hopecoreImageUrl(image.id, "small", image.version)} ${image.smallWidth}w, ${src} ${image.width}w`
    : `${src} ${image.width}w`

  return (
    <figure
      className="relative mx-auto aspect-square w-full max-w-[min(100%,68svh)] select-none overflow-hidden rounded-[28px] border border-white/50 bg-neutral-200 shadow-[0_24px_70px_-30px_rgba(72,53,24,0.5)]"
      style={{ backgroundColor: image.color }}
    >
      <img
        aria-hidden
        alt=""
        src={src}
        srcSet={srcSet}
        sizes="(max-width: 768px) 92vw, 620px"
        loading={index < 2 ? "eager" : "lazy"}
        decoding="async"
        draggable={false}
        className="absolute inset-0 size-full scale-110 object-cover opacity-70 blur-2xl saturate-125"
      />
      <div aria-hidden className="absolute inset-0 bg-black/10" />

      <img
        alt={`Hope-core card ${index + 1} of ${total}`}
        src={src}
        srcSet={srcSet}
        sizes="(max-width: 768px) 92vw, 620px"
        width={image.width}
        height={image.height}
        loading={index === 0 ? "eager" : "lazy"}
        fetchPriority={index === 0 ? "high" : "auto"}
        decoding="async"
        draggable={false}
        className="relative z-10 size-full object-contain p-2 sm:p-3"
      />

      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-20 bg-gradient-to-t from-black/15 via-transparent to-white/5"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-30 rounded-[28px] ring-1 ring-white/40 ring-inset"
      />
    </figure>
  )
}

export function HopeCarousel({ images = HOPECORE_IMAGES }: { images?: HopeCoreImage[] }) {
  const total = images.length
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: true,
    align: "center",
    duration: 24,
  })
  const [selected, setSelected] = useState(0)

  const onSelect = useCallback(() => {
    if (emblaApi) setSelected(emblaApi.selectedScrollSnap())
  }, [emblaApi])

  useEffect(() => {
    if (!emblaApi) return

    emblaApi.on("select", onSelect)
    emblaApi.on("reInit", onSelect)

    return () => {
      emblaApi.off("select", onSelect)
      emblaApi.off("reInit", onSelect)
    }
  }, [emblaApi, onSelect])

  const scrollPrev = useCallback(() => emblaApi?.scrollPrev(), [emblaApi])
  const scrollNext = useCallback(() => emblaApi?.scrollNext(), [emblaApi])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft") {
      event.preventDefault()
      scrollPrev()
    } else if (event.key === "ArrowRight") {
      event.preventDefault()
      scrollNext()
    }
  }

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Hope-core cards"
      className="mx-auto mt-9 w-full max-w-[620px] sm:mt-11"
    >
      <div
        ref={emblaRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="cursor-grab overflow-hidden rounded-[28px] outline-none select-none focus-visible:ring-2 focus-visible:ring-neutral-400/60 focus-visible:ring-offset-4 focus-visible:ring-offset-[#f5f0e6] active:cursor-grabbing"
      >
        <div className="flex touch-pan-y">
          {images.map((image, index) => (
            <div
              key={image.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${index + 1} of ${total}`}
              className="min-w-0 flex-[0_0_100%]"
            >
              <HopeCard image={image} index={index} total={total} />
            </div>
          ))}
        </div>
      </div>

      <div className="mt-5 flex items-center justify-between gap-5">
        <button
          type="button"
          onClick={scrollPrev}
          aria-label="Previous card"
          className="grid size-11 shrink-0 place-items-center rounded-full border border-[#dfd5c5] bg-white/60 text-neutral-600 shadow-sm backdrop-blur-sm transition hover:border-[#cfc2ad] hover:bg-white hover:text-neutral-950 active:scale-95"
        >
          <ArrowLeft className="size-[18px]" strokeWidth={1.7} />
        </button>

        <div className="flex min-w-0 flex-1 flex-col items-center gap-2.5">
          <div className="h-px w-full max-w-[190px] overflow-hidden bg-[#dcd1c0]">
            <div
              className="h-px bg-neutral-700/70 transition-[width] duration-300 ease-out"
              style={{ width: `${((selected + 1) / total) * 100}%` }}
            />
          </div>
          <p className="text-[11px] tracking-[0.18em] text-neutral-400 uppercase" aria-live="polite">
            <span className="tabular-nums text-neutral-700">{pad(selected + 1)}</span>
            <span className="px-1.5">/</span>
            <span className="tabular-nums">{pad(total)}</span>
          </p>
        </div>

        <button
          type="button"
          onClick={scrollNext}
          aria-label="Next card"
          className="grid size-11 shrink-0 place-items-center rounded-full border border-[#dfd5c5] bg-white/60 text-neutral-600 shadow-sm backdrop-blur-sm transition hover:border-[#cfc2ad] hover:bg-white hover:text-neutral-950 active:scale-95"
        >
          <ArrowRight className="size-[18px]" strokeWidth={1.7} />
        </button>
      </div>

      <p className="mt-4 text-center text-[11px] tracking-wide text-neutral-400">
        swipe, drag, or use ← →
      </p>
    </section>
  )
}
