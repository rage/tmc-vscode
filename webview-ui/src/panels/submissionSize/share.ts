/** `bytes` as a share of `totalBytes`, e.g. "96%", or "under 1%" for a sliver. */
export function shareText(bytes: number, totalBytes: number): string {
  if (totalBytes <= 0) {
    return "0%"
  }
  const percent = Math.round((bytes / totalBytes) * 100)
  return percent === 0 && bytes > 0 ? "under 1%" : `${percent}%`
}
