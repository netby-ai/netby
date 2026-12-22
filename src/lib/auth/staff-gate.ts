import { createServerFn } from '@tanstack/react-start'
import { requireStaff } from './staff'

/* The check /admin's loader runs before drawing anything. */
export const staffGate = createServerFn().handler(async () => {
  await requireStaff()
  return null
})
