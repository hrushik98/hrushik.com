// Images are accepted by their bytes, not by the name or type the browser
// sends, so nothing but real raster images (never SVG or HTML) gets served.

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024
export const IMAGE_NAME_RE = /^[a-f0-9]{32}\.(png|jpg|gif|webp|avif)$/

type Kind = { ext: string; type: string }

export function sniffImage(b: Uint8Array): Kind | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...b.subarray(start, end))
  if (b.length < 12) return null
  if (b[0] === 0x89 && ascii(1, 4) === "PNG") return { ext: "png", type: "image/png" }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" }
  if (ascii(0, 4) === "GIF8") return { ext: "gif", type: "image/gif" }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return { ext: "webp", type: "image/webp" }
  if (ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))) return { ext: "avif", type: "image/avif" }
  return null
}
