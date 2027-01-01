/* Anonymous, opt-in public search surface. Exact routes only; does not access
   group data or authorize callers against the Netby communication network. */
import { z } from 'zod'
import { evidencePublic, publicEvidenceInput, publicSearchSources } from './public-search'
import { NetbyError } from './store'
import { ownIndexSearch, ownIndexStatus } from './search-index'
import { buildSearchBundle } from './search-plan'
import { extractPublicRecordIds, lookupExtractedRecords, lookupPublicRecords, publicRecordsInput } from './search-records'
import { publicTable, publicTableInput } from './search-tables'
import { getAwards, awardInput } from './search-awards'
import { publicGraph, publicGraphInput, publicGraphStatus } from './search-graph-native'
import { SEARCH_SDK_SOURCE, SEARCH_SDK_INTEGRITY } from './search-sdk-source'
import { SEARCH_SDK_V11_SOURCE, SEARCH_SDK_V11_INTEGRITY } from './search-sdk-v11-source'
import { SEARCH_SDK_V111_SOURCE, SEARCH_SDK_V111_INTEGRITY } from './search-sdk-v111-source'

const paths=new Set(['/search','/api/search','/api/search/route','/api/search/resolve','/api/search/records','/api/search/table','/api/search/awards','/api/search/graph','/search/client-v1.0.0.mjs','/search/client-v1.1.0.mjs','/search/client-v1.1.1.mjs','/search/openapi.json','/search/llms.txt','/search/capabilities.json','/search/agent.json','/.well-known/netby-search.json'])
const intents=['auto','reference','research','software','official_docs','current','commerce','local','regulated'] as const
const input=z.object({
 query:z.string().trim().min(1).max(300),intent:z.enum(intents).default('auto'),
 language:z.enum(['en','ru','kk','de','fr','es','tr','ja','zh']).default('en'),
 maxEvidence:z.number().int().min(1).max(12).default(6),
 contextCharacters:z.number().int().min(1000).max(12000).default(4000),
 publicQueryApproved:z.literal(true),
}).strict()
type GatewayInput=z.infer<typeof input>
const toolKinds=['native_web_search','browser','authorized_search_api','source_reader'] as const
export const routeInput=input.extend({
 query:z.string().trim().min(1).max(1600),
 availableTools:z.array(z.object({kind:z.enum(toolKinds),available:z.boolean(),authorization:z.enum(['included','preauthorized','unknown']),costPerCallUsd:z.number().min(0).max(100).optional(),estimatedLatencyMs:z.number().int().min(1).max(120000).optional(),batchLimit:z.number().int().min(1).max(4).optional()}).strict()).max(8).default([]),
 maxCalls:z.number().int().min(1).max(10).default(3),
 budgetUsd:z.number().min(0).max(100).optional(),
 optimization:z.enum(['balanced','cost','speed']).default('balanced'),
 format:z.enum(['compact','detailed']).default('compact'),
 targetCount:z.number().int().min(1).max(50).optional()
}).strict()
type RouteInput=z.infer<typeof routeInput>
export function agentRoute(raw:RouteInput){
 const x=routeInput.parse(raw)
 if(/^(bearer\s|whsec_|sk-)/i.test(x.query))throw new NetbyError('Do not search for credentials.')
 const route=plan(x)
 const tools=x.availableTools.filter(t=>t.available&&t.authorization!=='unknown'&&(t.kind!=='authorized_search_api'||t.authorization==='preauthorized')&&(x.budgetUsd===undefined||t.costPerCallUsd!==undefined&&t.costPerCallUsd<=x.budgetUsd))
 const lookup=ownIndexSearch(x.query,3)
 const needsLive=['current','commerce','local','regulated'].includes(route.intent)
 const hints=route.intent==='official_docs'?['publisher documentation','version/date']:route.intent==='commerce'||route.intent==='local'?['seller or provider page','current availability/price']:route.intent==='regulated'?['government/regulator primary source','jurisdiction/effective date']:route.intent==='research'?['original paper/DOI','publication metadata']:['primary source','independent corroboration']
 const q=x.query.toLowerCase()
 // Hints are known source domains, not claimed evidence or invented search results.
 const domains=route.intent==='official_docs'?(q.includes('openai')?['developers.openai.com','platform.openai.com']:q.includes('mcp')?['modelcontextprotocol.io','github.com']:q.includes('github')?['docs.github.com']:[]):route.intent==='research'?['doi.org','crossref.org']:route.intent==='software'?['github.com']:route.intent==='regulated'&&/kazakhstan|казахстан/i.test(q)?['adilet.zan.kz','gov.kz']:[]
 const searchTools=tools.filter(t=>t.kind==='native_web_search'||t.kind==='authorized_search_api'||t.kind==='browser')
 const quality=(t:typeof tools[number])=>t.kind==='native_web_search'||t.kind==='authorized_search_api'?0:1
 const cost=(t:typeof tools[number])=>t.costPerCallUsd??Infinity
 const latency=(t:typeof tools[number])=>t.estimatedLatencyMs??Infinity
 const compare=(a:typeof tools[number],b:typeof tools[number])=>{
  const qa=quality(a)-quality(b)
  if(x.optimization==='cost')return (cost(a)-cost(b)||qa||latency(a)-latency(b)||0)
  if(x.optimization==='speed')return (latency(a)-latency(b)||qa||cost(a)-cost(b)||0)
  return qa||cost(a)-cost(b)||latency(a)-latency(b)||0
 }
 const sorted=[...searchTools].sort(compare)
 const best=sorted[0]
 const useIndex=lookup.length>0&&!needsLive&&route.intent!=='research'
 const first=useIndex?{kind:'netby_index',path:'/api/search',action:'Retrieve local evidence; verify coverage.'}:best?{kind:best.kind,query:x.query,action:'Search using your available tool.'}:{kind:'no_available_search_tool',action:'Use an authorized tool if available; otherwise ask the user.'}
 const steps:Array<Record<string,unknown>>=[first]
 // Fallback is conditional, and a whole planned sequence must fit the known
 // caller budget. Unknown cost is never treated as zero.
 const firstCost=useIndex?0:best?.costPerCallUsd
 const reserveRemaining=x.budgetUsd===undefined?undefined:firstCost===undefined?0:x.budgetUsd-firstCost
 const fallback=useIndex?best:sorted.find(t=>t.kind!==best?.kind)
 if(x.maxCalls>1&&fallback&&(reserveRemaining===undefined||fallback.costPerCallUsd!==undefined&&fallback.costPerCallUsd<=reserveRemaining)){
  steps.push({kind:fallback.kind,query:x.query,condition:'only_if_primary_evidence_incomplete_or_unavailable',action:'Search or corroborate using this available tool.'})
 }
 const bundle=buildSearchBundle(x.query,route.intent,x.budgetUsd===undefined?(best?.batchLimit??1):1,x.targetCount)
 if(best&&!useIndex)steps[0]={kind:best.kind,batchRef:'bundle.queryBatch'}
 const response={intent:route.intent,mode:'route_only',bundle,providerCallsMade:0,netbySearchProviderChargesUsd:0,localCandidates:lookup.map(x=>({title:x.title,url:x.url,source:'Netby public text index',retrievedAt:x.date,license:x.license})),steps,maxCalls:x.maxCalls,verification:hints,sourceHints:[...new Set([...domains,...bundle.sourceDomains])],coverage:useIndex?'limited_public_snapshot':best?'external_execution_required':'unavailable',optimization:x.optimization,callerControlsExecution:true,callerOwnsToolCharges:true,estimateSource:"caller_reported",selectedCallerCostPerCallUsd:useIndex?0:best?.costPerCallUsd??null,selectedCallerLatencyMs:useIndex?null:best?.estimatedLatencyMs??null}
 return x.format==='compact'?response:{...response,availableOptions:sorted.map(t=>({kind:t.kind,costPerCallUsd:t.costPerCallUsd??null,estimatedLatencyMs:t.estimatedLatencyMs??null})),note:'Advisory plan, not executed evidence. Caller controls permissions, billing, tool choice and verification. Cost/latency are caller-supplied, not measured or quoted by Netby.'}
}

