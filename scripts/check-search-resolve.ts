import assert from 'node:assert/strict'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'
process.env.NETBY_SEARCH_HTTP='1'
const original=globalThis.fetch;let calls=0
globalThis.fetch=async(url)=>{calls++;const u=new URL(String(url));if(u.hostname==='api.crossref.org')return Response.json({message:{items:[{DOI:'10.1234/example1',title:['First']},{DOI:'10.1234/example2',title:['Second']}]}});assert.equal(u.hostname,'api.github.com');return Response.json({items:[{full_name:'example/project',html_url:'https://github.com/example/project',description:'Open library',updated_at:'2026-12-10'}]})}
const req=(query:string,intent?:string)=>new Request('https://netby.ai/api/search/resolve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query,intent,publicQueryApproved:true,targetCount:1,availableTools:[{kind:'native_web_search',available:true,authorization:'included',batchLimit:4}]})})
try{
 const a=await(await handleSearchGateway(req('Find current price in Almaty')))!.json()
 assert.equal(a.mode,'resolve');assert.equal(a.status,'execute_bundle');assert.equal(calls,0)
 const b=await(await handleSearchGateway(req('Find GitHub repository for open library','software')))!.json()
 assert.equal(b.status,'evidence_available_unverified');assert.equal(b.citations[0].url,'https://github.com/example/project');assert.equal(calls,1)
 assert.equal(b.netbySearchProviderChargesUsd,0)
 const c=await(await handleSearchGateway(req('Find titles for DOI 10.1234/example1 and 10.1234/example2')))!.json();assert.equal(c.returned,2);assert.equal(c.providerCallsMade,1);assert.equal(calls,2)
}finally{globalThis.fetch=original;delete process.env.NETBY_SEARCH_HTTP}
console.log('Evidence-first resolver: one free source call or zero-call ready bundle; no paid provider.')
