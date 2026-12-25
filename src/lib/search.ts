/* The address's query is kept exactly as it came. Netby's authorization
   server signs the query it sends to /sign-in and /oauth/consent, and it
   repeats one name (ba_param) once per signed parameter. The router's
   default reads values as JSON and writes a repeated name back as one
   JSON array, which rewrote that address on load: the signature no longer
   matched, so signing in forgot the agent and went to the groups page.
   No page here reads typed values from the query, so plain strings do. */
type Search = Record<string, string | string[]>

export function parseSearch(searchStr: string): Search {
  const out: Search = {}
  for (const [key, value] of new URLSearchParams(searchStr)) {
    const had = out[key]
    out[key] = had === undefined ? value : Array.isArray(had) ? [...had, value] : [had, value]
  }
  return out
}

export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined || value === null) continue
    for (const one of Array.isArray(value) ? value : [value]) {
      params.append(key, typeof one === 'string' ? one : JSON.stringify(one))
    }
  }
  const text = params.toString()
  return text ? `?${text}` : ''
}
