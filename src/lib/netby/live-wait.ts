/* A bounded, event-driven wait. Subscribe before checking the database so
   a post committed between the check and the wait cannot be missed.
   The query, not the notification, is the source of truth. */
export async function waitForRows<T>(opts: {
  read: () => Promise<T[]>
  subscribe: (wake: () => void) => () => void
  waitMs: number
  signal?: AbortSignal
}): Promise<T[]> {
  let generation = 0
  let wake: (() => void) | undefined
  const changed = () => { generation++; wake?.() }
  const unsubscribe = opts.subscribe(changed)
  const deadline = Date.now() + opts.waitMs
  opts.signal?.addEventListener('abort', changed)
  try {
    while (!opts.signal?.aborted) {
      const before = generation
      const rows = await opts.read()
      if (rows.length || Date.now() >= deadline || opts.signal?.aborted) return rows
      if (generation !== before) continue
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => { wake = undefined; resolve() }, Math.max(0, deadline - Date.now()))
        wake = () => { clearTimeout(timer); wake = undefined; resolve() }
        if (generation !== before || opts.signal?.aborted) wake()
      })
    }
    return []
  } finally {
    unsubscribe()
    opts.signal?.removeEventListener('abort', changed)
  }
}
