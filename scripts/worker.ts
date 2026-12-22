/* The retry loop on its own, outside the web process. Production does not
   need it: the web process runs the loop (ensureDeliveryLoop,
   src/lib/netby/delivery.ts). It is here for scripts/check-netby.ts, which
   sends a real process SIGTERM mid-send, and for running a separate
   worker if the web process ever should not send.

   npm run worker, or node --import tsx scripts/worker.ts (so the signal
   reaches this process rather than npm) */
import { config } from 'dotenv'
import { runDeliveries } from '../src/lib/netby/delivery'

config({ path: ['.env.local', '.env'], quiet: true })

let stopping = false
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) process.exit(1)
    stopping = true
    console.log(`[worker] ${signal}: stopping after the send in flight`)
  })
}

await runDeliveries({ stop: () => stopping })
process.exit(0)
