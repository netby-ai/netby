/** Bounded Wikidata CC0 statement evidence, not an answer or verified claim.
 * Same module is used by the native service and the private Site worker.
 * SPDX-License-Identifier: AGPL-3.0-only
 */
const graphLanguages = ['en','ru','kk','de','fr','es','tr','ja','zh'];
const graphQid = /^Q[1-9]\d{0,11}$/;
const graphPid = /^P[1-9]\d{0,9}$/;
const graphEndpoint = 'https://www.wikidata.org/w/api.php';
const graphTermsUrl = 'https://www.wikidata.org/wiki/Wikidata:Licensing';
const graphReferencePids = ['P854','P248','P813','P577','P143','P356','P953','P1476'];
const graphReferenceLabels = {
  P854:'reference URL',P248:'stated in',P813:'retrieved',P577:'publication date',
  P143:'imported from',P356:'DOI',P953:'full work available at URL',P1476:'title',
};
const graphSecret = /(?:\b(?:sk-|whsec_|ghp_|gho_|xox[bpar]-)[a-z0-9_-]{6,}|\bbearer\s+[a-z0-9_.-]{8,}|-----BEGIN[^\n]*PRIVATE KEY-----|\b(?:api[_ -]?key|password|token)\s*[:=]\s*\S{6,})/i;
const graphText = (x,max=180) => typeof x==='string'&&!graphSecret.test(x)?x.slice(0,max):null;
const graphTitle = (x) => typeof x==='string'?x.replace(/_/g,' ').trim().normalize('NFC'):null;
const graphSafeTitle = (x) => typeof x==='string'&&x.length>0&&x.length<=180&&!/[\u0000-\u001f\u007f|#?]/.test(x)&&!/^https?:\/\//i.test(x)&&!graphSecret.test(x);
const graphUnique = (xs) => [...new Set(xs)];
let graphMinuteStart=0, graphMinuteUsed=0, graphHourStart=0, graphHourUsed=0, graphActive=0, graphBackoffUntil=0;
export function validatePublicGraph(raw) {
  if (!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!['qids','titles','language','properties','publicQueryApproved'].includes(k))) throw Error('Invalid public graph request');
  if(raw.publicQueryApproved!==true) throw Error('Public query approval required');
  const language=raw.language??'en';
  if(!graphLanguages.includes(language)) throw Error('Unsupported Wikipedia language');
  const qids=raw.qids, titles=raw.titles, properties=raw.properties;
  if((qids!==undefined)===(titles!==undefined)) throw Error('Provide exact QIDs or exact same-language Wikipedia titles, not both.');
  if(qids!==undefined&&(!Array.isArray(qids)||qids.length<1||qids.length>5||!qids.every(id=>typeof id==='string'&&graphQid.test(id)))) throw Error('Supply 1–5 exact Wikidata QIDs.');
  if(titles!==undefined&&(!Array.isArray(titles)||titles.length<1||titles.length>5||!titles.every(t=>graphSafeTitle(graphTitle(t))))) throw Error('Supply 1–5 exact public Wikipedia article titles, not URLs or credentials.');
  if(!Array.isArray(properties)||properties.length<1||properties.length>5||!properties.every(p=>typeof p==='string'&&graphPid.test(p))) throw Error('Supply 1–5 explicit Wikidata property PIDs.');
  return {language, qids:qids!==undefined?graphUnique(qids):undefined, titles:titles!==undefined?graphUnique(titles.map(graphTitle)):undefined, properties:graphUnique(properties)};
}
function graphLink(x) {
  if(typeof x!=='string'||x.length>500||graphSecret.test(x))return null;
  try{
    const u=new URL(x);
    if(!['https:','http:'].includes(u.protocol)||u.username||u.password||u.port||!u.hostname.includes('.')||u.hostname.endsWith('.localhost')||u.hostname.endsWith('.local')||/^(?:\d+\.|\[)/.test(u.hostname))return null;
    if([...u.searchParams.keys()].some(k=>/^(?:token|access_token|password|secret|api[_-]?key|signature|sig|x-amz-credential)$/i.test(k)))return null;
    return u.href;
  } catch {return null;}
}
function graphEntityUrl(x) {
  return typeof x==='string'&&graphQid.test(x)?'https://www.wikidata.org/wiki/'+x:null;
}
function graphUnit(x) {
  if(x==='1')return {unit:'1',unitEntity:null};
  const m=typeof x==='string'?x.match(/^https?:\/\/www\.wikidata\.org\/entity\/(Q[1-9]\d{0,11})$/):null;
  return {unit:m?m[1]:null,unitEntity:m?graphEntityUrl(m[1]):null};
}
const graphNumeric = x=>typeof x==='string'&&x.length<65&&/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(x)?x:null;
function graphSnak(s){
  if(!s||typeof s!=='object'||!graphPid.test(s.property??''))return null;
  const datatype=graphText(s.datatype,40), type=s.snaktype;
  const base={property:s.property,datatype};
  if(type==='somevalue'||type==='novalue')return {...base,status:type==='somevalue'?'unknown_value':'no_value',value:null};
  if(type!=='value'||!s.datavalue)return {...base,status:'unavailable',value:null};
  const d=s.datavalue, v=d.value;
  let value=null, truncated=false;
  if(d.type==='wikibase-entityid'&&v&&typeof v==='object'&&typeof v.id==='string'&&(graphQid.test(v.id)||graphPid.test(v.id)))value={id:v.id,wikidataUrl:'https://www.wikidata.org/wiki/'+v.id};
  else if(d.type==='time'&&v&&typeof v==='object'){
    const t=typeof v.time==='string'&&/^[+-]\d{4,16}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v.time)?v.time:null;
    if(t!==null)value={time:t,precision:Number.isInteger(v.precision)&&v.precision>=0&&v.precision<=14?v.precision:null,timezone:Number.isInteger(v.timezone)?v.timezone:null,before:Number.isInteger(v.before)?v.before:null,after:Number.isInteger(v.after)?v.after:null,calendarModel:graphUnit(v.calendarmodel).unitEntity};
  }else if(d.type==='quantity'&&v&&typeof v==='object'&&graphNumeric(v.amount)!==null){
    value={amount:graphNumeric(v.amount),lowerBound:graphNumeric(v.lowerBound),upperBound:graphNumeric(v.upperBound),...graphUnit(v.unit)};
  }else if(d.type==='globecoordinate'&&v&&Number.isFinite(v.latitude)&&Math.abs(v.latitude)<=90&&Number.isFinite(v.longitude)&&Math.abs(v.longitude)<=180){
    value={latitude:v.latitude,longitude:v.longitude,precision:Number.isFinite(v.precision)?v.precision:null,globe:graphUnit(v.globe).unitEntity};
  }else if(d.type==='monolingualtext'&&v&&typeof v==='object'){
    const txt=graphText(v.text,180);if(txt!==null){value={text:txt,language:typeof v.language==='string'&&/^[a-z0-9-]{1,24}$/i.test(v.language)?v.language:null};truncated=v.text.length>180;}
  }else if(d.type==='string'){
    if(datatype==='url'||s.property==='P854'||s.property==='P953')value=graphLink(v);
    else{value=graphText(v,180);truncated=typeof v==='string'&&v.length>180;}
  }
  return {...base,status:value===null?'unsupported_or_unavailable':'value',value,truncated};
}
function graphSnakGroups(obj, preferredKeys=[], maxGroups=5, maxValues=3){
  if(!obj||typeof obj!=='object'||Array.isArray(obj))return {groups:[],omittedGroups:0,truncated:false};
  const keys=Object.keys(obj).filter(k=>graphPid.test(k));
  keys.sort((a,b)=>(preferredKeys.includes(a)?preferredKeys.indexOf(a):-1)<0?(preferredKeys.includes(b)?1:0):preferredKeys.includes(b)?preferredKeys.indexOf(a)-preferredKeys.indexOf(b):-1);
  const groups=keys.slice(0,maxGroups).map(property=>{
    const src=Array.isArray(obj[property])?obj[property]:[];
    const values=src.slice(0,maxValues).filter(s=>s?.property===property).map(graphSnak).filter(Boolean);
    return {property,propertyUrl:'https://www.wikidata.org/wiki/Property:'+property,values,omittedValues:Math.max(0,src.length-values.length)};
  });
  return {groups,omittedGroups:Math.max(0,keys.length-groups.length),truncated:keys.length>groups.length||groups.some(g=>g.omittedValues>0||g.values.some(v=>v.truncated))};
}
function graphStatement(s, property, entityId) {
  const main=graphSnak(s.mainsnak);
  if(!main||main.property!==property)return null;
  const statementId=typeof s.id==='string'&&s.id.startsWith(entityId+'$')&&/^Q[1-9]\d{0,11}\$[a-f0-9-]{8,48}$/i.test(s.id)?s.id:null;
  const qualifiers=graphSnakGroups(s.qualifiers,['P585','P580','P582','P518','P1552'],5,3);
  const references=Array.isArray(s.references)?s.references:[];
  const returned=references.slice(0,4).map(r=>{
    const snaks=graphSnakGroups(r?.snaks,graphReferencePids,5,3);
    const referenceUrls=snaks.groups.filter(g=>g.property==='P854'||g.property==='P953').flatMap(g=>g.values.filter(v=>typeof v.value==='string').map(v=>v.value));
    return {referenceUrls,snaks:snaks.groups.map(g=>({...g,label:graphReferenceLabels[g.property]??null})),omittedGroups:snaks.omittedGroups,truncated:snaks.truncated};
  });
  return {statementId,rank:s.rank,main,qualifiers:qualifiers.groups,omittedQualifierGroups:qualifiers.omittedGroups,
    references:returned,omittedReferences:Math.max(0,references.length-returned.length),referenceCount:references.length,
    truncated:main.truncated===true||qualifiers.truncated||references.length>returned.length||returned.some(r=>r.truncated),
    provenanceStatus:references.length?'reference_listed_unverified':'unsourced_statement'};
}
function graphTerm(obj,lang) {
  const v=obj?.[lang]??obj?.en;
  return v&&typeof v.value==='string'?{text:graphText(v.value,180),language:typeof v.language==='string'?graphText(v.language,24):null}:null;
}
function graphMissing(requested,properties,status='not_found'){
  return {requested,status,qid:null,entityUrl:null,label:null,description:null,revision:null,modified:null,properties:properties.map(property=>({property,propertyUrl:'https://www.wikidata.org/wiki/Property:'+property,status,eligibleStatements:0,deprecatedStatements:0,omittedStatements:0,statements:[]}))};
}
function graphParseEntity(e,requested,properties,language) {
  if(!e||e.missing!==undefined||e.type!=='item'||typeof e.id!=='string'||!graphQid.test(e.id)) return graphMissing(requested,properties);
  const rows=properties.map(property=>{
    const all=Array.isArray(e.claims?.[property])?e.claims[property]:[];
    const candidates=all.filter(s=>s?.type==='statement'&&(s?.rank==='normal'||s?.rank==='preferred')&&s?.mainsnak?.property===property);
    candidates.sort((a,b)=>Number(b.rank==='preferred')-Number(a.rank==='preferred'));
    const stmts=candidates.slice(0,6).map(s=>graphStatement(s,property,e.id)).filter(Boolean);
    return {property,propertyUrl:'https://www.wikidata.org/wiki/Property:'+property,
      status:!stmts.length?'no_non_deprecated_statement':stmts.some(s=>s.main.status==='value')?'statement_evidence':'no_known_value',
      eligibleStatements:candidates.length,deprecatedStatements:all.filter(s=>s?.rank==='deprecated').length,
      omittedStatements:Math.max(0,candidates.length-stmts.length),statements:stmts,truncated:candidates.length>stmts.length||stmts.some(s=>s.truncated)};
  });
  return {requested,status:'exact_entity',qid:e.id,entityUrl:graphEntityUrl(e.id),
    label:graphTerm(e.labels,language),description:graphTerm(e.descriptions,language),
    revision:Number.isSafeInteger(e.lastrevid)?e.lastrevid:null,
    modified:typeof e.modified==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(e.modified)?e.modified:null,
    properties:rows};
}
function graphReserve(now){
  if(now<graphBackoffUntil)throw Error('Wikidata backoff active; retry later');
  if(now-graphMinuteStart>=60000){graphMinuteStart=now;graphMinuteUsed=0;}
  if(now-graphHourStart>=3600000){graphHourStart=now;graphHourUsed=0;}
  if(graphMinuteUsed>=6||graphHourUsed>=24||graphActive>=2)throw Error('Public graph pilot busy; retry later');
  graphMinuteUsed++;graphHourUsed++;graphActive++;
  return ()=>{graphActive--;};
}
function graphSetBackoff(response, now, apiBusy=false){
  const retry=response.headers?.get('retry-after');
  if(response.status!==429&&!(response.status===503&&retry)&&!apiBusy)return;
  const delay=retry&&/^\d{1,12}$/.test(retry)?Number(retry)*1000:0;
  const date=retry?Date.parse(retry):NaN;
  const until=delay?now+delay:Number.isFinite(date)&&date>now?date:now+60000;
  graphBackoffUntil=Math.max(graphBackoffUntil,until);
}
async function graphJson(response){
  const MAX=2097152;
  const declared=Number(response.headers?.get('content-length')??0);
  if(declared>MAX)throw Error('Source response too large');
  const reader=response.body?.getReader();
  if(!reader)throw Error('Missing source response');
  let bytes=0; const chunks=[];
  try{
    while(true){const {done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>MAX){await reader.cancel();throw Error('Source response too large');}chunks.push(value);}
  }finally{reader.releaseLock();}
  const data=new Uint8Array(bytes); let offset=0;
  for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
  return JSON.parse(new TextDecoder().decode(data));
}
export function graphConfigured(config={}) {
  const ua=config.userAgent;
  return typeof ua==='string'&&ua.length>=20&&ua.length<=250&&/^[\x20-\x7e]+$/.test(ua)&&!graphSecret.test(ua)&&!/netby/i.test(ua)&&/^[A-Za-z][A-Za-z0-9._-]+\/[0-9.]+\s*\(/.test(ua)&&/(?:https:\/\/[^\s)]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/.test(ua);
}
/** A fixed Wikidata endpoint, one bounded batch request. Raw arbitrary SPARQL not supported. */
export async function publicGraph(raw,fetcher=fetch,config={}){
  const x=validatePublicGraph(raw), requested=x.qids??x.titles, site=x.language+'wiki';
  const args=new URLSearchParams({action:'wbgetentities',format:'json',languages:graphUnique([x.language,'en']).join('|'),props:'labels|descriptions|claims|info'+(x.titles?'|sitelinks':'')});
  if(x.qids)args.set('ids',requested.join('|'));
  else{args.set('sites',site);args.set('titles',requested.join('|'));args.set('sitefilter',site);}
  const sourceUrl=graphEndpoint+'?'+args.toString();
  // The operator must deliberately supply a Wikimedia-policy-compliant bot name
  // and public organizational contact. Do not use personal credentials or a generic UA.
  const ua=config.userAgent;
  const base={source:'Wikidata',sourceUrl,license:'CC0 structured data',termsUrl:graphTermsUrl,apiPolicyUrl:'https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_API_Usage_Guidelines/en',attribution:'Wikidata contributors',paidProviderCalls:0};
  // No implicit UA, provider calls, or automatic transfer of user identifiers.
  const validUA=graphConfigured(config);
  if(!validUA)return {...base,configured:false,retrievedAt:new Date().toISOString(),requested:requested.length,returned:0,rows:requested.map(r=>graphMissing(r,x.properties,'source_unconfigured')),providerCalls:0,notice:'Wikidata provider requires an operator-configured, policy-compliant bot User-Agent with a public organizational contact. No upstream request made.'};
  const headers={Accept:'application/json','User-Agent':ua};
  const release=graphReserve(Date.now());
  try{
    const response=await fetcher(sourceUrl,{headers,redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!response.ok){graphSetBackoff(response,Date.now());throw Error(response.status===429?'Wikidata rate limit; Retry-After respected':'Source unavailable');}
    const d=await graphJson(response);
    if(d?.error){if(['maxlag','ratelimited','readonly'].includes(d.error.code)||response.headers?.get('retry-after'))graphSetBackoff(response,Date.now(),true);throw Error('Wikidata API error');}
    if(!d||!d.entities||typeof d.entities!=='object')throw Error('Invalid source response');
    const entities=d.entities;
    const rows=requested.map(r=>{
      let e=null;
      if(x.qids){if(entities[r]?.id===r)e=entities[r];}
      else{
        const matches=Object.entries(entities).filter(([id,v])=>graphQid.test(id)&&v?.id===id&&v?.sitelinks?.[site]?.site===site&&graphTitle(v.sitelinks[site].title)===r);
        if(matches.length===1)e=matches[0][1];
        else if(matches.length>1)return graphMissing(r,x.properties,'ambiguous_identity');
      }
      return graphParseEntity(e,r,x.properties,x.language);
    });
    // Bound returned JSON, not merely upstream traffic. Preserve every requested entity/property
    // and counts; mark omitted statements instead of concealing unavailable evidence.
    const result={...base,configured:true,retrievedAt:new Date().toISOString(),requested:requested.length,returned:rows.filter(e=>e.status==='exact_entity').length,rows,providerCalls:1,
      notice:'Structured Wikidata statements, not authoritative answers. References, ranks and qualifiers are unverified and may conflict or be incomplete. Confirm primary sources and dates before using. No value does not mean false. Non-deprecated statements returned; preferred ranked first. Truncated evidence and missing fields explicitly marked.'};
    for(let size=JSON.stringify(result).length;size>80000;size=JSON.stringify(result).length){
      let largest=null,largestSize=0;
      for(const e of rows)for(const p of e.properties){if(p.statements.length<1)continue;const n=JSON.stringify(p.statements[p.statements.length-1]).length;if(n>largestSize){largestSize=n;largest=p;}}
      if(!largest)break;
      largest.statements.pop();largest.omittedStatements++;largest.truncated=true;if(!largest.statements.length)largest.status='truncated_statement_evidence';
    }
    return result;
  }catch(e){
    return {...base,configured:true,retrievedAt:new Date().toISOString(),requested:requested.length,returned:0,rows:requested.map(r=>graphMissing(r,x.properties,'source_unavailable')),providerCalls:1,notice:graphBackoffUntil>Date.now()?'Wikidata temporarily rate limited; no values inferred, backoff until '+new Date(graphBackoffUntil).toISOString()+'.':'Wikidata source unavailable or bounded response exceeded; no values inferred.'};
  }finally{release();}
}
