# Direct Wikidata graph evidence (pilot, disabled without operator configuration)

The exact public graph endpoint `POST /api/search/graph` and native MCP tool
`search_public_graph` accept an explicit list of up to five Wikidata QIDs or
up to five exact article titles in a single Wikipedia edition (not both), and
one to five explicit property PIDs. The response is structured source
evidence, not a synthesized or verified answer.

Example request for an already known public entity and property:

```json
{"qids":["Q5"],"properties":["P31","P279"],"publicQueryApproved":true}
```

A single bounded `wbgetentities` request resolves the batch; no arbitrary
SPARQL, keyword search, retries, redirect following or caller-provided
provider URL. The supplied property IDs are selected from returned claims
locally because the API does not filter claims by property. Results preserve
normal and preferred non-deprecated statements, their rank, time and quantity
metadata, qualifiers, references and explicit omissions. Unknown/no-value
snaks are not values. Conflicting normal/preferred statements remain separate.
Entity identity must match the exact requested QID or an exact canonical
same-edition title; redirects/ambiguous matches are not silently substituted.
References must be reviewed; their presence does not establish that a source
is primary, authoritative, current, or actually supports a statement.
Reference links are returned but never followed by this adapter. Bounded
claim/reference lists and output size are marked as truncated rather than
presented as complete.

The operator must deliberately configure `NETBY_WIKIDATA_USER_AGENT` to a
Wikimedia-policy-compliant **neutral, non-Netby** bot name/version and a public
organizational contact URL/email (consistent with the repository's
privacy-conscious client policy). No default, personal credentials or
caller-supplied UA. Review the value before configuring; a syntactically valid
value is not proof of ownership of a contact address. The native wrapper and
Site worker read this setting only; if missing/invalid, status is
`configured:false` and the endpoint makes zero provider calls. The Site
prototype remains gated; no live call or UA configuration was performed.
This adapter respects 429 Retry-After and API maxlag cooldown, with conservative
caps of six requests/minute, 24/hour, two concurrent, 5 seconds/request,
2 MiB upstream response and bounded returned evidence. No paid provider.
For scaled production, review shared quota with existing Wikimedia adapters,
provider usage limits, distributed enforcement, and operator policy.

Sources:
- [Wikidata data access](https://www.wikidata.org/wiki/Help:Data_access) (batch exact entities; restricted pilot scope).
- [Wikidata licensing](https://www.wikidata.org/wiki/Wikidata:Licensing) (structured data CC0; external reference content subject to its own terms).
- [Wikibase API](https://www.mediawiki.org/wiki/Wikibase/API) (exact `wbgetentities`).
- [Wikimedia API usage guidelines](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_API_Usage_Guidelines/en) and [User-Agent policy](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_User-Agent_Policy).

Mocks cover exact identity, mixed ranks, multiple values, qualifiers and date
provenance, invalid identifiers, private credentials, source failures, rate
limit cooldown, truncation, quotas, unconfigured/no-call behavior, native
gateway and MCP, Site gateway and MCP and mirrored source byte equality.
Live provider behavior, coverage and speed are **not measured** while disabled.
