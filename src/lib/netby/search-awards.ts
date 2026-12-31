import {z} from 'zod'
import {USER_AGENT} from '#/lib/http/user-agent'
import {NetbyError} from './store'
const categories=['chemistry','physics','medicine','literature','peace','economics'] as const
const codes={chemistry:'che',physics:'phy',medicine:'med',literature:'lit',peace:'pea',economics:'eco'} as const
const labels={chemistry:'Chemistry',physics:'Physics',medicine:'Physiology or Medicine',literature:'Literature',peace:'Peace',economics:'Economic Sciences'}
export const awardInput=z.object({fromYear:z.number().int().min(1901).max(2100),toYear:z.number().int().min(1901).max(2100),category:z.enum(categories).optional(),publicQueryApproved:z.literal(true)}).strict().refine(x=>x.toYear>=x.fromYear&&x.toYear-x.fromYear<=4,{message:'Maximum five award years'})
type Input=z.infer<typeof awardInput>
let minute=0,used=0,active=0
const val=(x:unknown,n=280)=>typeof x==='string'?x.replace(/\s+/g,' ').trim().slice(0,n):null
export async function getAwards(raw:Input,fetcher:typeof fetch=fetch){
 const x=awardInput.parse(raw),now=Date.now();if(now-minute>60000){minute=now;used=0}if(used>=8||active>=2)throw new NetbyError('Public award lookup is busy')
 used++;active++
 const q=new URLSearchParams({nobelPrizeYear:String(x.fromYear),yearTo:String(x.toYear),limit:String((x.toYear-x.fromYear+1)*6)})
 if(x.category)q.set('nobelPrizeCategory',codes[x.category])
 const sourceUrl='https://api.nobelprize.org/2.1/nobelPrizes?'+q.toString()
 try{
  const r=await fetcher(sourceUrl,{headers:{Accept:'application/json','User-Agent':USER_AGENT},redirect:'error',signal:AbortSignal.timeout(4500)})
  if(!r.ok)throw Error('Source unavailable')
  const rd=r.body?.getReader();if(!rd)throw Error('Empty response');let n=0;const parts:Uint8Array[]=[]
  try{for(;;){const{done,value}=await rd.read();if(done)break;n+=value.byteLength;if(n>384000){await rd.cancel();throw Error('Response too large')}parts.push(value)}}finally{rd.releaseLock()}
  const d=JSON.parse(Buffer.concat(parts).toString('utf8'))
  const items=(Array.isArray(d?.nobelPrizes)?d.nobelPrizes:[]).filter((p:any)=>Number(p.awardYear)>=x.fromYear&&Number(p.awardYear)<=x.toYear&&(!x.category||p.category?.en===labels[x.category])).map((p:any)=>({
   year:Number(p.awardYear),category:val(p.category?.en,80),announcementDate:val(p.dateAwarded,40),prizeAmountSek:typeof p.prizeAmount==='number'&&Number.isFinite(p.prizeAmount)?p.prizeAmount:null,
   laureates:(Array.isArray(p.laureates)?p.laureates:[]).slice(0,3).map((l:any)=>({name:val(l.knownName?.en??l.orgName?.en,160),share:val(l.portion,20),motivation:val(l.motivation?.en,300)})),
   sourceUrl:(Array.isArray(p.links)?p.links:[]).map((l:any)=>l.href).find((u:unknown)=>typeof u==='string'&&/^https:\/\/api\.nobelprize\.org\//.test(u))??sourceUrl
  }))
  return {source:'Nobel Prize Outreach open data API',sourceUrl,attribution:'Nobel Prize Outreach, open data',retrievedAt:new Date().toISOString(),records:items,returned:items.length,providerCalls:1,paidProviderCalls:0,note:'Award metadata, not the original press release. For an exact announcement URL or primary press-release citation, verify the corresponding official announcement separately.'}
 }catch{return{source:'Nobel Prize Outreach open data API',sourceUrl,records:[],returned:0,providerCalls:1,paidProviderCalls:0,note:'Official API unavailable; no award data inferred.'}}finally{active--}
}
