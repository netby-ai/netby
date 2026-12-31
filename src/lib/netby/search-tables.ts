import {z} from 'zod'
import {USER_AGENT} from '#/lib/http/user-agent'
import {NetbyError} from './store'
export const publicTableInput=z.object({
 source:z.literal('world_bank_wdi'),countries:z.array(z.string().regex(/^[A-Z]{3}$/)).min(1).max(12),
 indicators:z.array(z.string().regex(/^[A-Z][A-Z0-9.]{2,39}$/)).min(1).max(5),
 fromYear:z.number().int().min(1960).max(2100),toYear:z.number().int().min(1960).max(2100),
 publicQueryApproved:z.literal(true)
}).strict().refine(x=>x.toYear>=x.fromYear&&x.countries.length*x.indicators.length*(x.toYear-x.fromYear+1)<=120,{message:'Maximum 120 country/indicator/year cells'})
type Input=z.infer<typeof publicTableInput>
let minute=0,used=0,active=0
export async function publicTable(raw:Input,fetcher:typeof fetch=fetch){
 const x=publicTableInput.parse(raw),countries=[...new Set(x.countries)],indicators=[...new Set(x.indicators)]
 const expected=countries.length*indicators.length*(x.toYear-x.fromYear+1)
 const now=Date.now();if(now-minute>60000){minute=now;used=0}
 if(used>=8||active>=2)throw new NetbyError('Public table pilot busy; retry later')
 used++;active++
 const url='https://api.worldbank.org/v2/country/'+countries.join(';')+'/indicator/'+indicators.join(';')+'?source=2&date='+x.fromYear+':'+x.toYear+'&format=json&per_page=120'
 try{
  const r=await fetcher(url,{headers:{Accept:'application/json','User-Agent':USER_AGENT},redirect:'error',signal:AbortSignal.timeout(6000)})
  if(!r.ok)throw Error('Source unavailable')
  const reader=r.body?.getReader();if(!reader)throw Error('Empty response');let bytes=0;const parts:Uint8Array[]=[]
  try{for(;;){const{done,value}=await reader.read();if(done)break;bytes+=value.byteLength;if(bytes>512000){await reader.cancel();throw Error('Source response too large')}parts.push(value)}}finally{reader.releaseLock()}
  const raw=JSON.parse(Buffer.concat(parts).toString('utf8')),items=Array.isArray(raw?.[1])?raw[1]:[],map=new Map<string,{country:string;indicator:string;year:number;value:number|null;name:string|null;indicatorName:string|null;unit:string|null}>()
  for(const row of items){
   const c=String(row.countryiso3code),i=String(row.indicator?.id),y=Number(row.date)
   if(!countries.includes(c)||!indicators.includes(i)||!Number.isInteger(y)||y<x.fromYear||y>x.toYear)continue
   map.set(c+'|'+i+'|'+y,{country:c,indicator:i,year:y,value:typeof row.value==='number'&&Number.isFinite(row.value)?row.value:null,name:typeof row.country?.value==='string'?row.country.value.slice(0,100):null,indicatorName:typeof row.indicator?.value==='string'?row.indicator.value.slice(0,160):null,unit:typeof row.unit==='string'&&row.unit?row.unit.slice(0,80):null})
  }
  const rows=[]
  for(const country of countries)for(const indicator of indicators)for(let year=x.fromYear;year<=x.toYear;year++)rows.push(map.get(country+'|'+indicator+'|'+year)??{country,indicator,year,value:null,name:null,indicatorName:null,unit:null})
  return {source:'World Bank WDI',sourceUrl:url,retrievedAt:new Date().toISOString(),sourceUpdatedAt:typeof raw?.[0]?.lastupdated==='string'?raw[0].lastupdated:null,attribution:'The World Bank: World Development Indicators (WDI); underlying data providers per indicator metadata.',termsUrl:'https://data.worldbank.org/summary-terms-of-use',indicatorUrls:indicators.map(id=>({id,url:'https://data.worldbank.org/indicator/'+id})),expected,returned:rows.filter(r=>r.value!==null).length,rows,providerCalls:1,paidProviderCalls:0,notice:'Historical indicator observations, not live market values. Null means unavailable, not zero. Check indicator definitions and attribution.'}
 }catch{return {source:'World Bank WDI',sourceUrl:url,expected,returned:0,rows:[],providerCalls:1,paidProviderCalls:0,notice:'Source unavailable; no values inferred.'}}finally{active--}
}
