/* A bounded, operator-built public text index. Queries never leave Netby here.
   No user-provided URL fetching or query persistence. This is a pilot, not a
   comprehensive or live web index. */
import { readFileSync, statSync } from 'node:fs'
import { z } from 'zod'
const record=z.object({
 title:z.string().min(1).max(220),url:z.url().refine(s=>{const u=new URL(s);return u.protocol==='https:'&&!u.username&&!u.password}),
 text:z.string().min(1).max(12000),retrievedAt:z.iso.datetime(),license:z.string().min(1).max(160),
}).strict()
export const indexFormat=z.object({version:z.literal(1),documents:z.array(record).max(10000)}).strict()
type Doc=z.infer<typeof record>
const words=(s:string)=>s.toLowerCase().normalize('NFKC').match(/[\p{L}\p{N}]{2,}/gu)??[]
const stop=new Set('the a an and or for to in of is that from with by what how can do does which на в и как что для это по'.split(' '))
const terms=(s:string)=>words(s).filter(w=>!stop.has(w))
type Entry={doc:Doc;tf:Map<string,number>;title:Set<string>;length:number}
export function buildPublicIndex(raw:unknown){
 const data=indexFormat.parse(raw),seen=new Set<string>(),df=new Map<string,number>(),entries:Entry[]=[]
 for(const doc of data.documents){
  if(seen.has(doc.url))continue;seen.add(doc.url)
  const t=terms(doc.title),body=terms(doc.text),tf=new Map<string,number>()
  for(const w of [...body,...t,...t,...t])tf.set(w,(tf.get(w)??0)+1)
  for(const w of tf.keys())df.set(w,(df.get(w)??0)+1)
  entries.push({doc,tf,title:new Set(t),length:body.length+t.length*3})
 }
 const avg=entries.reduce((s,e)=>s+e.length,0)/Math.max(1,entries.length)
 return {count:entries.length,search(query:string,limit:number){
  const q=[...new Set(terms(query))].slice(0,30)
  if(!q.length)return []
  return entries.map(e=>{
   let covered=0,score=0
   for(const w of q){const f=e.tf.get(w)??0;if(!f)continue;covered++;const idf=Math.log(1+(entries.length-(df.get(w)??0)+.5)/((df.get(w)??0)+.5));score+=idf*f*2.2/(f+1.2*(.25+.75*e.length/Math.max(1,avg)))+(e.title.has(w)?idf:0)}
   const passages=e.doc.text.split(/\n+/).map(s=>s.trim()).filter(Boolean)
   const scored=passages.map(text=>({text,score:q.filter(w=>terms(text).includes(w)).length}))
   scored.sort((a,b)=>b.score-a.score)
   return {doc:e.doc,covered,score,excerpt:scored[0]?.text??e.doc.text}
  }).filter(e=>e.covered>=Math.min(q.length,Math.max(1,Math.ceil(q.length*.4)))).sort((a,b)=>b.score-a.score)
  .slice(0,limit).map(({doc,excerpt,covered})=>({title:doc.title,url:doc.url,snippet:excerpt.slice(0,260),date:doc.retrievedAt,license:doc.license,matchedTerms:covered}))
 }}
}
let current:{key:string;index:ReturnType<typeof buildPublicIndex>}|undefined
function load(){
 const file=process.env.NETBY_SEARCH_INDEX_PATH
 if(!file)return undefined
 try{
  const info=statSync(file);if(!info.isFile()||info.size>32*1024*1024)return undefined
  const key=file+':'+info.mtimeMs+':'+info.size
  if(current?.key!==key)current={key,index:buildPublicIndex(JSON.parse(readFileSync(file,'utf8')))}
  return current.index
 }catch{return undefined}
}
export function ownIndexStatus(){let index=load();return {configured:!!index?.count,documents:index?.count??0,scope:'operator-reviewed public text snapshots; not the full live web'}}
export function ownIndexSearch(query:string,limit:number){return load()?.search(query,limit)??[]}
