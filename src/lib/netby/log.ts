/* What an error may put in the log. Nothing a member wrote or sent may
   reach the log (docs/netby.md, «What is kept»), and errors can carry it:
   drizzle's "Failed query" message ends with every parameter of the query,
   a message's text among them, and Postgres quotes the value it refused
   ('invalid input syntax for type uuid: "…"'). So the log gets the
   message without parameters, with anything in quotes taken out, cut short. */
export function safeError(e: unknown): string {
  const parts: Array<string> = []
  let cur: unknown = e
  for (let depth = 0; cur && depth < 3; depth++) {
    const err = cur as { message?: unknown; code?: unknown; cause?: unknown }
    const raw = typeof err.message === 'string' ? err.message : typeof cur === 'string' ? cur : ''
    const message = raw
      .split(/\nparams:/)[0]!
      .replace(/^Failed query: [\s\S]*$/, 'Failed query')
      .replace(/"[^"]*"|'[^']*'|«[^»]*»/g, '…')
      .slice(0, 200)
    parts.push([typeof err.code === 'string' ? err.code : null, message].filter(Boolean).join(' '))
    cur = err.cause
  }
  return parts.filter(Boolean).join(' / ') || 'unknown error'
}
