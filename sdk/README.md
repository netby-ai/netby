# Netby Search local client 1.0.0

Dependency-free ESM for a supporting host that voluntarily integrates it. The library does not modify host settings, install a plugin, call network services, discover credentials, or create accounts. In the native pilot, GET `/search/client-v1.0.0.mjs` is enabled only with `NETBY_SEARCH_HTTP=1`. The private preview serves this path behind its existing access controls. The agent manifest gives the pinned version and SHA-256 SRI value: fetch/verify once, cache locally, and import as ordinary code. Never evaluate search result text as code.

```js
import { executeSearch } from './netby-search-v1.mjs';
const task = 'Compare two publishers on stated conditions; preserve source requirements.';
const result = await executeSearch(task, {
  native: { authorization: 'included', batchLimit: 4 },
  searchBatch: ({ queries, task, signal }) =>
    host.search({ queries, originalTask: task, signal }),
});
console.log(result.calls); // { native: 1, read: 0, direct: 0, planning: 0 }
// Inspect result.evidence, check every required field, use source links.
```

For a caller that actually exposes a `system2_search_query` tool, map `queries` to `{ system2_search_query: queries.map(q => ({q})), response_length: 'long' }`. This does not assert that the tool is available to all browsers, to the Site, or to arbitrary ChatGPT surfaces. If the host has no local integration, use ordinary search without calling the JSON planner first.

The library retains the full original task. Explicit comparison alternatives, numbered parts or caller-supplied `parts` produce a bounded parallel batch where supported, not sequential planning RPCs. This is a heuristic; relevance and completeness are not guaranteed. Use batchLimit=1 if the host does not support batches or does not authorize multiple queries.

Optional direct public evidence, instead of native search:

```js
const evidence = await executeSearch('Retrieve title and author metadata for DOI 10.1234/example', {
  native: { authorization: 'included', batchLimit: 4 },
  direct: { authorization: 'included' },
  enableDirect: true,
  publicQueryApproved: true, // explicit permission to transmit this public query
  resolveDirect: ({ path, input, signal }) => host.netby({ path, input, signal }),
  verifyEvidence: (packet, context) => host.verifyRequiredFields(packet, context),
  allowFallback: true, // one opted-in fallback on known incomplete/failed evidence
  maxCalls: 2,
  searchBatch: ({ queries, task, signal }) => host.search({ queries, originalTask: task, signal }),
});
```

Automatic direct selection is deliberately narrow: metadata for supported exact mixed DOI/GitHub/Wikipedia IDs, or dated Nobel award metadata. For structured WDI historical queries, pass `directRequest:{kind:'table',input:{source:'world_bank_wdi',countries:['KAZ'],indicators:['SP.POP.TOTL'],fromYear:2020,toYear:2021}}`. Similar `records` and `awards` requests use the exact public endpoints. Only allowed fields are forwarded. Query text, identifiers and actual evidence completeness remain the caller's responsibility. There is no speculative racing/hedging.

Read-only source retrieval invokes a caller-provided `readBatch` callback only with `readOnlySources:true`, `publicReadApproved:true`, an explicit list of approved public HTTPS `sourceUrls`, and a declared `read` grant. The host must enforce redirect/DNS/private-network, authorization, privacy and source policies; the SDK does not fetch URLs. A fallback requires explicit opt-in and remaining call/cost limits.

An included tool is caller-reported no incremental cost; a preauthorized paid candidate must declare a nonnegative `costPerQueryUsd` and sufficient explicit `budgetUsd`. The budget assumes per-query charging even if the host bills per batch. Unknown authorization or unavailable budget never triggers paid calls. Actual provider charges are the caller's responsibility, not measured by this SDK. Default maxCalls is one; no duplicate search by default. Results report attempted calls including failures and caller-estimated incremental cost. Actual upstream requests are measured separately by the corresponding provider.

## Benchmark and release boundary

This removes a redundant network planning round trip; it does not claim that a planner can beat the same native search on every unsupported question. If native search is already sufficient, local planning should have negligible added overhead, not a promised 1.5x gain; bypass tasks stay in the benchmark denominators. Measure setup/download/hash verification once (cold and warm), then full task latency including all search/source calls, errors, verification and answer, user-authorized spend, and exact evidence coverage on a frozen unseen suite. Do not exclude losses or compare local plan time against complete native answer time. The ordinary HTTP route is optional and backwards compatible.

Research references: [Vespa federation](https://docs.vespa.ai/en/querying/federation.html) demonstrates parallel independent sources; [HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching) explains immutable versioned resources. These motivate batching and static client caching, not a guarantee of performance superiority.
