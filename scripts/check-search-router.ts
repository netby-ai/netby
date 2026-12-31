import assert from 'node:assert/strict'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'
process.env.NETBY_SEARCH_HTTP='1'
const original=globalThis.fetch
globalThis.fetch=async()=>{throw Error('Route should not call external sources')}
const route=(other:unknown)=>handleSearchGateway(new Request('https://netby.ai/api/search/route',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:'Find Seiko prices in Almaty',publicQueryApproved:true,...other as object})}))
try{
 const d=await(await route({availableTools:[{kind:'native_web_search',available:true,authorization:'included',costPerCallUsd:0}]}))!.json()
 assert.equal(d.steps[0].kind,'native_web_search');assert.equal(d.providerCallsMade,0);assert.equal(d.netbySearchProviderChargesUsd,0)
 const r=await(await route({availableTools:[{kind:'authorized_search_api',available:true,authorization:'unknown',costPerCallUsd:.001}]}))!.json()
 assert.equal(r.steps[0].kind,'no_available_search_tool')
 const b=await(await route({budgetUsd:0,availableTools:[{kind:'authorized_search_api',available:true,authorization:'preauthorized',costPerCallUsd:.005}]}))!.json()
 assert.equal(b.steps[0].kind,'no_available_search_tool')
 assert.equal((await route({publicQueryApproved:false}))?.status,400)
}finally{globalThis.fetch=original;delete process.env.NETBY_SEARCH_HTTP}
console.log('Agent-owned search routing passed: no network, no forced tools, no unauthorised spend.')