export async function resolvePublic(raw:RouteInput,account:string){
 const x=routeInput.parse(raw),advisory=agentRoute(x),intent=advisory.intent
 // Exact identifiers transform a free-form task directly into source
 // records without a separate routing or search call.
 const {records,gaps:recordGaps,bareDoiAlternatives}=extractPublicRecordIds(x.query,x.language)
 if(records.length||recordGaps.length){
  if(!records.length)return {...advisory,mode:'resolve',status:'execute_bundle',records:[],gaps:recordGaps,reason:'No supported exact public identifier; use caller tools.'}
  if(records.length>5)return {...advisory,mode:'resolve',status:'execute_bundle',records:[],gaps:recordGaps,reason:'Exact record batch exceeds five; split the identifiers into ordered groups of up to five.',recordBatches:Array.from({length:Math.ceil(records.length/5)},(_,i)=>records.slice(i*5,i*5+5))}
  try{const p=await lookupExtractedRecords(records,x.language,bareDoiAlternatives)
   const complete=p.returned===p.requested&&!recordGaps.length
   return {...advisory,mode:'resolve',status:complete?'evidence_available_unverified':'execute_bundle',records:p.records,gaps:recordGaps,providerCallsMade:p.sourceCalls,netbySearchProviderChargesUsd:0,requested:p.requested,returned:p.returned,notice:p.notice,reason:complete?'Exact public source metadata returned; check missing fields and stop unless evidence is incomplete.':'Some exact records or links unavailable; use prepared bundle only for missing evidence.'}
  }catch{return {...advisory,mode:'resolve',status:'execute_bundle',records:[],gaps:recordGaps,reason:'Public record request unavailable; use authorized caller tools.'}}
 }
 const years=[...new Set(x.query.match(/\b(?:19\d{2}|20\d{2})\b/g)??[])].map(Number)
 if(/nobel|нобел/i.test(x.query)&&years.length===1&&/prize|laureate|winner|award|преми|лауреат|присуд|кто получил/i.test(x.query)){
  const category=(['chemistry','physics','medicine','literature','peace','economics'] as const).find(c=>x.query.toLowerCase().includes(c))
  const a=await getAwards(awardInput.parse({fromYear:years[0],toYear:years[0],category,publicQueryApproved:true}))
  const needsAnnouncement=/press release|announcement url|original announcement|пресс.релиз|ссылк.*объявлен/i.test(x.query)
  return {...advisory,mode:'resolve',status:a.returned&&!needsAnnouncement?'evidence_available_unverified':'execute_bundle',records:a.records,sourceUrl:a.sourceUrl,source:a.source,providerCallsMade:a.providerCalls,netbySearchProviderChargesUsd:0,notice:a.note,reason:needsAnnouncement?'Official open metadata returned; verify explicitly requested original announcement separately.':'Official award data or reported gap.'}
 }

 // Choose only known suitable source classes; general live web remains caller-owned.
 const local=ownIndexSearch(x.query,Math.min(12,x.maxEvidence))
 const directMode=local.length&&['official_docs','reference','software'].includes(intent)?'web':intent==='research'?'research':intent==='software'?'code':intent==='reference'&&/^(?:what is|who is|definition of|что такое|кто такой)\b/i.test(x.query)?'knowledge':null
 if(!directMode||x.query.length>300)return {...advisory,mode:'resolve',status:'execute_bundle',citations:[],reason:'No suitable direct evidence source; execute the prepared caller-owned batch.'}
 const packet=await evidencePublic(account,publicEvidenceInput.parse({question:x.query.slice(0,300),searches:[{query:(advisory.bundle.queryBatch[0]?.q??x.query).slice(0,300),mode:directMode}],language:x.language,maxEvidence:x.maxEvidence,contextCharacters:x.contextCharacters,publicQueryApproved:true}))
 const requested=advisory.bundle.targetCount??1
 const ignored=new Set('find list identify repository repositories github paper papers article articles what who is are for from the with in of on to and a an please research study studies show дай найди мне список статья статьи репозиторий гитхаб исследования'.split(' '))
 const terms=(v:string)=>v.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu)??[]
 const wanted=[...new Set(terms(x.query).filter(w=>!ignored.has(w)&&!/^\d+$/.test(w)))].slice(0,24)
 const citations=packet.citations.filter(c=>{const body=new Set(terms(c.title+' '+c.excerpt));return wanted.length===0||wanted.filter(w=>body.has(w)).length>=Math.min(2,Math.ceil(wanted.length*.4))})
 const good=citations.length>=requested
 return {...advisory,mode:'resolve',status:good?'evidence_available_unverified':'execute_bundle',citations,coverage:{...packet.coverage,selected:citations.length},gaps:[...packet.gaps,...(citations.length<packet.citations.length?['Low-overlap candidates excluded.']:[])],providerCallsMade:directMode==='web'?0:packet.providerChecks.length,reason:good?'Direct source returned the requested count; verify each citation against required fields, and use caller batch only if incomplete.':'Direct source coverage insufficient; use the prepared batch for missing evidence only.'}
}

