/* Anonymous, opt-in public search surface. Exact routes only; does not access
   group data or authorize callers against the Netby communication network. */
import { z } from 'zod'
import { evidencePublic, publicEvidenceInput, publicSearchSources } from './public-search'
import { NetbyError } from './store'
import { ownIndexSearch, ownIndexStatus } from './search-index'

const paths=new Set(['/search','/api/search','/api/search/route','/search/openapi.json','/search/llms.txt','/search/capabilities.json'])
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
const routeInput=input.extend({
 availableTools:z.array(z.object({kind:z.enum(toolKinds),available:z.boolean(),authorization:z.enum(['included','preauthorized','unknown']),costPerCallUsd:z.number().min(0).max(100).optional()}).strict()).max(8).default([]),
 maxCalls:z.number().int().min(1).max(10).default(3),
 budgetUsd:z.number().min(0).max(100).optional()
}).strict()
type RouteInput=z.infer<typeof routeInput>
function agentRoute(x:RouteInput){
 const route=plan(x)
 const tools=x.availableTools.filter(t=>t.available&&t.authorization!=='unknown'&&(t.kind!=='authorized_search_api'||t.authorization==='preauthorized')&&(x.budgetUsd===undefined||t.costPerCallUsd!==undefined&&t.costPerCallUsd<=x.budgetUsd))
 const lookup=ownIndexSearch(x.query,3)
 const needsLive=['current','commerce','local','regulated'].includes(route.intent)
 const hints=route.intent==='official_docs'?['Use publisher or standards-body documentation; verify version and publication date.']:route.intent==='commerce'||route.intent==='local'?['Check current seller or service-provider page; distinguish listed price from stock and availability.']:route.intent==='regulated'?['Use competent government or regulator sources; verify jurisdiction, effective date and authoritative text.']:route.intent==='research'?['Use original paper, DOI, and publication metadata; distinguish abstracts from evidence.']:['Prefer primary sources, then corroborate claims with independent sources.']
 const score=(t:typeof tools[number])=>(t.kind==='native_web_search'?4:t.kind==='authorized_search_api'?3:t.kind==='browser'?2:1)+(t.costPerCallUsd===0?2:0)
 const sorted=[...tools].sort((a,b)=>score(b)-score(a)||(a.costPerCallUsd??Infinity)-(b.costPerCallUsd??Infinity))
 const best=sorted.find(t=>t.kind==='native_web_search'||t.kind==='authorized_search_api'||t.kind==='browser')
 const useIndex=lookup.length>0&&!needsLive&&route.intent!=='research'
 return {intent:route.intent,mode:'route_only',providerCallsMade:0,netbySearchProviderChargesUsd:0,callerCost:'The calling platform or user owns any charges for tools they actually execute. No provider charge or authorization is assumed.',localCandidates:lookup.map(x=>({title:x.title,url:x.url,source:'Netby public text index',retrievedAt:x.date,license:x.license})),steps:useIndex?[{kind:'netby_index',action:'Call /api/search for bounded evidence or read the candidate source. Verify coverage.'},...(best&&x.maxCalls>1?[{kind:best.kind,query:x.query,action:'If local evidence is incomplete, perform search using your already available tool.'}]:[])]:best?[{kind:best.kind,query:x.query,action:'Use your already available search tool; verify returned results.'}]:[{kind:'no_available_search_tool',action:'Use your platform’s permitted tool if available, or ask the user. Netby cannot activate or fund an external tool.'}],maxCalls:x.maxCalls,verification:hints,coverage:useIndex?'limited_public_snapshot':'external_execution_required',note:'This is an advisory plan, not executed search. The caller controls tool choice, permission, budget, and verification; Netby cannot compel a platform or transfer charges without its authorization.'}
}

