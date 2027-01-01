import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { handleSearchGateway } from '../src/lib/netby/search-gateway'
const path='/search/client-v1.0.0.mjs'
const req=(p:string)=>new Request('https://netby.ai'+p)
delete process.env.NETBY_SEARCH_HTTP
assert.equal(await handleSearchGateway(req(path)),null)
process.env.NETBY_SEARCH_HTTP='1'
const response=(await handleSearchGateway(req(path)))!
assert.ok(response.ok)
assert.match(response.headers.get('Cache-Control')!,/immutable/)
assert.equal(response.headers.get('Access-Control-Allow-Origin'),'*')
assert.equal(response.headers.has('Set-Cookie'),false)
assert.equal(response.headers.get('Content-Type'),'text/javascript; charset=utf-8')
const source=await response.text()
assert.equal(source,await readFile(new URL('../sdk/netby-search-v1.mjs',import.meta.url),'utf8'))
const integrity='sha256-'+createHash('sha256').update(source).digest('base64')
const manifest=await (await handleSearchGateway(req('/search/agent.json')))!.json()
assert.equal(manifest.localSdk.integrity,integrity)
assert.equal(manifest.localSdk.module,path)
assert.equal(manifest.localSdk.networkPlanningCalls,0)
const caps=await (await handleSearchGateway(req('/search/capabilities.json')))!.json()
assert.equal(caps.localSdk.integrity,integrity)
const orig=globalThis.fetch
let outgoing=0
globalThis.fetch=async()=>{outgoing++;throw Error('SDK must not fetch')}
try{
 const {planSearch,executeSearch}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
 const native={authorization:'included',batchLimit:4}
 const direct={authorization:'included'}
 const task='Compare Red Cedar vs Blue Spruce on seed provenance; include both official first-party URLs, no guesses.'
 let called=0,active=false
 const promise=executeSearch(task,{native,searchBatch:(p:any)=>{called++;active=true;assert.equal(p.task,task);assert.equal(p.queries.length,2);assert.ok(p.queries.every((q:string)=>q.includes(task)));return {hits:[]}}})
 assert.equal(active,true,'native callback runs synchronously before promise yields')
 const r=await promise
 assert.equal(r.calls.native,1); assert.equal(r.calls.planning,0); assert.equal(r.calls.direct,0);assert.equal(called,1)
 assert.equal(r.status,'evidence_unverified')
 const exact='Give titles of DOI 10.1234/abc and DOI 10.1234/xyz.'
 assert.equal(planSearch(exact,{native,enableDirect:true,direct}).primary,'native','no consent, no Netby direct')
 assert.equal(planSearch(exact,{native,publicQueryApproved:true,direct}).primary,'native','direct opt-in required')
 const opts={native,direct,enableDirect:true,publicQueryApproved:true}
 assert.equal(planSearch(exact,opts).primary,'direct')
 assert.equal(planSearch('What is the current price of product ALPHA?',opts).primary,'native')
 assert.equal(planSearch('Compare tax laws in two regions',opts).primary,'native')
 assert.equal(planSearch('Explain a historical event from a primary source',opts).primary,'native')
 const d=await executeSearch(exact,{...opts,resolveDirect:({input}:any)=>{assert.equal(input.query,exact);return {records:[{id:'x'}]}},searchBatch:()=>{throw Error('No duplicate')},verifyEvidence:()=>true})
 assert.equal(d.calls.direct,1);assert.equal(d.calls.native,0);assert.equal(d.status,'caller_verified_coverage')
 const unverified=await executeSearch(exact,{...opts,allowFallback:true,maxCalls:2,resolveDirect:()=>({records:[]}),searchBatch:()=>{throw Error('No automatic fallback with unknown quality')}})
 assert.equal(unverified.calls.native,0);assert.equal(unverified.status,'evidence_unverified')
 const f=await executeSearch(exact,{...opts,allowFallback:true,maxCalls:2,resolveDirect:()=>({records:[]}),verifyEvidence:()=>false,searchBatch:()=>({hits:[]})})
 assert.equal(f.calls.direct,1);assert.equal(f.calls.native,1)
 const failed=await executeSearch(exact,{...opts,maxCalls:2,resolveDirect:()=>{throw Error('upstream')},searchBatch:()=>{throw Error('no unapproved fallback')}})
 assert.equal(failed.calls.direct,1);assert.equal(failed.calls.native,0);assert.equal(failed.status,'failed')
 const paid={authorization:'preauthorized',batchLimit:4,costPerQueryUsd:0.01}
 const paidPlan=planSearch(task,{native:paid,budgetUsd:0.015})
 assert.equal(paidPlan.queries.length,1)
 const paidRun=await executeSearch(task,{native:paid,budgetUsd:0.015,searchBatch:()=>[]})
 assert.equal(paidRun.estimatedIncrementalCostUsd,0.01)
 assert.equal(planSearch(task,{native:paid}).primary,'unavailable')
 assert.equal(planSearch(task,{native:{authorization:'unknown'}}).primary,'unavailable')
 assert.equal(planSearch(task,{native:{authorization:'included',costPerQueryUsd:0.01}}).primary,'unavailable')
 const noCall=await executeSearch(task,{native,maxCalls:0,searchBatch:()=>{throw Error('Blocked')}})
 assert.equal(noCall.calls.native,0)
 const aborted=await executeSearch(task,{native,signal:AbortSignal.abort(),searchBatch:()=>{throw Error('aborted')}})
 assert.equal(aborted.calls.native,0);assert.equal(aborted.status,'aborted')
 const read={authorization:'included',batchLimit:2}
 const url='https://official.example/source'
 const readOpts={native,read,sourceUrls:[url],readOnlySources:true}
 assert.equal(planSearch(task,readOpts).primary,'native')
 const directRead=await executeSearch(task,{...readOpts,publicReadApproved:true,readBatch:({urls}:any)=>{assert.deepEqual(urls,[url]);return []}})
 assert.equal(directRead.calls.read,1);assert.equal(directRead.calls.native,0)
 assert.equal(planSearch(task,{...readOpts,publicReadApproved:true,sourceUrls:[url,'https://user:pass@example.com/source']}).primary,'native')
 const wdi=planSearch('retrieve historical data',{...opts,directRequest:{kind:'table',input:{source:'world_bank_wdi',countries:['KAZ'],indicators:['SP.POP.TOTL'],fromYear:2020,toYear:2021,credential:'not forwarded'}}})
 assert.equal(wdi.primary,'direct');assert.equal(wdi.directRequest.path,'/api/search/table');assert.equal('credential' in wdi.directRequest.input,false)
 assert.throws(()=>planSearch('password: secret-value',{native}),/credentials/)
 assert.equal(outgoing,0)
}finally{globalThis.fetch=orig;delete process.env.NETBY_SEARCH_HTTP}
console.log('Zero-hop SDK: immutable downloadable ESM, matching integrity, synchronous native callback, explicit public direct/read and bounded fallback, no automatic provider/route network calls, caller-owned cost and evidence.')
