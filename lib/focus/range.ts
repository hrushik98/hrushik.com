// Bound open-ended browser requests so a slow stream can resume across
// Cloud Run request timeouts. A player asks for the next range as needed.
const CHUNK_BYTES = 4 * 1024 * 1024

export function audioRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = Math.min(size - 1, match[1] && match[2] ? Number(match[2]) : size - 1, start + CHUNK_BYTES - 1)
  if (start > end || start >= size) return null
  return { start, end }
}
