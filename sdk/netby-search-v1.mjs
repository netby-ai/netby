/** Netby Search client 1.0.0 -- an opt-in, dependency-free local executor.
 * This module never calls fetch, loads another module, or reads credentials.
 * It only invokes callbacks the caller supplies and explicitly authorizes.
 * Output is evidence, not a final answer; verify coverage and source identity.
 * SPDX-License-Identifier: AGPL-3.0-only
 */
export const VERSION = '1.0.0';
const MAX_QUERY = 8000;
const unique = (xs) => [...new Set(xs)];
const badSecret = /(?:\b(?:sk-|whsec_|ghp_|gho_|xox[bpar]-)[a-z0-9_-]{6,}|\bbearer\s+[a-z0-9_.-]{8,}|-----BEGIN[^\n]*PRIVATE KEY-----|\b(?:api[_ -]?key|password|token)\s*[:=]\s*\S{6,})/i;
const changing = /\b(?:current(?:ly)?|latest|today|tomorrow|now|live|upcoming|price|availability|in stock|tax|legal|law|regulation|medical|diagnosis|prescription|flight|hotel|nearby)\b|(?:текущ|последн|сегодня|завтра|сейчас|цен[ауы]|налог|закон|наличи|лекарств|рейс)/i;
const metadata = /\b(?:metadata|titles?|authors?|journals?|publications?|publication year|revision(?: id)?|article titles?|licenses?|repository description|stars|forks|citations?)\b|(?:метаданн|названи|автор|публикац|лицензи)/i;
function checkTask(task) {
  if (typeof task !== 'string' || !task.trim() || task.length > MAX_QUERY) throw new TypeError('Task must be nonempty text, at most 8000 characters');
  if (badSecret.test(task)) throw new TypeError('Remove apparent credentials before using search');
  return task.trim();
}
function exactRecords(task) {
  // Deliberately narrow: known identifiers and requested record metadata.
  // Arbitrary primary-source questions must go directly to native search.
  if (task.length > 1600 || changing.test(task) || !metadata.test(task)) return false;
  const dois = task.match(/\b10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{1,160}/g) || [];
  const repos = task.match(/(?:https:\/\/|\b)github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?(?=[\s,;.)\]]|$)/gi) || [];
  const wiki = task.match(/https:\/\/[a-z]{2,3}\.wikipedia\.org\/wiki\/[^\s?#]+/gi) || [];
  const n = unique([...dois, ...repos, ...wiki]).length;
  // Do not use narrow metadata retrieval when original/full-text evidence is required.
  return n > 0 && n <= 5 && !/\b(?:quote|full text|original document|press release|verify independently|official source other than)\b|(?:цитат|полный текст|оригинал документа)/i.test(task);
}
function exactNobel(task) {
  return task.length <= 1600 && /\bNobel\b|Нобел/i.test(task) && /\b(?:laureates?|winners?|shares?|motivation|award date|prize)\b|(?:лауреат|победител|преми)/i.test(task) && unique(task.match(/\b(?:19\d\d|20\d\d)\b/g) || []).length === 1 && !changing.test(task) && !/\b(?:press release|original announcement|article|quote)\b|(?:пресс.релиз|ссылк.*объявлен)/i.test(task);
}
const allowedKinds = new Set(['resolve','records','awards','table']);
function structuredDirect(d) {
  if (!d || typeof d !== 'object' || !allowedKinds.has(d.kind) || d.kind === 'resolve' || !d.input || typeof d.input !== 'object' || Array.isArray(d.input)) return null;
  // The server validates the complete schema; reject extra fields locally so
  // credentials or arbitrary personal context cannot follow a structured request.
  const o=d.input; let input;
  if (d.kind === 'records') {
    if (!Array.isArray(o.records) || !o.records.length || o.records.length>5) return null;
    const records = o.records.map(r => {
      if (!r || typeof r.id!=='string' || !r.id.trim() || r.id.length>180 || badSecret.test(r.id)) throw new TypeError('Invalid public identifier');
      if (!['crossref_doi','github_repository','wikipedia_article'].includes(r.kind)) throw new TypeError('Invalid record kind');
      if (r.kind==='crossref_doi' && !/^10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{1,160}$/.test(r.id)) throw new TypeError('Invalid DOI');
      if (r.kind==='github_repository' && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(r.id)) throw new TypeError('Invalid repository');
      if (r.language!==undefined && !['en','ru','kk','de','fr','es','tr','ja','zh'].includes(r.language)) throw new TypeError('Invalid language');
      return {kind:r.kind,id:r.id,...(r.language===undefined?{}:{language:r.language})};
    });
    if (o.language!==undefined&&!['en','ru','kk','de','fr','es','tr','ja','zh'].includes(o.language)) return null;
    input={records,...(o.language===undefined?{}:{language:o.language})};
  } else if (d.kind === 'awards') {
    if (!Number.isInteger(o.fromYear)||!Number.isInteger(o.toYear)||o.fromYear<1901||o.toYear>2100||o.toYear<o.fromYear||o.toYear-o.fromYear>4||o.category!==undefined&&!['chemistry','physics','medicine','peace','literature','economics'].includes(o.category)) return null;
    input={fromYear:o.fromYear,toYear:o.toYear,...(o.category===undefined?{}:{category:o.category})};
  } else {
    if(o.source!=='world_bank_wdi'||!Array.isArray(o.countries)||!o.countries.length||o.countries.length>12||!o.countries.every(c=>typeof c==='string'&&/^[A-Z]{3}$/.test(c))||!Array.isArray(o.indicators)||!o.indicators.length||o.indicators.length>5||!o.indicators.every(i=>typeof i==='string'&&/^[A-Z][A-Z0-9.]{2,39}$/.test(i))||!Number.isInteger(o.fromYear)||!Number.isInteger(o.toYear)||o.fromYear<1960||o.toYear>2100||o.toYear<o.fromYear||o.countries.length*o.indicators.length*(o.toYear-o.fromYear+1)>120) return null;
    input={source:o.source,countries:unique(o.countries),indicators:unique(o.indicators),fromYear:o.fromYear,toYear:o.toYear};
  }
  return {kind:d.kind,path:'/api/search/'+d.kind,input:{...input,publicQueryApproved:true}};
}
function directFor(task, options) {
  // No implicit transmission of the task even for apparently public queries.
  if (options.publicQueryApproved !== true || options.enableDirect !== true) return null;
  if (options.directRequest !== undefined) return structuredDirect(options.directRequest);
  if (exactRecords(task) || exactNobel(task)) return {kind:'resolve',path:'/api/search/resolve',input:{query:task,publicQueryApproved:true}};
  return null;
}
function sourceUrls(raw) {
  if (!Array.isArray(raw)) return [];
  return unique(raw.map(v => {
    try { const u=new URL(v); if(u.protocol==='https:'&&!u.username&&!u.password&&!u.hash&&u.hostname.includes('.')&&!/^(?:localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(u.hostname))return u.href; } catch {}
    return null;
  }).filter(Boolean));
}
function batch(task, cap, explicitParts) {
  // The original task is always included unchanged, preserving the complete
  // source requirements, jurisdiction, constraints, and output qualifiers.
  const q=[task]; if(cap===1)return q;
  const focus=[];
  const add=v=>{if(typeof v==='string'&&v.trim().length>=3&&v.trim().length<=180&&!badSecret.test(v))focus.push(v.trim())};
  if(Array.isArray(explicitParts)) explicitParts.slice(0,12).forEach(add);
  // Named comparison alternatives and separately numbered explicit questions.
  // Keep complete task in each query; do not infer answers or fabricate sources.
  const comparison=task.match(/(?:\bcompare\s+|сравни(?:те)?\s+)([^\n;!?]{3,120}?)\s+(?:vs\.?|versus|против)\s+([^\n;!?]{3,120}?)(?=\s+(?:on|for|in|with respect to|regarding|по|для|в)\s+|[;,.!?\n]|$)/i);
  if(comparison){add(comparison[1]);add(comparison[2]);}
  const listed=task.match(/(?:\bcompare\s+|сравни(?:те)?\s+)([^\n;!?]{6,160}?)(?=\s+(?:using|on|by|for|with respect to|regarding|по|для)\s+)/i);
  if(!comparison&&listed&&listed[1].includes(',')){
    const subjects=listed[1].split(/,|\s+(?:and|и)\s+/i).map(x=>x.trim().replace(/^(?:and|и)\s+/i,'')).filter(Boolean);
    if(subjects.length>=2&&subjects.length<=4&&subjects.every(x=>x.length<=60))subjects.forEach(add);
  }
  for(const m of task.matchAll(/(?:^|\n)\s*(?:\d+[.)]|[-•])\s*([^\n]{3,180})/g)) if(/\?|^(?:check|find|compare|verify|identify|give|what|who|where|проверь|найди|сравни|укажи)/i.test(m[1]))add(m[1]);
  // Explicit domain restrictions only. No hard-coded commercially favoured domains.
  const domains=unique([...task.matchAll(/\bsite:([a-z0-9.-]+)(?:\/[^\s]*)?/gi)].map(m=>m[1].toLowerCase()).filter(d=>d.includes('.')));
  for(const d of domains) add('site:'+d);
  const foci=unique(focus);
  // When explicit parts or a completely parsed comparison fit one batch,
  // one focused query per part replaces the redundant generic query.
  const allParts=Array.isArray(explicitParts)&&explicitParts.length>=2&&foci.length===unique(explicitParts).length;
  const allComparison=!!comparison&&foci.length===2;
  if((allParts||allComparison)&&foci.length>=2&&foci.length<=cap)return foci.map(f=>'Focus: '+f+'\nFull task: '+task);
  for(const f of foci){if(q.length>=cap)break;q.push('Focus: '+f+'\nFull task: '+task);}
  return q;
}
function grant(capability) {
  if(!capability||typeof capability!=='object')return null;
  const {authorization}=capability;
  if(authorization==='included' && (capability.costPerQueryUsd===undefined||capability.costPerQueryUsd===0))return{costPerQueryUsd:0,batchLimit:bounded(capability.batchLimit,1,4,1)};
  if(authorization==='preauthorized' && Number.isFinite(capability.costPerQueryUsd)&&capability.costPerQueryUsd>=0)return{costPerQueryUsd:capability.costPerQueryUsd,batchLimit:bounded(capability.batchLimit,1,4,1)};
  return null;
}
function bounded(n,lo,hi,fallback){return Number.isInteger(n)&&n>=lo&&n<=hi?n:fallback;}
function affordable(g,budget){if(!g)return 0;if(g.costPerQueryUsd===0)return g.batchLimit;return Math.min(g.batchLimit,Math.floor((budget+1e-12)/g.costPerQueryUsd));}
export function planSearch(task, options={}) {
  const query=checkTask(task);
  const budget=Number.isFinite(options.budgetUsd)&&options.budgetUsd>=0?options.budgetUsd:0;
  const native=grant(options.native),read=grant(options.read),direct=grant(options.direct);
  const cap=affordable(native,budget);
  const directRequest=direct&&direct.costPerQueryUsd===0?directFor(query,options):null;
  const urls=sourceUrls(options.sourceUrls);
  const readCap=affordable(read,budget);
  const queries=cap>0?batch(query,cap,options.parts):[];
  // Source read is explicit. The host chooses an approved set and says if the
  // listed URLs suffice; never infer that arbitrary user-provided URLs satisfy a query.
  const explicitRead=options.publicReadApproved===true&&options.readOnlySources===true&&urls.length>0&&urls.length===options.sourceUrls.length&&urls.length<=readCap;
  const primary=directRequest?'direct':explicitRead?'read':queries.length?'native':'unavailable';
  return {version:VERSION,task:query,primary,queries,sourceUrls:explicitRead?urls:[],directRequest,networkPlanningCalls:0,budgetUsd:budget,maxCalls:bounded(options.maxCalls,0,10,1),nativeCostPerQueryUsd:native?.costPerQueryUsd??null,readCostPerQueryUsd:read?.costPerQueryUsd??null,notice:'Local advisory plan; evidence and source completeness must be verified by caller.'};
}
/** Use the host's existing callbacks. No network hop occurs before native search.
 * Every result is untrusted evidence; only caller can declare task coverage.
 * Read callbacks must enforce host URL, DNS, redirects, auth and private-network policies.
 * Fallback requires explicit opt-in and a caller quality check, no speculative racing.
 */
export async function executeSearch(task, options={}) {
  const p=planSearch(task,options), calls={native:0,read:0,direct:0,planning:0}, evidence=[];
  let spent=0, primary=p.primary, status='unavailable', error=null, fallbackReason=null;
  const signal=options.signal;
  const remain=()=>p.budgetUsd-spent;
  const count=()=>calls.native+calls.read+calls.direct;
  const allowed=(cost)=>!signal?.aborted&&count()<p.maxCalls&&Number.isFinite(cost)&&cost<=remain()+1e-12;
  const result=()=>({version:VERSION,plan:p,primary,status,evidence,calls,estimatedIncrementalCostUsd:spent,fallbackReason,error,notice:'Evidence is not a verified final answer; assess every requested field and source.'});
  const runNative=async()=>{
    if(typeof options.searchBatch!=='function'||!p.queries.length) return false;
    const per=p.nativeCostPerQueryUsd, n=per===0?p.queries.length:Math.min(p.queries.length,Math.floor((remain()+1e-12)/per));
    if(n<1||!allowed(n*per))return false;
    calls.native++;spent+=n*per;
    // Callback begins immediately, before yielding. A batch is charged
    // conservatively per query, regardless of host billing implementation.
    try{const data=await options.searchBatch({queries:p.queries.slice(0,n),task:p.task,signal});evidence.push({kind:'native',data});status='evidence_unverified';return true;}
    catch{error='Native search failed';status='failed';return false;}
  };
  const assess=async(data,kind)=>{
    if(typeof options.verifyEvidence!=='function')return undefined;
    try{const v=await options.verifyEvidence(data,{kind,task:p.task,signal});return typeof v==='boolean'?v:undefined;}
    catch{return undefined;}
  };
  if(signal?.aborted){status='aborted';return result();}
  if(primary==='native'){await runNative();return result();}
  let checked, attempted=false;
  if(primary==='direct'&&typeof options.resolveDirect==='function'&&allowed(0)){
    attempted=true;calls.direct++;
    try{const data=await options.resolveDirect({...p.directRequest,signal});evidence.push({kind:'direct',data});checked=await assess(data,'direct');status=checked===true?'caller_verified_coverage':checked===false?'incomplete':'evidence_unverified';}
    catch{status='failed';error='Direct source failed';checked=false;}
  }else if(primary==='read'&&typeof options.readBatch==='function'){
    const cost=p.sourceUrls.length*p.readCostPerQueryUsd;
    if(allowed(cost)){attempted=true;calls.read++;spent+=cost;
      try{const data=await options.readBatch({urls:p.sourceUrls,task:p.task,signal});evidence.push({kind:'read',data});checked=await assess(data,'read');status=checked===true?'caller_verified_coverage':checked===false?'incomplete':'evidence_unverified';}
      catch{status='failed';error='Source read failed';checked=false;}
    }
  }
  // Never retry native if it was already called. Never race by default; only
  // one optional sequential fallback when permission and declared budget allow.
  if(primary!=='unavailable'&&(!attempted||checked===false)&&options.allowFallback===true){
    fallbackReason=attempted?'Caller reported incomplete evidence or source failed':'Selected callback unavailable';
    if(!signal?.aborted)await runNative();
  }
  return result();
}
