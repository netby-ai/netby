import { z } from 'zod'
import { USER_AGENT } from '#/lib/http/user-agent'
import { NetbyError } from './store'
const kinds=['github_repository','crossref_doi','wikipedia_article'] as const
const languages=['en','ru','kk','de','fr','es','tr','ja','zh'] as const
const languageSchema=z.enum(languages)
const item=z.object({kind:z.enum(kinds),id:z.string().trim().min(1).max(180),language:languageSchema.optional()}).strict()
export const publicRecordsInput=z.object({
 records:z.array(item).min(1).max(5),language:languageSchema.default('en'),
 publicQueryApproved:z.literal(true)
}).strict()
type Input=z.infer<typeof publicRecordsInput>
type RequestItem=z.infer<typeof item>
const safeLink=(v:unknown)=>{try{const u=new URL(String(v));return u.protocol==='https:'&&!u.username&&!u.password?u.href:null}catch{return null}}
const compact=(value:unknown,n=220)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,n)||null:null
const stats=(value:unknown)=>Number.isFinite(value)&&typeof value==='number'?value:null
const iso=(value:unknown)=>compact(value,50)
const cache=new Map<string,{expires:number;value:Record<string,unknown>}>()
let start=0,used=0,active=0,hourStart=0,hourUsed=0
function reserve(n:number){const now=Date.now();if(now-start>60_000){start=now;used=0}
 if(now-hourStart>3600000){hourStart=now;hourUsed=0}
 if(used+n>10||active+n>5||hourUsed+n>40)throw new NetbyError('Public record lookup is busy. Try in a minute.')
 used+=n;hourUsed+=n;active+=n;return()=>{active-=n}
}
const githubId=/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/
const doiId=/^10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{1,160}$/i
const wikiTitleValid=(t:string)=>t.length>0&&t.length<=180&&!/^(?:bearer\s|sk-|whsec_)/i.test(t)&&!/[\u0000-\u001f\u007f|#?]/.test(t)&&!/^https?:/i.test(t)
const wikiTitle=(t:string)=>t.normalize('NFC').replace(/_/g,' ').replace(/ +/g,' ').trim()
const normalize=(r:RequestItem)=>{
 if(r.kind==='github_repository'&&(!githubId.test(r.id)||r.id.includes('..')))throw new NetbyError('Supply an exact public GitHub owner/repository.')
 if(r.kind==='crossref_doi'&&!doiId.test(r.id))throw new NetbyError('Supply an exact DOI.')
 if(r.kind==='wikipedia_article'&&!wikiTitleValid(wikiTitle(r.id)))throw new NetbyError('Supply an exact public Wikipedia title, not a URL, list, or credential.')
 if(r.kind!=='wikipedia_article'&&r.language!==undefined)throw new NetbyError('Per-record language applies only to Wikipedia.')
 return r.kind==='wikipedia_article'?{...r,id:wikiTitle(r.id)}:r
}
const recordLanguage=(r:RequestItem,lang:Input['language'])=>r.language??lang
const publicKey=(r:RequestItem,lang:Input['language'])=>r.kind+':'+(r.kind==='wikipedia_article'?recordLanguage(r,lang)+':'+wikiTitle(r.id):r.id.toLowerCase())

// Accept only known public identifier hosts and exact resource paths. Link text
// or path substrings on another domain must not turn into provider requests.
export function extractPublicRecordIds(q:string,language:Input['language']){
 const candidates:Array<{at:number;record:RequestItem}>=[]
 const gaps:string[]=[],explicitDois=new Set<string>(),bareDoiAlternatives=new Map<string,string>()
 const add=(at:number,record:RequestItem)=>candidates.push({at,record})
 const urls=[...q.matchAll(/(?:https?:\/\/[^\s<>"'`]+|(?<![\w./@:-])(?:github\.com|doi\.org|[a-z]{2,12}\.wikipedia\.org)\/[^\s<>"'`]+)/gi)]
 for(const m of urls){
  let token=m[0]
  // A DOI URL's path is literal, including a final period. Strip only a
  // Markdown link's enclosing parenthesis, then apply prose heuristics to
  // non-DOI links. A bare DOI's alternative is considered separately below.
  if(q.slice(0,m.index).endsWith('](')&&token.endsWith(')'))token=token.slice(0,-1)
  try{
   let u=new URL(/^https?:/i.test(token)?token:'https://'+token)
   if(u.hostname!=='doi.org'){
    token=token.replace(/[.,;!\]]+$/,'')
    while(token.endsWith(')')&&(token.match(/\)/g)?.length??0)>(token.match(/\(/g)?.length??0))token=token.slice(0,-1)
    u=new URL(/^https?:/i.test(token)?token:'https://'+token)
   }
   const l=languages.find(t=>u.hostname===t+'.wikipedia.org')
   const known=u.hostname==='github.com'||u.hostname==='doi.org'||u.hostname.endsWith('.wikipedia.org')
   if(!known)continue
   if(u.protocol!=='https:'||u.username||u.password||u.port){gaps.push('A known-source link was not an exact public HTTPS identifier.');continue}
   if(u.hostname==='github.com'){
    const id=u.pathname.replace(/^\//,'').replace(/\/$/,'').replace(/\.git$/i,'')
    if(githubId.test(id)&&!id.includes('..'))add(m.index!,{kind:'github_repository',id})
    else gaps.push('A GitHub link did not identify an exact public repository.')
   }else if(u.hostname==='doi.org'){
    const id=decodeURIComponent(u.pathname.slice(1))
    if(doiId.test(id)){add(m.index!,{kind:'crossref_doi',id});explicitDois.add(id.toLowerCase())}
    else gaps.push('A DOI link did not contain an exact supported DOI.')
   }else{
    const id=u.pathname.startsWith('/wiki/')?wikiTitle(decodeURIComponent(u.pathname.slice(6))):''
    // Historical or section-specific links need caller verification; this
    // adapter only retrieves current article metadata, not selected revisions.
    if(l&&wikiTitleValid(id)&&!u.search&&!u.hash)add(m.index!,{kind:'wikipedia_article',id,language:l})
    else gaps.push('A Wikipedia link used an unsupported language, path, revision, section or title.')
   }
  }catch{gaps.push('A source link could not be parsed safely.')}
 }
 // DOI syntax outside URLs. Never reinterpret an arbitrary URL's path as a DOI.
 for(const m of q.matchAll(/(?<![\w/])10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{1,160}/gi)){
  const at=m.index!
  if(urls.some(u=>at>=u.index!&&at<u.index!+u[0].length))continue
  const id=m[0]
  if(!doiId.test(id))continue
  add(at,{kind:'crossref_doi',id})
  let alternate=id.replace(/[.;:]+$/,'')
  while(alternate.endsWith(')')&&(alternate.match(/\)/g)?.length??0)>(alternate.match(/\(/g)?.length??0))alternate=alternate.slice(0,-1)
  if(alternate!==id&&doiId.test(alternate))bareDoiAlternatives.set(id.toLowerCase(),alternate)
 }
 for(const exact of explicitDois)bareDoiAlternatives.delete(exact)
 candidates.sort((a,b)=>a.at-b.at)
 const records=[...new Map(candidates.map(({record:r})=>[publicKey(r,language),r])).values()]
 return {records,gaps:[...new Set(gaps)],bareDoiAlternatives}
}
async function get(fetcher:typeof fetch,url:string){
 const response=await fetcher(url,{headers:{Accept:'application/json','User-Agent':USER_AGENT},redirect:'error',signal:AbortSignal.timeout(4500)})
 if(!response.ok)throw Error('Source unavailable ('+response.status+')')
 const reader=response.body?.getReader();if(!reader)throw Error('Empty source response')
 let n=0;const chunks:Uint8Array[]=[]
 try{for(;;){const{done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>384000){await reader.cancel();throw Error('Source response too large')}chunks.push(value)}}finally{reader.releaseLock()}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
function doiRecord(r:RequestItem,d:any):Record<string,unknown>{
 if(!d||String(d.DOI).toLowerCase()!==r.id.toLowerCase())throw Error('Exact DOI not returned')
 const authors=(Array.isArray(d.author)?d.author:[]).slice(0,5).map((a:any)=>compact([a.given,a.family].filter(Boolean).join(' '),100))
 return {kind:r.kind,id:r.id,sourceUrl:'https://doi.org/'+encodeURI(r.id),title:compact(d.title?.[0],250),journal:compact(d['container-title']?.[0],160),year:stats(d.published?.['date-parts']?.[0]?.[0]),publisher:compact(d.publisher,160),type:compact(d.type,70),firstAuthor:authors[0]??null,authors}
}
function remember(key:string,data:Record<string,unknown>){
 const missingFields=Object.entries(data).filter(([,v])=>v===null||Array.isArray(v)&&v.length===0).map(([k])=>k)
 const value={...data,missingFields,status:'ok',retrievedAt:new Date().toISOString()}
 if(cache.size>=100)cache.delete(cache.keys().next().value!)
 cache.set(key,{expires:Date.now()+120000,value})
 return {...value,cacheHit:false}
}
const unavailable=(r:RequestItem,reason='Public source unavailable or exact record not found'):Record<string,unknown>=>({kind:r.kind,id:r.id,...(r.language?{language:r.language}:{}),status:'unavailable',reason})
async function read(r:RequestItem,lang:Input['language'],fetcher:typeof fetch):Promise<Record<string,unknown>>{
 const key=publicKey(r,lang)
 try{
  let data:Record<string,unknown>
  if(r.kind==='github_repository'){
   const d=await get(fetcher,'https://api.github.com/repos/'+r.id.split('/').map(encodeURIComponent).join('/'))
   const link=safeLink(d?.html_url)
   if(!d||String(d.full_name).toLowerCase()!==r.id.toLowerCase()||d.private!==false||!link||new URL(link).hostname!=='github.com'||new URL(link).pathname.toLowerCase()!=='/'+r.id.toLowerCase())throw Error('Exact public repository not returned')
   data={kind:r.kind,id:r.id,sourceUrl:link,name:compact(d.full_name,180),description:compact(d.description,300),stars:stats(d.stargazers_count),forks:stats(d.forks_count),language:compact(d.language,60),license:compact(d.license?.spdx_id,80),archived:typeof d.archived==='boolean'?d.archived:null,updatedAt:iso(d.updated_at),pushedAt:iso(d.pushed_at)}
  }else if(r.kind==='crossref_doi'){
   const d=(await get(fetcher,'https://api.crossref.org/works/'+encodeURIComponent(r.id)))?.message
   data=doiRecord(r,d)
  }else throw Error('Wikipedia is handled by batch')
  return remember(key,data)
 }catch(e){return unavailable(r,r.kind==='crossref_doi'&&e instanceof Error&&['Source unavailable (404)','Exact DOI not returned'].includes(e.message)?'Exact DOI not found':undefined)}
}

async function wikipediaBatch(records:RequestItem[],lang:Input['language'],fetcher:typeof fetch){
 try{
  const params=new URLSearchParams({action:'query',format:'json',formatversion:'2',redirects:'1',prop:'info|extracts|revisions',rvprop:'ids|timestamp',inprop:'url',exintro:'1',explaintext:'1',exchars:'480',exlimit:String(records.length),titles:records.map(r=>r.id).join('|')})
  const d=await get(fetcher,'https://'+lang+'.wikipedia.org/w/api.php?'+params.toString())
  const q=d?.query??{}
  const aliases=new Map<string,string>()
  for(const a of [...(Array.isArray(q.normalized)?q.normalized:[]),...(Array.isArray(q.redirects)?q.redirects:[])]){
   if(typeof a?.from==='string'&&typeof a?.to==='string')aliases.set(wikiTitle(a.from),wikiTitle(a.to))
  }
  const pages=new Map((Array.isArray(q.pages)?q.pages:[]).filter((p:any)=>typeof p?.title==='string').map((p:any)=>[wikiTitle(p.title),p] as const))
  return records.map(r=>{
   let title=wikiTitle(r.id);const seen=new Set<string>()
   while(aliases.has(title)&&!seen.has(title)){seen.add(title);title=aliases.get(title)!}
   const p=pages.get(title) as any
   const link=safeLink(p?.fullurl)
   if(seen.has(title)||!p||p.missing!==undefined||p.invalid!==undefined||p.ns!==0||!link||new URL(link).hostname!==lang+'.wikipedia.org'||!new URL(link).pathname.startsWith('/wiki/'))return unavailable({...r,language:lang})
   // Validate page identity against the requested title, explicit API aliases
   // and canonical URL. Never assign the first page to a different identifier.
   try{if(wikiTitle(decodeURIComponent(new URL(link).pathname.slice(6)))!==title)return unavailable({...r,language:lang})}catch{return unavailable({...r,language:lang})}
   return remember(publicKey(r,lang),{kind:r.kind,id:r.id,language:lang,sourceUrl:link,title:compact(p.title,180),summary:compact(p.extract,480),lastRevision:iso(p.revisions?.[0]?.timestamp),revisionId:stats(p.revisions?.[0]?.revid),lastTouched:iso(p.touched),attribution:'Wikipedia contributors; sourceUrl links to article and its history.',summaryLicense:'Wikipedia contributor text: CC BY-SA 4.0; check article-specific imported or third-party material.',summaryLicenseUrl:'https://creativecommons.org/licenses/by-sa/4.0/',termsUrl:'https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use',excerptChanges:'Lead excerpt, whitespace normalized and truncated.'})
  })
 }catch{return records.map(r=>unavailable({...r,language:lang},'Batch source unavailable; retry later'))}
}
async function doiBatch(records:RequestItem[],lang:Input['language'],fetcher:typeof fetch){
 if(records.length===1)return [await read(records[0]!,lang,fetcher)]
 try{
  const filter=records.map(r=>'doi:'+r.id).join(',')
  const response=await get(fetcher,'https://api.crossref.org/works?filter='+encodeURIComponent(filter)+'&rows='+records.length+'&select=DOI,title,author,published,container-title,publisher,type')
  if(!Array.isArray(response?.message?.items))throw Error('Malformed batch')
  const byId=new Map(response.message.items.map((d:any)=>[String(d.DOI).toLowerCase(),d]))
  return records.map(r=>{const data=byId.get(r.id.toLowerCase());return data?remember(publicKey(r,lang),doiRecord(r,data)):unavailable(r,'Exact DOI not found')})
 }catch{return records.map(r=>unavailable(r,'Batch source unavailable; retry later'))}
}
export async function lookupPublicRecords(raw:Input,fetcher:typeof fetch=fetch){
 const x=publicRecordsInput.parse(raw)
 const records=[...new Map(x.records.map(r=>{const p=normalize(r);return [publicKey(p,x.language),p]})).values()]
 const release=reserve(records.length)
 try{
  let sourceCalls=0;const counted:typeof fetch=(url,init)=>{sourceCalls++;return fetcher(url,init)}
  const fetched=new Map<string,Record<string,unknown>>()
  const missing=records.filter(r=>{const k=publicKey(r,x.language),hit=cache.get(k);if(hit&&hit.expires>Date.now()){fetched.set(k,{...hit.value,cacheHit:true});return false}return true})
  const dois=missing.filter(r=>r.kind==='crossref_doi')
  const wikis=new Map<Input['language'],RequestItem[]>()
  for(const r of missing.filter(r=>r.kind==='wikipedia_article')){const l=recordLanguage(r,x.language);wikis.set(l,[...(wikis.get(l)??[]),r])}
  const jobs:Promise<Record<string,unknown>[]>[]=[]
  if(dois.length)jobs.push(doiBatch(dois,x.language,counted))
  for(const [l,rs] of wikis)jobs.push(wikipediaBatch(rs,l,counted))
  for(const r of missing.filter(r=>r.kind==='github_repository'))jobs.push(read(r,x.language,counted).then(v=>[v]))
  const jobResults=await Promise.all(jobs)
  for(const entries of jobResults)for(const r of entries){
   const id=r.id as string,kind=r.kind as RequestItem['kind'],language=kind==='wikipedia_article'?r.language as Input['language']:undefined
   fetched.set(publicKey({kind,id,language},x.language),r)
  }
  const results=records.map(r=>fetched.get(publicKey(r,x.language))??unavailable(r))
  return {records:results,requested:records.length,returned:results.filter(r=>r.status==='ok').length,sourceCalls,paidProviderCalls:0,cacheTtlSeconds:120,notice:'Record metadata from named public sources, not independently verified conclusions. Missing fields are null or listed; cached observations show retrieval time. Wikipedia lastTouched is not an edit timestamp.'}
 }finally{release()}
}

// Resolve exact bare identifiers first. A trailing prose delimiter is not
// silently removed: try the alternate only after a definite exact-record miss,
// and retain an explicit audit trail. No retry cascade after provider failure.
export async function lookupExtractedRecords(records:RequestItem[],lang:Input['language'],bareDoiAlternatives:Map<string,string>){
 const first=await lookupPublicRecords(publicRecordsInput.parse({records,language:lang,publicQueryApproved:true}))
 const needs=first.records.filter(r=>r.kind==='crossref_doi'&&r.status==='unavailable'&&r.reason==='Exact DOI not found'&&bareDoiAlternatives.has(String(r.id).toLowerCase()))
 const alternatives=[...new Map(needs.map(r=>{const id=bareDoiAlternatives.get(String(r.id).toLowerCase())!;return [id.toLowerCase(),{kind:'crossref_doi' as const,id}]})).values()]
 let extraCalls=0
 const altResults=new Map<string,Record<string,unknown>>()
 for(const r of first.records)if(r.kind==='crossref_doi'&&r.status==='ok')altResults.set(String(r.id).toLowerCase(),r)
 const stillMissing=alternatives.filter(r=>!altResults.has(r.id.toLowerCase()))
 if(stillMissing.length)try{
  const extra=await lookupPublicRecords(publicRecordsInput.parse({records:stillMissing,language:lang,publicQueryApproved:true}))
  extraCalls=extra.sourceCalls
  for(const r of extra.records)altResults.set(String(r.id).toLowerCase(),r)
 }catch{ /* quota or other local pre-fetch blocker; keep exact result */ }
 const combined=first.records.map(r=>{
  const alternate=r.kind==='crossref_doi'?bareDoiAlternatives.get(String(r.id).toLowerCase()):undefined
  if(!alternate)return r
  if(r.status==='ok')return {...r,inputInterpretation:'Bare DOI ended in ambiguous punctuation; exact identifier retained.'}
  if(r.reason!=='Exact DOI not found')return {...r,inputInterpretation:'Bare DOI ended in ambiguous punctuation; provider unavailable, no alternate attempted.'}
  const a=altResults.get(alternate.toLowerCase())
  return a?.status==='ok'?{...a,requestedId:r.id,inputInterpretation:'Exact bare DOI was not found; terminal-punctuation alternative returned, verify this is the intended record.'}:{...r,alternativeId:alternate,alternativeStatus:a?.status??'not_attempted',inputInterpretation:'Exact bare DOI was not found; no verified alternative record.'}
 })
 return {...first,records:combined,returned:combined.filter(r=>r.status==='ok').length,sourceCalls:first.sourceCalls+extraCalls}
}
