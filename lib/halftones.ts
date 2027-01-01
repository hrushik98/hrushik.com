import entries from "./halftones.json"
import { HOPECORE_ORIGIN } from "./hopecore"

/**
 * Gallery entries, newest batch last. lib/halftones.json is written by the
 * create-custom-halftone-images skill (publish_site.py), which also uploads
 * both sizes of each image to the R2 bucket behind HOPECORE_ORIGIN.
 */
export type Halftone = {
  id: string
  key: string
  title: string
  artist: string
  date: string
  source: string
  page: string
  ink: string
  color: string
}

export const HALFTONES: Halftone[] = entries

export function halftoneUrl(key: string, width: 1024 | 2048) {
  return `${HOPECORE_ORIGIN}/img/${key}-${width}.webp`
}
