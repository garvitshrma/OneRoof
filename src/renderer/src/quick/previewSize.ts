// The preview panel's size. Desktop: a little wider than the quick tab, with a
// laptop-shaped (16:10) area, so a site looks like it does on a computer.
// Phone: the quick tab's own width, taller, so the page fills it like a phone.
const BAR = 30 // the preview's own bar
const CHROME = 10 + 12 + 10 + 2 // gap under the bar, padding top and bottom, border
export const LIST_WIDTH = 400 // the quick tab's usual width

export function previewSize(desktop: boolean): { width: number; height: number } {
  const maxH = window.screen.availHeight - 120
  if (!desktop) return { width: LIST_WIDTH, height: Math.min(720, maxH) }
  const width = Math.min(820, window.screen.availWidth - 80)
  const pageWidth = width - 24 - 2 // side padding and border
  return { width, height: Math.min(Math.round((pageWidth * 10) / 16) + BAR + CHROME, maxH) }
}
