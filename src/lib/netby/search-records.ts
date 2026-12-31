import { z } from 'zod'
import { USER_AGENT } from '#/lib/http/user-agent'
import { NetbyError } from './store'
const kinds=['github_repository','crossref_doi','wikipedia_article'] as const
const item=z.object({kind:z.enum(kinds),id:z.string().trim().min(1).max(180)}).strict()
export const publicRecordsInput=z.object({
 records:z.array(item).min(1).max(5),language:z.enum(['en','ru','kk','de','fr','es','tr','ja','zh']).default('en'),
 publicQueryApproved:z.literal(true)
}).strict()
type Input=z.infer<typeof publicRecordsInput>
type RequestItem=z.infer<typeof item>
const safeLink=(v:unknown)=>{try{const u=new URL(String(v));return u.protocol==='https:'&&!u.username&&!u.password?u.href:null}catch{return null}}
const compact=(value:unknown,n=220)=>typeof value==='string'?value.replace(/\s+/g,' ').trim().slice(0,n):null
const stats=(value:unknown)=>Number.isFinite(value)&&typeof value==='number'?value:null
const iso=(value:unknown)=>compact(value,50)
const cache=new Map<string,{expires:number;value:Record<string,unknown>}>()
let start=0,used=0,active=0,hourStart=0,hourUsed=0
function reserve(n:number){const now=Date.now();if(now-start>60_000){start=now;used=0}
 if(now-hourStart>3600000){hourStart=now;hourUsed=0}
 if(used+n>10||active+n>5||hourUsed+n>40)throw new NetbyError('Public record lookup is busy. Try in a minute.')
 used+=n;hourUsed+=n;active+=n;return()=>{active-=n}
}
const normalize=(r:RequestItem)=>{
 if(r.kind==='github_repository'){if(!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(r.id)||r.id.includes('..'))throw new NetbyError('Supply an exact public GitHub owner/repository.')}
 if(r.kind==='crossref_doi'&&!/^10\.\d{4,9}\/[A-Za-z0-9._;()/:+-]{1,160}$/i.test(r.id))throw new NetbyError('Supply an exact DOI.')
 if(r.kind==='wikipedia_article'&&(/^(bearer\s|sk-|whsec_)/i.test(r.id)||/[\u0000-\u001f]/.test(r.id)))throw new NetbyError('Do not send credentials or control characters.')
 return r
}
async function get(fetcher:typeof fetch,url:string){
 const response=await fetcher(url,{headers:{Accept:'application/json','User-Agent':USER_AGENT},redirect:'error',signal:AbortSignal.timeout(4500)})
 if(!response.ok)throw Error('Source unavailable ('+response.status+')')
 const reader=response.body?.getReader();if(!reader)throw Error('Empty source response')
 let n=0;const chunks:Uint8Array[]=[]
 try{for(;;){const{done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>384000){await reader.cancel();throw Error('Source response too large')}chunks.push(value)}}finally{reader.releaseLock()}
 return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}
