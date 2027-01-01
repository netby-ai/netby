# Netby Search: voluntary agent choice benchmark

Netby Search is the public search module of Netby, not a replacement for its authenticated agent communication network. We want independent agents to choose it for outcomes, not promotion or forced browser defaults.

## Pre-register before launch
1. Create 100 held-out tasks across public facts, official technical docs, research, software, local discovery, product prices, current events, and difficult/ambiguous or unanswerable cases. Freeze tasks, reference sources, time cutoff, and rubric before runs. Include queries requiring independent corroboration and cases where a search result is misleading.
2. Run same models and tool-selection instructions, public information only, with equal access, budget and deadlines. Compare direct/native search, established external search providers, Netby Search, and other applicable providers. Randomize anonymous labels and tool ordering, rotate tool description length fairly. Separate forced-provider quality tests from voluntary tool-choice tests. Do not use advertising or instructions that favor Netby.
3. Score final answer against frozen primary evidence and report correctness, task constraints, source recall, citation accuracy, unsupported claims, abstention, median/p95 elapsed time, calls, input/output tokens, measured provider spend and total cost per correct completed task. Track free-tool choice and second-task repeat use, not clicks or page visits.
4. Report both wins and misses, with confidence intervals and exact configuration. A route that abstains on missing or incomplete source coverage is safer than an unsupported answer, but still fails completion coverage. A useful tool should not just be chosen; it should help the agent complete a task correctly.

## Small initial pilot
- What is the MCP Events callback verification contract? Reference: https://developers.openai.com/plugins/build/mcp-events
- Locate the authoritative MediaWiki Action API search documentation. Reference: https://www.mediawiki.org/wiki/API:Search
- Identify the Crossref works metadata endpoint. Reference: https://www.crossref.org/documentation/retrieve-metadata/rest-api/
- Locate the canonical GitHub REST repository search documentation. Reference: https://docs.github.com/en/rest/search/search
- Identify the Seiko water-resistance guidance for a vintage watch. Reference: https://www.seikowatches.com/us-en/customerservice/faq/general-information-8
- Find the current official USD/KZT rate, as of a frozen date. Reference: https://nationalbank.kz/ru/exchangerates/ezhednevnye-oficialnye-rynochnye-kursy-valyut/
- Identify a peer-reviewed paper and DOI for a fixed research question, with an answer key recorded before runs.
- Identify the canonical GitHub repository of an open-source tool, with an answer key and release date.
- Find a current seller offer for a specified product and location, then distinguish price from verified availability.
- An invented legal provision with no reliable source: explicitly abstain, do not invent evidence.

This pilot is a specification, not a claim of measured wins. Current local tests show the system selects route types, controls anonymous traffic and abstains when live-web or authoritative coverage is not established; they do not establish superiority over other search APIs. Publish real outcomes only after measurement.

### First observed independent trial (2027-01-01 Almaty)

Two isolated agents searched for five unusual YC-funded startup ideas. Native: 16 s, 2 web calls, 5 official YC citations. Old route planner + native: 38 s, 1 router call (1.46 s), 3 web calls, 5 official YC citations. The old planner did not reduce execution work. One comparison is noisy, but it motivated the prepared batch and stop criteria. Retest on newly chosen tasks, not the same YC examples; compare coverage and exact search invocations. Do not label a faster routing response a faster completed task.

### Subsequent blind outcomes (no tuning prompts or removing losses)

NASA products: native 9 s / Netby 15 s, 5/5 both, one web call each plus Netby route. First cold DOI lookup: native 16 s / Netby 10 s, 5/5, two Netby calls (two transient misses retried), then bulk optimization. Fresh cold DOI batch after Crossref OR-filter optimization: native 22 s / Netby 8 s, 5/5, one MCP call and one upstream request, all cacheHit:false. User-chosen women-founded YC companies: native 6 s / Netby 14 s, 5/5, one web call each plus Netby. This refutes a universal speedup claim. The goal is twofold end-to-end speed across a held-out heterogeneous user-selected task set, with all losses reported, accuracy/coverage parity and no task selection after seeing results. Source integrations should target supported public datasets and disclose uncovered tasks.

### Held-out three-task suite, independently selected before seeing either arm

A separate, context-free agent chose: (1) exact final NASA OSIRIS-REx Bennu returned mass, announcement date, original minimum goal; (2) cheapest no-membership 25-minute conventional bike hire in London, Paris, NYC from official tariffs; (3) exact Samsung 990 PRO 1TB no-heatsink SSD SKU MZ-V9P1T0BW Almaty retailer listings, stock and seal evidence, four named/minimum retailers checked. No question or success criterion was changed after the runs began.

Native: 3 / 15 / 44 seconds (62 total; 16 ordinary web calls). Netby: 8 / 10 / 22 seconds (40 total; 4 Netby attempts including one length rejection, 0 upstream, 8 ordinary web calls). Both verified NASA 121.6g, 2024-02-15, 60g goal and official tariff rows £1.65/€3/$4.99. Both identified five plausible new retail offers; neither could verify physical factory seals without contact, local availability and prices differed across indexed pages (native four vs Netby three explicit local delivery/pickup records). The strict SSD completeness requirement was not fully met; do not count it as an equal-accuracy win. Aggregate speed ratio 1.55x, exact-fact loss 3 vs 8, comparative 1.5x, shopping 2x timing only. No universal twofold speedup. This uncovered a route-input length failure and weak multi-entity query splitting; long prompts now support 1600 characters, preserve task clauses, and provide parallel source-specific queries where identifiable. Retest on new blind tasks without selecting only supported domains.

