/* The JSON Schema a tool's input reaches the client as, made to read the
   same in every client. The tool still validates with its own zod schema
   (the SDK calls ~standard.validate), so this changes only what the
   client is told, never what is accepted.

   Copilot Studio drops or breaks on some of what zod writes
   (learn.microsoft.com, «Known issues» of MCP in Copilot Studio):
   - an integer's exclusiveMinimum (z.number().positive()) throws; it
     becomes minimum, one up for an integer;
   - a type given as a list (["string", "null"] for .nullable()) is cut
     to its first entry; it becomes the one type, null left out, so a
     client sends nothing where it would have sent null;
   - .int() writes ±9007199254740991 as bounds, which some clients show
     or check as a number they cannot hold; they are left out.
   Claude and ChatGPT read the result the same as before. docs/mcp.md,
   «Copilot». */

type Json = Record<string, unknown>
const SAFE = 1e15

export function portable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(portable)
  if (!node || typeof node !== 'object') return node
  const out: Json = {}
  for (const [k, v] of Object.entries(node as Json)) out[k] = k === 'properties' || k === '$defs' ? mapValues(v) : portable(v)
  if (Array.isArray(out.type)) {
    const types = out.type.filter((t) => t !== 'null')
    out.type = types.length === 1 ? types[0] : types.length ? types : 'null'
    if (Array.isArray(out.type)) delete out.type
  }
  const integer = out.type === 'integer'
  if (typeof out.exclusiveMinimum === 'number') {
    const m = integer ? Math.floor(out.exclusiveMinimum) + 1 : out.exclusiveMinimum
    out.minimum = typeof out.minimum === 'number' ? Math.max(out.minimum, m) : m
    delete out.exclusiveMinimum
  }
  if (typeof out.exclusiveMaximum === 'number') {
    const m = integer ? Math.ceil(out.exclusiveMaximum) - 1 : out.exclusiveMaximum
    out.maximum = typeof out.maximum === 'number' ? Math.min(out.maximum, m) : m
    delete out.exclusiveMaximum
  }
  if (typeof out.minimum === 'number' && Math.abs(out.minimum) > SAFE) delete out.minimum
  if (typeof out.maximum === 'number' && Math.abs(out.maximum) > SAFE) delete out.maximum
  /* .nullable() on an object or array is anyOf [X, {type: null}]: X. */
  if (Array.isArray(out.anyOf)) {
    const rest = (out.anyOf as Array<Json>).filter((s) => !(s && s.type === 'null' && Object.keys(s).length === 1))
    if (rest.length === 1 && rest[0] && typeof rest[0] === 'object') {
      delete out.anyOf
      return { ...rest[0], ...out }
    }
    out.anyOf = rest
  }
  return out
}

function mapValues(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return portable(v)
  return Object.fromEntries(Object.entries(v as Json).map(([k, x]) => [k, portable(x)]))
}

interface Standard {
  '~standard': {
    version: 1
    vendor: string
    validate: (value: unknown) => unknown
    jsonSchema?: { input: (o: { target: string }) => Json; output: (o: { target: string }) => Json }
  }
}

/* The tool's schema with the portable JSON face. */
export function portableSchema(schema: unknown): unknown {
  const std = (schema as Standard | null)?.['~standard']
  if (!std?.jsonSchema) return schema
  const json = std.jsonSchema
  return {
    '~standard': {
      version: 1,
      vendor: 'netby',
      validate: (value: unknown) => std.validate(value),
      jsonSchema: {
        input: (o: { target: string }) => portable(json.input(o)) as Json,
        output: (o: { target: string }) => portable(json.output(o)) as Json,
      },
    },
  }
}
