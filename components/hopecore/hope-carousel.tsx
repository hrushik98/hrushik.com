/* eslint-disable @next/next/no-img-element */
"use client"

import { useCallback, useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react"
import useEmblaCarousel from "embla-carousel-react"
import type { EmblaCarouselType } from "embla-carousel"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { HOPECORE_IMAGES, type HopeCoreImage } from "@/lib/hopecore-images"
import { hopecoreImageUrl } from "@/lib/hopecore"

/*
 * A fanned "coverflow" deck. Embla owns the drag physics, looping and snapping;
 * on every scroll frame we read how far each card sits from the centre (in card
 * steps) and bend it into the fan: neighbours tuck behind the focused card,
 * lean outward, tilt away in 3D and fade into the page.
 *
 * Each slide is only STEP wide (narrower than the card), so cards physically
 * overlap and Embla's loop + in-view logic matches what you actually see.
 */
const STEP = 0.4 // distance between neighbouring cards, as a fraction of card width
const FAR_STEP = 0.17 // extra distance per card beyond the first neighbour
const MAX_VISIBLE = 3.4 // cards further than this from centre are hidden

const DECK_STYLE = {
  "--card": "min(76vw, 420px, 52svh)",
  "--step": `calc(var(--card) * ${STEP})`,
} as CSSProperties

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
      className="relative aspect-square w-full select-none overflow-hidden rounded-[28px] border border-white/50 bg-neutral-200 shadow-[0_24px_70px_-30px_rgba(72,53,24,0.55)]"
      style={{ backgroundColor: image.color }}
    >
      <img
        aria-hidden
        alt=""
        src={src}
        srcSet={srcSet}
        sizes="(max-width: 768px) 76vw, 420px"
        loading={index < 3 ? "eager" : "lazy"}
        decoding="async"
        draggable={false}
        className="absolute inset-0 size-full scale-110 object-cover opacity-70 blur-2xl saturate-125"
      />
      <div aria-hidden className="absolute inset-0 bg-black/10" />

      <img
        alt={`Hope-core card ${index + 1} of ${total}`}
        src={src}
        srcSet={srcSet}
        sizes="(max-width: 768px) 76vw, 420px"
        width={image.width}
        height={image.height}
        loading={index < 3 ? "eager" : "lazy"}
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

/** Signed distance of every slide from the centre, in card steps (0 = focused). */
function slideOffsets(api: EmblaCarouselType) {
  const engine = api.internalEngine()
  const progress = api.scrollProgress()
  const snaps = api.scrollSnapList()
  const offsets = new Array<number>(api.slideNodes().length).fill(Infinity)

  snaps.forEach((snap, snapIndex) => {
    engine.slideRegistry[snapIndex].forEach((slideIndex) => {
      let diff = snap - progress

      // A looped slide has been moved a full lap; measure it from where it is drawn.
      if (engine.options.loop) {
        engine.slideLooper.loopPoints.forEach((point) => {
          const target = point.target()
          if (point.index === slideIndex && target !== 0) {
            diff = Math.sign(target) === -1 ? snap - (1 + progress) : snap + (1 - progress)
          }
        })
      }

      offsets[slideIndex] = diff * snaps.length
    })
  })

  return offsets
}

export function HopeCarousel({ images = HOPECORE_IMAGES }: { images?: HopeCoreImage[] }) {
  const total = images.length
  const [emblaRef, emblaApi] = useEmblaCarousel({
    loop: true,
    align: "center",
    duration: 30,
    skipSnaps: true,
  })
  const [selected, setSelected] = useState(0)
  const cardRefs = useRef<(HTMLDivElement | null)[]>([])
  const veilRefs = useRef<(HTMLDivElement | null)[]>([])

  const tween = useCallback((api: EmblaCarouselType) => {
    const slides = api.slideNodes()

    slideOffsets(api).forEach((t, i) => {
      const slide = slides[i]
      const card = cardRefs.current[i]
      const veil = veilRefs.current[i]
      if (!slide || !card || !veil) return

      const distance = Math.abs(t)
      if (distance > MAX_VISIBLE) {
        slide.style.zIndex = "0"
        card.style.visibility = "hidden"
        card.style.willChange = "auto"
        return
      }

      const sign = Math.sign(t)
      const near = Math.min(distance, 1)
      const far = Math.max(distance - 1, 0)
      // Pull cards past the first neighbour closer together so the deck stays compact.
      const shift = -sign * far * (STEP - FAR_STEP) * 100
      const scale = 1 - near * 0.1 - far * 0.07
      const lean = t * 7 // degrees of fan
      const tilt = -sign * (near * 16 + far * 6) // degrees of 3D turn away from centre
      const drop = near * 2 + far * 3 // percent of card height

      slide.style.zIndex = String(1000 - Math.round(distance * 100))
      card.style.visibility = "visible"
      card.style.willChange = "transform"
      card.style.transform =
        `perspective(1100px) translate3d(${shift}%, ${drop}%, 0) ` +
        `rotateY(${tilt}deg) rotate(${lean}deg) scale(${scale})`
      card.style.opacity = String(Math.max(0, Math.min(1, MAX_VISIBLE - distance)))
      veil.style.opacity = String(Math.min(0.55, near * 0.32 + far * 0.12))
    })
  }, [])

  useEffect(() => {
    if (!emblaApi) return

    const onSelect = () => setSelected(emblaApi.selectedScrollSnap())

    tween(emblaApi)
    // Cards are laid out flat until the first tween; reveal the deck only once it is fanned.
    emblaApi.rootNode().dataset.ready = "true"
    emblaApi.on("select", onSelect).on("reInit", onSelect)
    emblaApi.on("scroll", tween).on("reInit", tween).on("slideFocus", tween)

    return () => {
      emblaApi.off("select", onSelect).off("reInit", onSelect)
      emblaApi.off("scroll", tween).off("reInit", tween).off("slideFocus", tween)
    }
  }, [emblaApi, tween])

  const scrollPrev = useCallback(() => emblaApi?.scrollPrev(), [emblaApi])
  const scrollNext = useCallback(() => emblaApi?.scrollNext(), [emblaApi])

  const onCardClick = (index: number) => {
    // Embla v8 already swallows the click that ends a drag, so this only fires on taps.
    if (!emblaApi || index === emblaApi.selectedScrollSnap()) return
    emblaApi.scrollTo(index)
  }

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
      className="relative left-1/2 mt-7 w-screen max-w-[1100px] -translate-x-1/2 sm:mt-9"
      style={DECK_STYLE}
    >
      <div
        ref={emblaRef}
        tabIndex={0}
        onKeyDown={onKeyDown}
        className="cursor-grab overflow-hidden pt-10 pb-24 opacity-0 transition-opacity duration-500 outline-none data-[ready=true]:opacity-100 select-none focus-visible:[&_[aria-current=true]_figure]:outline-2 focus-visible:[&_[aria-current=true]_figure]:outline-offset-4 focus-visible:[&_[aria-current=true]_figure]:outline-neutral-500/50 active:cursor-grabbing sm:[mask-image:linear-gradient(to_right,transparent,black_14%,black_86%,transparent)]"
      >
        <div className="flex touch-pan-y [backface-visibility:hidden]">
          {images.map((image, index) => (
            <div
              key={image.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${index + 1} of ${total}`}
              aria-current={index === selected ? "true" : undefined}
              className="relative min-w-0 flex-[0_0_var(--step)]"
              onClick={() => onCardClick(index)}
            >
              <div
                ref={(node) => {
                  cardRefs.current[index] = node
                }}
                className="invisible relative ml-[calc((var(--step)-var(--card))/2)] w-[var(--card)] origin-[50%_85%]"
              >
                <HopeCard image={image} index={index} total={total} />
                <div
                  ref={(node) => {
                    veilRefs.current[index] = node
                  }}
                  aria-hidden
                  className="pointer-events-none absolute inset-0 z-40 rounded-[28px] bg-[#f5f0e6] opacity-0"
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="relative z-[2000] mx-auto -mt-12 flex w-full max-w-[min(var(--card),420px)] items-center justify-between gap-5 px-1">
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
        flick through, tap a card, or use ← →
      </p>
    </section>
  )
}
