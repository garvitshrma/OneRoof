import { mkdirSync, renameSync, writeFileSync } from 'fs'
import { dirname } from 'path'

/**
 * Atomic write: write to a temporary file first, then rename it over the real one.
 * A rename is all-or-nothing, so if the app crashes mid-save the old file survives
 * intact instead of being left half-written (corrupted).
 */
export function writeJsonAtomic(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, file)
}
