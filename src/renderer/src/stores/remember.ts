// What oneroof last saw, kept while the app is open: switching projects or
// reopening Settings shows it at once, then quietly checks again.
const store = new Map<string, unknown>()

export function recall<T>(key: string): T | undefined {
  return store.get(key) as T | undefined
}

export function remember<T>(key: string, value: T): T {
  store.set(key, value)
  return value
}