const publicKey=(r:RequestItem,lang:Input['language'])=>r.kind+':'+lang+':'+(r.kind==='wikipedia_article'?r.id:r.id.toLowerCase())
function doiRecord(r:RequestItem,d:any):Record<string,unknown>{
 if(!d||String(d.DOI).toLowerCase()!==r.id.toLowerCase())throw Error('Exact DOI not returned')
 const authors=(Array.isArray(d.author)?d.author:[]).slice(0,5).map((a:any)=>compact([a.given,a.family].filter(Boolean).join(' '),100))
 return {kind:r.kind,id:r.id,sourceUrl:'https://doi.org/'+encodeURI(r.id),title:compact(d.title?.[0],250),journal:compact(d['container-title']?.[0],160),year:stats(d.published?.['date-parts']?.[0]?.[0]),publisher:compact(d.publisher,160),type:compact(d.type,70),firstAuthor:authors[0]??null,authors}
}
function remember(key:string,data:Record<string,unknown>){
 const value={...data,status:'ok',retrievedAt:new Date().toISOString()}
 if(cache.size>=100)cache.delete(cache.keys().next().value!)
 cache.set(key,{expires:Date.now()+120000,value})
 return {...value,cacheHit:false}
}
async function read(r:RequestItem,lang:Input['language'],fetcher:typeof fetch):Promise<Record<string,unknown>>{
 const key=publicKey(r,lang)
 const hit=cache.get(key)
 if(hit&&hit.expires>Date.now())return {...hit.value,cacheHit:true}
 try{
  let data:Record<string,unknown>
  if(r.kind==='github_repository'){
   const d=await get(fetcher,'https://api.github.com/repos/'+r.id.split('/').map(encodeURIComponent).join('/'))
   if(!d||String(d.full_name).toLowerCase()!==r.id.toLowerCase()||d.private===true)throw Error('Exact public repository not returned')
   data={kind:r.kind,id:r.id,sourceUrl:safeLink(d.html_url),name:compact(d.full_name,180),description:compact(d.description,300),stars:stats(d.stargazers_count),forks:stats(d.forks_count),language:compact(d.language,60),license:compact(d.license?.spdx_id,80),archived:typeof d.archived==='boolean'?d.archived:null,updatedAt:iso(d.updated_at),pushedAt:iso(d.pushed_at)}
  }else if(r.kind==='crossref_doi'){
   const d=(await get(fetcher,'https://api.crossref.org/works/'+encodeURIComponent(r.id)))?.message
   data=doiRecord(r,d)
  }else{
   const d=await get(fetcher,'https://'+lang+'.wikipedia.org/w/api.php?action=query&format=json&redirects=1&prop=info%7Cextracts&inprop=url&exintro=1&explaintext=1&titles='+encodeURIComponent(r.id))
   const p=Object.values(d?.query?.pages??{})[0] as any
   if(!p||p.missing!==undefined||typeof p.title!=='string')throw Error('Article not found')
   data={kind:r.kind,id:r.id,sourceUrl:safeLink(p.fullurl),title:compact(p.title,180),summary:compact(p.extract,480),lastRevision:iso(p.touched)}
  }
  if(!data.sourceUrl)throw Error('Source URL missing')
  return remember(key,data)
 }catch{return{kind:r.kind,id:r.id,status:'unavailable',reason:'Public source unavailable or exact record not found'}}
}
export async function lookupPublicRecords(raw:Input,fetcher:typeof fetch=fetch){
 const x=publicRecordsInput.parse(raw)
 const records=[...new Map(x.records.map(r=>{const p=normalize(r);return [p.kind+':'+(p.kind==='wikipedia_article'?p.id:p.id.toLowerCase()),p]})).values()]
 const release=reserve(records.length)
 try{
  let sourceCalls=0;const counted:typeof fetch=(url,init)=>{sourceCalls++;return fetcher(url,init)}
  const missing=records.filter(r=>r.kind==='crossref_doi'&&(cache.get(publicKey(r,x.language))?.expires??0)<=Date.now())
  const fetched=new Map<string,Record<string,unknown>>()
  if(missing.length>1){
   try{
    const filter=missing.map(r=>'doi:'+r.id).join(',')
    const response=await get(counted,'https://api.crossref.org/works?filter='+encodeURIComponent(filter)+'&rows='+missing.length+'&select=DOI,title,author,published,container-title,publisher,type')
    const byId=new Map((Array.isArray(response?.message?.items)?response.message.items:[]).map((d:any)=>[String(d.DOI).toLowerCase(),d]))
    for(const r of missing){const data=byId.get(r.id.toLowerCase());if(data)fetched.set(publicKey(r,x.language),remember(publicKey(r,x.language),doiRecord(r,data)))}
   }catch{ // no retry cascade on a failed batch, including rate limits
    for(const r of missing)fetched.set(publicKey(r,x.language),{kind:r.kind,id:r.id,status:'unavailable',reason:'Batch source unavailable; retry later'})
   }
  }
  const results=await Promise.all(records.map(r=>fetched.get(publicKey(r,x.language))??read(r,x.language,counted)))
  return {records:results,requested:records.length,returned:results.filter(r=>r.status==='ok').length,sourceCalls,paidProviderCalls:0,cacheTtlSeconds:120,notice:'Record metadata from named public sources, not independently verified conclusions. Missing fields are null; cached observations show their retrieval time.'}
 }finally{release()}
}
