import assert from 'node:assert/strict'
import {publicTable,publicTableInput} from '../src/lib/netby/search-tables'
let calls=0
const fake:typeof fetch=async input=>{calls++;const u=new URL(String(input));assert.equal(u.hostname,'api.worldbank.org');assert.equal(u.pathname,'/v2/country/KAZ;UZB/indicator/SP.POP.TOTL;NY.GDP.MKTP.CD');return Response.json([{lastupdated:'2026-12-01'},[{countryiso3code:'KAZ',indicator:{id:'SP.POP.TOTL',value:'Population'},date:'2025',value:20,name:'Kazakhstan'}]])}
const ans=await publicTable(publicTableInput.parse({source:'world_bank_wdi',countries:['KAZ','UZB'],indicators:['SP.POP.TOTL','NY.GDP.MKTP.CD'],fromYear:2025,toYear:2025,publicQueryApproved:true}),fake)
assert.equal(calls,1);assert.equal(ans.expected,4);assert.equal(ans.returned,1);assert.equal(ans.rows?.filter(r=>r.value===null).length,3);assert.equal(ans.paidProviderCalls,0)
assert.equal(publicTableInput.safeParse({source:'world_bank_wdi',countries:['KAZ'],indicators:['SP.POP.TOTL'],fromYear:2026,toYear:2025,publicQueryApproved:true}).success,false)
console.log('World Bank unified table: one trusted API call, explicit missing cells.')