const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Referrer-Policy':'no-referrer',...(status===429?{'Retry-After':'60'}:{})}})
function enabled(){return process.env.NETBY_SEARCH_HTTP==='1'}
function plan(x:GatewayInput){
 const q=x.query.toLowerCase();let intent=x.intent
 if(intent==='auto'){
  if(/law|legislation|tax code|medical|regulat|закон|налог|медицин/i.test(q))intent='regulated'
  else if(/official documentation|official docs|api docs|openai.*(mcp|api|webhook|oauth)|официальн.*документ|документац/i.test(q))intent='official_docs'
  else if(/where to buy|price|in stock|availability|shopping|купить|цен[ауы]|наличи/i.test(q))intent='commerce'
  else if(/near me|nearby|restaurant|almaty|алмат|рядом|ресторан/i.test(q))intent='local'
  else if(/latest|today|current|breaking|this week|сегодня|сейчас|последн/i.test(q))intent='current'
  else if(/paper|doi|study|systematic review|scientific|исследован|научн/i.test(q))intent='research'
  else if(/github|repository|code library|sdk|репозитор|библиотек/i.test(q))intent='software'
  else intent='reference'
 }
 const webRequired=['official_docs','current','commerce','local','regulated'].includes(intent)
 const localMatch=ownIndexStatus().configured&&ownIndexSearch(x.query,1).length>0
 const routes: Array<'web'|'knowledge'|'research'|'code'>=(!webRequired&&localMatch&&intent!=='research')?['web']:webRequired?['web']:intent==='research'?['research','knowledge']:intent==='software'?['code','knowledge']:['knowledge']
 return {intent,webRequired,routes,canExecute:!webRequired||(intent==='official_docs'&&ownIndexStatus().configured),maxProviderCalls:routes.filter(r=>r!=='web').length,metered:false,indexFirst:localMatch}
}
// Anonymous requests share one quota bucket deliberately: no IP address or
// account id is recorded. Only a single-instance pilot is supported.
let window=0,requests=0,active=0
function enter(){
 const now=Date.now();if(now-window>60000){window=now;requests=0}
 if(requests>=10||active>=2)return false
 requests++;active++;return true
}
async function body(req:Request){
 const reader=req.body?.getReader();if(!reader)throw Error('Missing request body')
 let n=0;const b:Uint8Array[]=[];try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>8192){await reader.cancel();throw Error('Request too large')}b.push(value)}}finally{reader.releaseLock()}
 return JSON.parse(Buffer.concat(b).toString('utf8'))
}
const schema={type:'object',properties:{query:{type:'string',minLength:1,maxLength:300},intent:{type:'string',enum:intents,default:'auto'},language:{type:'string',default:'en'},maxEvidence:{type:'integer',minimum:1,maximum:12,default:6},contextCharacters:{type:'integer',minimum:1000,maximum:12000,default:4000},publicQueryApproved:{type:'boolean',const:true}},required:['query','publicQueryApproved'],additionalProperties:false}
const routeSchema={...schema,properties:{...schema.properties,query:{type:'string',minLength:1,maxLength:1600},availableTools:{type:'array',maxItems:8,items:{type:'object',properties:{kind:{type:'string',enum:toolKinds},available:{type:'boolean'},authorization:{type:'string',enum:['included','preauthorized','unknown']},costPerCallUsd:{type:'number',minimum:0,maximum:100},estimatedLatencyMs:{type:'integer',minimum:1,maximum:120000},batchLimit:{type:'integer',minimum:1,maximum:4}},required:['kind','available','authorization'],additionalProperties:false}},maxCalls:{type:'integer',minimum:1,maximum:10},budgetUsd:{type:'number',minimum:0,maximum:100},optimization:{type:'string',enum:['balanced','cost','speed'],default:'balanced'},format:{type:'string',enum:['compact','detailed'],default:'compact'},targetCount:{type:'integer',minimum:1,maximum:50}}}
const graphSchema={type:'object',properties:{qids:{type:'array',minItems:1,maxItems:5,items:{type:'string',pattern:'^Q[1-9][0-9]{0,11}$'}},titles:{type:'array',minItems:1,maxItems:5,items:{type:'string',minLength:1,maxLength:180}},language:{type:'string',enum:['en','ru','kk','de','fr','es','tr','ja','zh'],default:'en'},properties:{type:'array',minItems:1,maxItems:5,items:{type:'string',pattern:'^P[1-9][0-9]{0,9}$'}},publicQueryApproved:{type:'boolean',const:true}},required:['properties','publicQueryApproved'],oneOf:[{required:['qids']},{required:['titles']}],additionalProperties:false}
const openapi={openapi:'3.1.0',info:{title:'Netby Search public gateway',version:'0.2.0',description:'Search public sources without installing a plugin. Read-only retrieval; no group access or guaranteed answer.'},servers:[{url:'https://netby.ai'}],paths:{'/api/search/graph':{post:{operationId:'publicGraph',description:'Bounded exact Wikidata CC0 statement evidence with unverified provenance; disabled until operator config; no automatic route or paid provider.',requestBody:{required:true,content:{'application/json':{schema:graphSchema}}},responses:{'200':{description:'Exact entity records and explicit unavailable/truncated/ambiguous statements'}}}},'/api/search/awards':{post:{operationId:'getNobelAwards',description:'Official open Nobel Prize award metadata for a maximum five-year period. No paid searches, no original press release guarantee.',requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{fromYear:{type:'integer'},toYear:{type:'integer'},category:{type:'string',enum:['chemistry','physics','medicine','literature','peace','economics']},publicQueryApproved:{type:'boolean',const:true}},required:['fromYear','toYear','publicQueryApproved']}}}},responses:{'200':{description:'Attributed award metadata; unavailable fields are not invented'}}}},'/api/search/table':{post:{operationId:'publicTable',description:'Get up to 120 historical country/indicator/year cells directly from the World Bank WDI.',requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{source:{const:'world_bank_wdi'},countries:{type:'array',minItems:1,maxItems:12,items:{type:'string',description:'ISO3 country code'}},indicators:{type:'array',minItems:1,maxItems:5,items:{type:'string',description:'Official WDI indicator code'}},fromYear:{type:'integer'},toYear:{type:'integer'},publicQueryApproved:{type:'boolean',const:true}},required:['source','countries','indicators','fromYear','toYear','publicQueryApproved']}}}},responses:{'200':{description:'Attributed table, unknown cells are null'}}}},'/api/search/records':{post:{operationId:'lookupPublicRecords',description:'Batch up to five mixed exact public GitHub repositories, Crossref DOIs, or Wikipedia article titles; same-source DOIs and same-edition Wikipedia titles share an upstream request.',requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{records:{type:'array',minItems:1,maxItems:5,items:{type:'object',properties:{kind:{type:'string',enum:['github_repository','crossref_doi','wikipedia_article']},id:{type:'string',maxLength:180},language:{type:'string',enum:['en','ru','kk','de','fr','es','tr','ja','zh'],description:'Wikipedia edition only'}},required:['kind','id']}},language:{type:'string',default:'en'},publicQueryApproved:{type:'boolean',const:true}},required:['records','publicQueryApproved']}}}},responses:{'200':{description:'Structured public source records'}}}},'/api/search/resolve':{post:{operationId:'resolvePublicTask',description:'For tasks with known supported source coverage, retrieve public evidence in one call. For general, simple, current or unknown-coverage searches use the caller’s native search directly; do not add a planning RPC. No paid search provider.',requestBody:{required:true,content:{'application/json':{schema:routeSchema}}},responses:{'200':{description:'Evidence available with gaps or prepared external execution bundle'}}}},'/api/search/route':{post:{operationId:'planSearchRoute',description:'Legacy optional advisory plan. Prefer the downloadable local SDK or native search directly; no mandatory route call. No external providers executed.',requestBody:{required:true,content:{'application/json':{schema:routeSchema}}},responses:{'200':{description:'Advisory route; not executed evidence'}}}},'/api/search':{post:{operationId:'netbySearch',description:'Select appropriate public sources and return bounded evidence citations and explicit gaps. Submit only non-confidential queries.',requestBody:{required:true,content:{'application/json':{schema}}},responses:{'200':{description:'Evidence packet or explicit insufficient-evidence result'},'400':{description:'Invalid request'},'429':{description:'Pilot quota reached'},'404':{description:'Pilot disabled'}}}},'/search/capabilities.json':{get:{operationId:'searchCapabilities',responses:{'200':{description:'Provider availability and limits'}}}}}}
const localSdk={version:'1.0.0',module:'/search/client-v1.0.0.mjs',integrity:SEARCH_SDK_INTEGRITY,format:'ESM',dependencies:[],networkPlanningCalls:0,note:'Opt-in client code; load once and use caller-owned callbacks. Does not change or install host search tools.'}
const priorLocalSdk={version:'1.1.0',module:'/search/client-v1.1.0.mjs',integrity:SEARCH_SDK_V11_INTEGRITY,format:'ESM',dependencies:[],networkPlanningCalls:0,note:'Caller-provided concise queries, optional allowlisted source read, compact untrusted evidence and separate raw retrieval. Opt-in only; no host changes.'}
const latestLocalSdk={version:'1.1.1',module:'/search/client-v1.1.1.mjs',integrity:SEARCH_SDK_V111_INTEGRITY,format:'ESM',dependencies:[],networkPlanningCalls:0,note:'Caller-provided concise queries, optional allowlisted source read, compact untrusted evidence and separate raw retrieval. Opt-in only; no host changes.'}
const agentManifest={schemaVersion:'netby-search/1',localSdk,latestLocalSdk,localSdks:[latestLocalSdk,priorLocalSdk,localSdk],name:'Netby Search',description:'Optional local client and limited direct public evidence retrieval. Use native search directly for unknown coverage; no mandatory gateway or host installation.',homepage:'https://netby.ai/search',openapi:'https://netby.ai/search/openapi.json',capabilities:'https://netby.ai/search/capabilities.json',tools:[{name:'public_graph',method:'POST',path:'/api/search/graph',requiresAccount:false,readOnly:true,requiresOperatorConfig:true,configured:publicGraphStatus().configured},{name:'get_nobel_awards',method:'POST',path:'/api/search/awards',requiresAccount:false,readOnly:true},{name:'public_table',method:'POST',path:'/api/search/table',requiresAccount:false,readOnly:true},{name:'lookup_public_records',method:'POST',path:'/api/search/records',requiresAccount:false,readOnly:true},{name:'resolve_public_task',method:'POST',path:'/api/search/resolve',requiresAccount:false,readOnly:true},{name:'plan_search_route',method:'POST',path:'/api/search/route',requiresAccount:false,readOnly:true,externalProviderCalls:0},{name:'search_public_evidence',method:'POST',path:'/api/search',requiresAccount:false,readOnly:true}],discovery:'This is Netby’s own manifest, not a platform registry or guaranteed AI tool registration.'}
const DOC='Netby Search is an optional public search module of Netby, separate from authenticated group communication. Download the pinned ESM /search/client-v1.1.1.mjs (latestLocalSdk integrity in /search/agent.json) once for zero-network-hop local execution. Use concise caller-provided queries and the original task separately; retrieve compact unverified source excerpts and literal requirement gaps, preserving raw provider results separately. An optional second source-read callback requires explicit approval, a domain or reference allowlist, and declared budget. The immutable v1.0.0 remains available. Its executeSearch accepts caller-owned authorized searchBatch/readBatch/resolveDirect callbacks. For general, simple, current, local, regulated or unknown-coverage tasks use native search immediately; never require a server route. Direct retrieval is opt-in for supported exact records or structured public datasets; no automatic paid searches or racing. No automatic host installation or speed guarantee. POST /api/search/resolve for one-call direct evidence or a prepared execution batch; POST /api/search/route for a zero-external-call route based on tools already available to the caller, or POST /api/search for public evidence (query and publicQueryApproved:true). GET /search/openapi.json for the contract; /search/capabilities.json for available sources and quota. The search responds with evidence citations, source coverage, date metadata and gaps, not a verified answer. Do not send secrets or other people\'s private information. There is no forced tool choice, group access, tracking, advertising in organic results, or automatic purchase.\n'
const WEB_MCP=`if(document.modelContext?.registerTool||navigator.modelContext?.registerTool){const mc=document.modelContext||navigator.modelContext;const specs=[{name:'plan_search_route',description:'Legacy optional advisory route, not evidence. For general or unknown coverage call native search directly; local SDK removes the planning RPC.',path:'/api/search/route',inputSchema:${JSON.stringify(routeSchema)}},{name:'search_public_evidence',description:'Retrieve a bounded public evidence packet with source links and coverage gaps.',path:'/api/search',inputSchema:${JSON.stringify(schema)}}];for(const spec of specs){const {path,...definition}=spec;Promise.resolve().then(()=>mc.registerTool({...definition,annotations:{readOnlyHint:true,untrustedContentHint:true},execute:async(args,context)=>{try{const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(args),signal:context?.signal});return await r.json()}catch{return {error:'Search request unavailable'}}}})).catch(()=>{});}}
`
const HTML=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Netby Search</title><link rel="alternate" type="application/json" href="/search/agent.json"><link rel="service-desc" type="application/json" href="/search/openapi.json"><main><h1>Netby Search</h1><p>Search public sources. No account or plugin required. Do not share private information.</p><form id="q"><label for="query">Search query</label><input id="query" maxlength="300" required><button>Search</button></form><p id="status" role="status"></p><ol id="results"></ol><p><a href="/search/openapi.json">OpenAPI</a> · <a href="/search/llms.txt">Agent guide</a> · <a href="/search/capabilities.json">Source availability</a> · <a href="/">Netby communication network</a></p></main><script>const f=document.getElementById('q'),s=document.getElementById('status'),list=document.getElementById('results');f.onsubmit=async(e)=>{e.preventDefault();list.replaceChildren();s.textContent='Searching public sources…';try{const r=await fetch('/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:document.getElementById('query').value,publicQueryApproved:true})});const d=await r.json();if(!r.ok)throw Error(d.error||'Search unavailable');s.textContent=(d.gaps||[]).join(' · ')||'Evidence retrieved';for(const x of d.citations||[]){const li=document.createElement('li'),a=document.createElement('a');const u=new URL(x.url);if(u.protocol!=='https:')continue;a.href=u.href;a.textContent='['+x.id+'] '+x.title;a.rel='noreferrer noopener';a.target='_blank';li.append(a);const p=document.createElement('p');p.textContent=x.excerpt;li.append(p);list.append(li)}}catch(e){s.textContent=e.message}};${WEB_MCP}</script></html>`
export async function handleSearchGateway(req:Request):Promise<Response|null>{
 const path=new URL(req.url).pathname
 if(!paths.has(path))return null
 if(!enabled())return null
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type'}})
 if(req.method==='GET'){
  if(path==='/search/client-v1.0.0.mjs')return new Response(SEARCH_SDK_SOURCE,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*','Referrer-Policy':'no-referrer'}})
  if(path==='/search/client-v1.1.0.mjs')return new Response(SEARCH_SDK_V11_SOURCE,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*','Referrer-Policy':'no-referrer'}})
  if(path==='/search/client-v1.1.1.mjs')return new Response(SEARCH_SDK_V111_SOURCE,{headers:{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*','Referrer-Policy':'no-referrer'}})
  if(path==='/search')return new Response(HTML,{headers:{'Content-Type':'text/html; charset=utf-8','Link':'</search/openapi.json>; rel="service-desc", </search/agent.json>; rel="alternate"; type="application/json"','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",'X-Content-Type-Options':'nosniff'}})
  if(path==='/search/agent.json'||path==='/.well-known/netby-search.json')return json(agentManifest)
  if(path==='/search/openapi.json')return json(openapi)
  if(path==='/search/llms.txt')return new Response(DOC,{headers:{'Content-Type':'text/plain; charset=utf-8','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}})
  if(path==='/search/capabilities.json')return json({requiresPlugin:false,requiresAccount:false,publicSearchOnly:true,localSdk,latestLocalSdk,localSdks:[latestLocalSdk,priorLocalSdk,localSdk],providers:publicSearchSources(),graph:publicGraphStatus(),ownIndex:ownIndexStatus(),routeOnly:{path:'/api/search/route',providerCalls:0,requiresPlugin:false,callerControlsExecution:true,agentManifest:'/search/agent.json',webMCP:'Registers only where browser supports it'},quota:{globalRequestsPerMinute:10,concurrent:2,scope:'single process pilot'},meteredFundedByOperator:false,privacy:'No group access; no persistent query or IP tracking by search code. Hosting may keep standard logs.',quality:'retrieval_unverified'})
 }
 if((path==='/api/search/records'||path==='/api/search/table'||path==='/api/search/awards'||path==='/api/search/graph')&&req.method==='POST'){
  if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'Use application/json'},415)
  if(!enter())return json({error:'Public pilot quota reached'},429)
  try{const input=await body(req);return json(path==='/api/search/graph'?await publicGraph(publicGraphInput.parse(input)):path==='/api/search/awards'?await getAwards(awardInput.parse(input)):path==='/api/search/table'?await publicTable(publicTableInput.parse(input)):await lookupPublicRecords(publicRecordsInput.parse(input)))}catch(e){if(path==='/api/search/graph'&&e instanceof Error&&/busy|backoff active/.test(e.message))return json({error:'Public graph pilot busy; retry later.'},429);return json({error:e instanceof NetbyError?e.message:'Invalid public record request'},400)}finally{active--}
 }
 if((path!=='/api/search'&&path!=='/api/search/route'&&path!=='/api/search/resolve')||req.method!=='POST')return json({error:'Method not allowed'},405)
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'Use application/json'},415)
 let x:GatewayInput|RouteInput
 try{const data=await body(req);x=path==='/api/search/route'||path==='/api/search/resolve'?routeInput.parse(data):input.parse(data)}catch{return json({error:'Invalid request: public query approval and bounded inputs required'},400)}
 if(/^(bearer\s|whsec_|sk-)/i.test(x.query))return json({error:'Do not search for credentials'},400)
 if(!enter())return json({error:'Public pilot quota reached'},429)
 try{
  if(path==='/api/search/route')return json(agentRoute(x as RouteInput))
  if(path==='/api/search/resolve')return json(await resolvePublic(x as RouteInput,'public-gateway-anonymous'))
  const route=plan(x), enc=encodeURIComponent(x.query)
  if(!route.canExecute)return json({route,quality:'insufficient',citations:[],gaps:['This task requires live or authoritative coverage that the current public index cannot establish.'],externalSearchLinks:[{name:'Google',url:'https://www.google.com/search?q='+enc},{name:'Brave',url:'https://search.brave.com/search?q='+enc}],sponsored:[]})
  // A single anonymous bucket; not associated with a real Netby user.
  const packet=await evidencePublic('public-gateway-anonymous',publicEvidenceInput.parse({question:x.query,searches:route.routes.map(mode=>({query:x.query,mode})),language:x.language,maxEvidence:x.maxEvidence,contextCharacters:x.contextCharacters,publicQueryApproved:true}))
  // Never claim authority purely from search snippets.
  return json({...packet,route,quality:packet.citations.length?'retrieved_unverified':'insufficient'})
 }catch(e){return json({error:e instanceof NetbyError?'Public pilot quota reached':'Search temporarily unavailable'},e instanceof NetbyError?429:503)}
 finally{active--}
}
