/**
 * Public URLs for the hopecore worker (R2 + presence).
 * To use a custom domain later, change HOPECORE_ORIGIN in one place.
 */
export const HOPECORE_ORIGIN = "https://hopecore.phanihrushik-10.workers.dev"

export const HOPECORE_PRESENCE_URL = `${HOPECORE_ORIGIN.replace(/^http/, "ws")}/presence`

export function hopecoreImageUrl(
  id: string,
  size: "full" | "small" = "full",
  version?: string,
) {
  const suffix = version ? `?v=${version}` : ""
  return `${HOPECORE_ORIGIN}/img/${id}${size === "small" ? "-640" : ""}.webp${suffix}`
}
