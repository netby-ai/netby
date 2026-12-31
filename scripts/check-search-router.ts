import assert from 'node:assert/strict'
import vm from 'node:vm'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'
process.env.NETBY_SEARCH_HTTP='1'
const original=globalThis.fetch
globalThis.fetch=async()=>{throw Error('Route should not call external sources')}
const route=(other:unknown)=>handleSearchGateway(new Request('https://netby.ai/api/search/route',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:'Find current price and availability of Seiko in Almaty',publicQueryApproved:true,...other as object})}))
try{
 const d=await(await route({availableTools:[{kind:'native_web_search',available:true,authorization:'included',costPerCallUsd:0}]}))!.json()
 assert.equal(d.intent,'commerce');assert.equal(d.steps[0].kind,'native_web_search');assert.equal(d.providerCallsMade,0);assert.equal(d.netbySearchProviderChargesUsd,0)
 const r=await(await route({availableTools:[{kind:'authorized_search_api',available:true,authorization:'unknown',costPerCallUsd:.001}]}))!.json()
 assert.equal(r.steps[0].kind,'no_available_search_tool')
 const b=await(await route({budgetUsd:0,availableTools:[{kind:'authorized_search_api',available:true,authorization:'preauthorized',costPerCallUsd:.005}]}))!.json()
 assert.equal(b.steps[0].kind,'no_available_search_tool')
 const mockTools=[{kind:'native_web_search',available:true,authorization:'included',costPerCallUsd:.002,estimatedLatencyMs:2500},{kind:'authorized_search_api',available:true,authorization:'preauthorized',costPerCallUsd:.001,estimatedLatencyMs:1500}]
 const fast=await(await route({availableTools:mockTools,budgetUsd:.001,optimization:'cost',format:'detailed'}))!.json()
 assert.equal(fast.steps[0].kind,'authorized_search_api');assert.equal(fast.steps.length,1)
 const slow=await(await route({availableTools:[...mockTools,{kind:'browser',available:true,authorization:'included',costPerCallUsd:0,estimatedLatencyMs:800}],optimization:'speed'}))!.json()
 assert.equal(slow.steps[0].kind,'browser')
 assert.equal((await route({publicQueryApproved:false}))?.status,400)
 const batch=await(await route({query:'Identify five unusual startups funded by Y Combinator',targetCount:5,availableTools:[{kind:'native_web_search',available:true,authorization:'included',batchLimit:4}]}))!.json()
 assert.equal(batch.bundle.profile,'official_portfolio');assert.equal(batch.bundle.targetCount,5);assert.ok(batch.bundle.queryBatch[0].q.startsWith('site:ycombinator.com'));assert.equal(batch.bundle.queryBatch.length,2);assert.equal(batch.steps[0].batchRef,'bundle.queryBatch');assert.ok(batch.bundle.requiredEvidenceFields.includes('official acceptance or investment evidence'))
 const capped=await(await route({query:'Find 5 papers',budgetUsd:0,availableTools:[{kind:'native_web_search',available:true,authorization:'included',batchLimit:4,costPerCallUsd:0}]}))!.json()
 assert.equal(capped.bundle.queryBatch.length,1)
 const longQuery='What is the official total result of a completed public science project? '+('Return precise dates and values, cite the original document, verify the units, and do not claim a result if the main source is unavailable. '.repeat(4))
 const long=await(await route({query:longQuery,availableTools:[{kind:'native_web_search',available:true,authorization:'included',batchLimit:4}]}))!.json()
 assert.ok(long.bundle.requirements.length>=1);assert.ok(long.bundle.queryBatch[0].q.length<=420)
 const docs=await(await handleSearchGateway(new Request('https://netby.ai/search/agent.json')))!.json()
 assert.equal(docs.tools.find((t:any)=>t.name==='plan_search_route').externalProviderCalls,0)
 const html=await(await handleSearchGateway(new Request('https://netby.ai/search')))!.text()
 const source=html.match(/<script>([\s\S]*?)<\/script>/)?.[1]
 assert.ok(source)
 const registered:any[]=[];const noop={}
 vm.runInNewContext(source!,{document:{getElementById:()=>noop,modelContext:{registerTool:(def:any)=>{registered.push(def)}}},navigator:{},Promise,URL,fetch:async()=>Response.json({mode:'route_only'})})
 await Promise.resolve();await Promise.resolve();assert.equal(registered.length,2);assert.equal((await registered[0].execute({query:'Test',publicQueryApproved:true})).mode,'route_only')
}finally{globalThis.fetch=original;delete process.env.NETBY_SEARCH_HTTP}
console.log('Agent-owned search routing passed: no network, no forced tools, no unauthorised spend.')