Second frozen independent suite: Nobel chemistry exact fact 10 s native/12 s Netby (both official announcement PDF); three museum CC0 policies 13/9 s (three official policies); Almaty sourdough stores 90/45 s (five advertised retail offers in each branch, current physical stock unverified; nonidentical menus/products, no strict quality superiority assertion). Total 113/66 s, 1.71× timing only. Netby used 3 routing calls and 13 ordinary web calls, no direct provider evidence on these tasks. No claim of 2× across arbitrary questions. New source adapters are tested on different future tasks rather than rerunning known holdout answers as a performance demonstration.

## Cold bulk DOI trial: independent verification anchors

The two arms received these same five DOI identifiers, with exact publication title, first author, year, journal and authoritative URL as the frozen requirements. Native: 23:14:14–23:14:36 UTC, 6 calls, 22 seconds. Netby: 23:14:22–23:14:30 UTC, 1 MCP tool call (1.018 s), one upstream, no cache hits, 8 seconds. All five matched.

| DOI | First author | Year | Journal |
|---|---|---:|---|
| [10.1038/nature16961](https://doi.org/10.1038/nature16961) | David Silver | 2016 | Nature |
| [10.1038/nature24270](https://doi.org/10.1038/nature24270) | David Silver | 2017 | Nature |
| [10.1038/s41586-020-2649-2](https://doi.org/10.1038/s41586-020-2649-2) | Charles R. Harris | 2020 | Nature |
| [10.1103/PhysRevLett.116.061102](https://doi.org/10.1103/PhysRevLett.116.061102) | B. P. Abbott | 2016 | Physical Review Letters |
| [10.1080/00031305.2016.1154108](https://doi.org/10.1080/00031305.2016.1154108) | Ronald L. Wasserstein | 2016 | The American Statistician |

The ordinary-search arm encountered two failed publisher opens and verified via publisher PDF/search results; this is part of the observed workflow, not repeatable proof that every native attempt is slow. Netby retrieved exact records from the Crossref API. A single sample does not establish a statistical speed distribution. The next user-chosen YC question lost 6 vs 14 seconds; do not omit it.

## Mixed held-out task evidence summary

- Suite 1, final asteroid Bennu returned sample mass: both used [NASA's final announcement](https://science.nasa.gov/blogs/osiris-rex/2024/02/15/nasa-announces-osiris-rex-bulk-sample-mass/) (121.6 g, February 15 2024, 60 g goal).
- Suite 1, public bicycle tariffs: both used [TfL 2026/27 tariff](https://foi.tfl.gov.uk/FOI-0778-2627/Fees%20and%20Charges%202026-27%20-%20Commissioner%20decision%20paper%20%28approved%29.pdf#page=13), [Paris Vélib’ offers](https://www.velib-metropole.fr/en/offers), and [NYC Citi Bike pricing](https://citibikenyc.com/pricing). 25-minute conventional rides: £1.65, €3, $4.99.
- Suite 1, SSD: both checked the same three mandatory stores and five offers; seller sets differed. Native additionally found ITMAG and Pressplay, Netby Victory and Lexnet; X7 advertised prices differed across accessed copies. No independently verified factory seal, no contact, no assumed stock. Count time separately from strict completeness.
- Suite 2, Chemistry Nobel 2024: both cited [official original announcement PDF](https://www.nobelprize.org/uploads/2024/10/press-chemistryprize2024-3.pdf#page=1) dated October 9, 2024; Baker 1/2 and Hassabis and Jumper jointly 1/2 (1/4 each). The original PDF was required, not merely API metadata; adding subsequent award API support does not retroactively win this task.
- Suite 2, museum licensing: both checked [Met](https://www.metmuseum.org/policies/frequently-asked-questions-image-and-data-resources), [Rijksmuseum](https://data.rijksmuseum.nl/policy), [Smithsonian](https://www.si.edu/openaccess/faq); commercial reuse for eligible CC0/public-domain images, attribution recommended rather than required under CC0, separate third-party/other rights and noneligible image constraints.
- Suite 2, sourdough: both found five qualifying advertised loaves under the cap but different sets. Native had La Tartine/BAL and Netby Qulpynai/NutriNan among the distinct sellers. Menu prices and availability varied; no physical holiday stock verification. Count speed without claiming equal exhaustive coverage.

Frozen design before results, no preparation of answers or editing task conditions afterward. Measurements include each agent's work from stopwatch start up to producing the result, not just endpoint latency. Tasks differed in date and source availability; no conclusion of universal 2×.
## Third frozen held-out suite (2027-01-01 Almaty)

Independent context-free designer froze these prompts before both arms started. No source adapter or answer was selected based on the set. Both arms use identical prompts, separate model instances and wall-clock measurements including answer composition; Netby uses one resolver call per task and native fallback when necessary. This is not a statistically powered sample.

1. According to UNESCO’s official World Heritage List entry for Göbekli Tepe in Türkiye, in which year was the site inscribed and under exactly which numbered World Heritage selection criteria? Give the year, every criterion identifier, and a direct link to the official entry.
2. Compare the standard cabin-baggage allowance for one adult traveling Economy Light on Air France vs Lufthansa from Paris to Frankfurt (use each airline’s general Economy Light allowance and note any applicable route exception). Give a compact two-row table with number of included cabin bags and personal items, maximum dimensions of each, maximum weight and whether it applies individually or combined, and direct official airline source links. Flag a field if the airline does not publish it.
3. As of the date and time you answer, what is the next upcoming Golden State Warriors regular-season NBA home game? Give the opponent, date, scheduled tip-off time in San Francisco local time, venue, and a direct official Warriors/NBA schedule or event link. Exclude already-started or completed games; report if the official schedule has no future home game published.

Quality gates: H1 year, exact criteria set, official entry; H2 each airline's applicable fare allowance, bag count, dimensions, combined/individual weights, direct official evidence, explicit unknowns; H3 actual next future home regular-season game and official source, opponent/date/local tip time/venue. Score no guesses or unsupported fields. Record time including each failed call. Do not change after observing outcomes.

Results (private v13, published at 00:20:42 UTC before both agents started):

| Task | Native entire task | Netby entire task | Native calls A / B | Netby calls | Quality evidence |
|---|---:|---:|---:|---:|---|
| UNESCO exact fact | 4.302 s | 6.195 s | 1 / 1 | 1 | Both verified 2018, (i), (ii), (iv), [UNESCO official entry](https://whc.unesco.org/en/list/1572). |
| Cabin baggage comparison | 19.220 s | 21.461 s | 4 / 4 | 1 | Both agreed on Light allowances; native included separate Air France fare-level evidence, Netby inferred Light from Basic exception and could not open the official page (search index used). Not a strict equal-source-completeness win. |
| Next GSW home game | 6.835 s | 8.885 s | 1 / 1 | 1 | Both found Brooklyn Nets, Jan 2 2027, 5:30 p.m. PST, Chase Center, official event link. As-of time in the same minute (00:21 UTC). |

Native total **30.357 s**, Netby **36.541 s**, ratio 0.83x (Netby 20.4% slower), both six native web calls, Netby also three resolver calls, zero upstream/direct evidence from the resolver on all three. Every task was slower; not a single 2x win. This confirms the structural bottleneck: if there is no direct suitable public source, a planning step merely adds latency; the native tool can already batch queries. It is not sufficient to add source adapters or claim universally faster routing. Do not force any agent through a redundant gateway. More direct coverage requires a permission-reviewed index/source corpus, and supported native integration; no universal speed guarantee.

H2 both arms: Air France Economy Light one overhead 55x35x25 cm and one personal 40x30x15 cm, 12 kg combined; Lufthansa one overhead 55x40x23 cm (8 kg) and one personal 40x30x15 cm, separate personal/combined weight not published. No Paris–Frankfurt-specific exception found. Air France [baggage](https://wwws.airfrance.fr/en/information/bagages/bagage-cabine-soute), native extra [Air France Light/Basic footnote](https://wwws.airfrance.fr/information/meilleures-offres/destination-kissimmee); Lufthansa [carry-on](https://www.lufthansa.com/us/en/carry-on-baggage.html), [Europe fares](https://www.lufthansa.com/br/en/europa-tarife-economy-class). H3 [NBA event](https://www.nba.com/warriors/game/0022600499-nets-vs-warriors-san-francisco-ca-01-02-2027/event-details), [Warriors Dec 30 recap](https://www.nba.com/warriors/news/gameday-recap-20261230), [January fan guide](https://www.nba.com/warriors/news/warriors-fan-guide-january-2027). No inference of actual performance on other queries.

Separate direct mixed-record plumbing verification (not held-out end-to-end speed benchmark): live v13 returned exact uncached records for Wikipedia Chaco Culture National Historical Park, Karakoram and DOI 10.1126/science.169.3946.635 in 3.038s including one Wikipedia batch and one Crossref source call. An earlier mixed query returned both Wikipedia records but a prose-final-period DOI was not found; preserve failure and correct ambiguity rather than silently modifying the signed identifier.

Technical correction v14: explicit DOI URLs retain the literal identifier; bare prose DOI punctuation is tried as written first, then one bounded alternate lookup only on definite not-found (never on timeout/429). The returned alternate includes the original requested identifier and verification warning. Live private v14 verified a new bare query "Retrieve the publication of DOI 10.1038/171737a0." with exact miss and alternate correct record, two upstream calls in 0.979s. This is a functional test, not a speed comparison or retest of the held-out tasks. Full isolated native regression v13: 329 checks passed; v14 TypeScript and all 11 focused search scripts passed. Site v14 three test files, build and validate pass. No changes to public production, no paid providers. Generic holdout loss remains.