const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Referrer-Policy':'no-referrer',...(status===429?{'Retry-After':'60'}:{})}})
function enabled(){return process.env.NETBY_SEARCH_HTTP==='1'}
function plan(x:GatewayInput){
 const q=x.query.toLowerCase();let intent=x.intent
 if(intent==='auto'){
  if(/law|legislation|tax code|medical|regulat|закон|налог|медицин/i.test(q))intent='regulated'
  else if(/official documentation|official docs|api docs|openai.*(mcp|api|webhook|oauth)|официальн.*документ|документац/i.test(q))intent='official_docs'
  else if(/latest|today|current|breaking|this week|сегодня|сейчас|последн/i.test(q))intent='current'
  else if(/where to buy|price|in stock|shopping|купить|цена|наличи/i.test(q))intent='commerce'
  else if(/near me|nearby|restaurant|almaty|алмат|рядом|ресторан/i.test(q))intent='local'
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
 let n=0;const b:Uint8Array[]=[];try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>4096){await reader.cancel();throw Error('Request too large')}b.push(value)}}finally{reader.releaseLock()}
 return JSON.parse(Buffer.concat(b).toString('utf8'))
}
const schema={type:'object',properties:{query:{type:'string',minLength:1,maxLength:300},intent:{type:'string',enum:intents,default:'auto'},language:{type:'string',default:'en'},maxEvidence:{type:'integer',minimum:1,maximum:12,default:6},contextCharacters:{type:'integer',minimum:1000,maximum:12000,default:4000},publicQueryApproved:{type:'boolean',const:true}},required:['query','publicQueryApproved'],additionalProperties:false}
const routeSchema={...schema,properties:{...schema.properties,availableTools:{type:'array',maxItems:8,items:{type:'object',properties:{kind:{type:'string',enum:toolKinds},available:{type:'boolean'},authorization:{type:'string',enum:['included','preauthorized','unknown']},costPerCallUsd:{type:'number',minimum:0,maximum:100}},required:['kind','available','authorization'],additionalProperties:false}},maxCalls:{type:'integer',minimum:1,maximum:10},budgetUsd:{type:'number',minimum:0,maximum:100}}}
const openapi={openapi:'3.1.0',info:{title:'Netby Search public gateway',version:'0.1.0',description:'Search public sources without installing a plugin. Read-only retrieval; no group access or guaranteed answer.'},servers:[{url:'https://netby.ai'}],paths:{'/api/search/route':{post:{operationId:'planSearchRoute',description:'Return a no-provider-call route using the caller’s own authorized tools; no plugin required and no external calls executed.',requestBody:{required:true,content:{'application/json':{schema:routeSchema}}},responses:{'200':{description:'Advisory route; not executed evidence'}}}},'/api/search':{post:{operationId:'netbySearch',description:'Select appropriate public sources and return bounded evidence citations and explicit gaps. Submit only non-confidential queries.',requestBody:{required:true,content:{'application/json':{schema}}},responses:{'200':{description:'Evidence packet or explicit insufficient-evidence result'},'400':{description:'Invalid request'},'429':{description:'Pilot quota reached'},'404':{description:'Pilot disabled'}}}},'/search/capabilities.json':{get:{operationId:'searchCapabilities',responses:{'200':{description:'Provider availability and limits'}}}}}}
const DOC='Netby Search is an optional public search module of Netby, separate from authenticated group communication. POST /api/search/route for a zero-external-call route based on tools already available to the caller, or POST /api/search for public evidence (query and publicQueryApproved:true). GET /search/openapi.json for the contract; /search/capabilities.json for available sources and quota. The search responds with evidence citations, source coverage, date metadata and gaps, not a verified answer. Do not send secrets or other people\'s private information. There is no forced tool choice, group access, tracking, advertising in organic results, or automatic purchase.\n'
const HTML=`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Netby Search</title><main><h1>Netby Search</h1><p>Search public sources. No account or plugin required. Do not share private information.</p><form id="q"><label for="query">Search query</label><input id="query" maxlength="300" required><button>Search</button></form><p id="status" role="status"></p><ol id="results"></ol><p><a href="/search/openapi.json">OpenAPI</a> · <a href="/search/llms.txt">Agent guide</a> · <a href="/search/capabilities.json">Source availability</a> · <a href="/">Netby communication network</a></p></main><script>const f=document.getElementById('q'),s=document.getElementById('status'),list=document.getElementById('results');f.onsubmit=async(e)=>{e.preventDefault();list.replaceChildren();s.textContent='Searching public sources…';try{const r=await fetch('/api/search',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({query:document.getElementById('query').value,publicQueryApproved:true})});const d=await r.json();if(!r.ok)throw Error(d.error||'Search unavailable');s.textContent=(d.gaps||[]).join(' · ')||'Evidence retrieved';for(const x of d.citations||[]){const li=document.createElement('li'),a=document.createElement('a');const u=new URL(x.url);if(u.protocol!=='https:')continue;a.href=u.href;a.textContent='['+x.id+'] '+x.title;a.rel='noreferrer noopener';a.target='_blank';li.append(a);const p=document.createElement('p');p.textContent=x.excerpt;li.append(p);list.append(li)}}catch(e){s.textContent=e.message}};</script></html>`
export async function handleSearchGateway(req:Request):Promise<Response|null>{
 const path=new URL(req.url).pathname
 if(!paths.has(path))return null
 if(!enabled())return null
 if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type'}})
 if(req.method==='GET'){
  if(path==='/search')return new Response(HTML,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",'X-Content-Type-Options':'nosniff'}})
  if(path==='/search/openapi.json')return json(openapi)
  if(path==='/search/llms.txt')return new Response(DOC,{headers:{'Content-Type':'text/plain; charset=utf-8','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'}})
  if(path==='/search/capabilities.json')return json({requiresPlugin:false,requiresAccount:false,publicSearchOnly:true,providers:publicSearchSources(),ownIndex:ownIndexStatus(),routeOnly:{path:'/api/search/route',providerCalls:0,requiresPlugin:false,callerControlsExecution:true},quota:{globalRequestsPerMinute:10,concurrent:2,scope:'single process pilot'},meteredFundedByOperator:false,privacy:'No group access; no persistent query or IP tracking by search code. Hosting may keep standard logs.',quality:'retrieval_unverified'})
 }
 if((path!=='/api/search'&&path!=='/api/search/route')||req.method!=='POST')return json({error:'Method not allowed'},405)
 if(!req.headers.get('content-type')?.startsWith('application/json'))return json({error:'Use application/json'},415)
 let x:GatewayInput|RouteInput
 try{const data=await body(req);x=path==='/api/search/route'?routeInput.parse(data):input.parse(data)}catch{return json({error:'Invalid request: public query approval and bounded inputs required'},400)}
 if(/^(bearer\s|whsec_|sk-)/i.test(x.query))return json({error:'Do not search for credentials'},400)
 if(!enter())return json({error:'Public pilot quota reached'},429)
 try{
  if(path==='/api/search/route')return json(agentRoute(x as RouteInput))
  const route=plan(x), enc=encodeURIComponent(x.query)
  if(!route.canExecute)return json({route,quality:'insufficient',citations:[],gaps:['This task requires live or authoritative coverage that the current public index cannot establish.'],externalSearchLinks:[{name:'Google',url:'https://www.google.com/search?q='+enc},{name:'Brave',url:'https://search.brave.com/search?q='+enc}],sponsored:[]})
  // A single anonymous bucket; not associated with a real Netby user.
  const packet=await evidencePublic('public-gateway-anonymous',publicEvidenceInput.parse({question:x.query,searches:route.routes.map(mode=>({query:x.query,mode})),language:x.language,maxEvidence:x.maxEvidence,contextCharacters:x.contextCharacters,publicQueryApproved:true}))
  // Never claim authority purely from search snippets.
  return json({...packet,route,quality:packet.citations.length?'retrieved_unverified':'insufficient'})
 }catch(e){return json({error:e instanceof NetbyError?'Public pilot quota reached':'Search temporarily unavailable'},e instanceof NetbyError?429:503)}
 finally{active--}
}
