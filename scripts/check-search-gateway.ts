import assert from 'node:assert/strict'
import { handleSearchGateway } from '../src/lib/netby/search-gateway'
const request=(path:string,data?:unknown)=>new Request('https://netby.ai'+path,data===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json',Origin:'https://external-agent.example'},body:JSON.stringify(data)})
delete process.env.NETBY_SEARCH_HTTP
assert.equal(await handleSearchGateway(request('/api/search',{query:'a'})),null)
process.env.NETBY_SEARCH_HTTP='1'
delete process.env.NETBY_SEARCH_HTTP_METERED
process.env.BRAVE_SEARCH_API_KEY='must-not-use'
assert.equal(await handleSearchGateway(request('/mcp')),null)
assert.equal(await handleSearchGateway(request('/groups')),null)
assert.ok((await handleSearchGateway(request('/search')))?.ok)
const docs=await(await handleSearchGateway(request('/search/openapi.json')))!.json()
assert.equal(docs.paths['/api/search'].post.requestBody.required,true)
const caps=await(await handleSearchGateway(request('/search/capabilities.json')))!.json()
assert.equal(caps.requiresPlugin,false);assert.equal(caps.requiresAccount,false);assert.equal(caps.meteredFundedByOperator,false)
assert.equal((await handleSearchGateway(request('/api/search',{query:'private'})))?.status,400)
assert.equal((await handleSearchGateway(request('/api/search',{query:'whsec_bad',publicQueryApproved:true})))?.status,400)
let calls=0;const original=globalThis.fetch
globalThis.fetch=async(u,init)=>{
 calls++;const url=new URL(String(u));assert.equal(url.hostname,'en.wikipedia.org');assert.equal(new Headers(init?.headers).has('Authorization'),false);assert.equal(new Headers(init?.headers).has('X-Subscription-Token'),false)
 return Response.json({query:{search:[{title:'Model Context Protocol',pageid:123,snippet:'Open protocol'}]}})
}
try{
 const task=await handleSearchGateway(request('/api/search',{query:'OpenAI MCP Events subscribe webhook callback verification',publicQueryApproved:true}))
 assert.equal(task?.headers.get('Access-Control-Allow-Origin'),'*')
 assert.equal(task?.headers.has('set-cookie'),false)
 const d=await task!.json();assert.equal(d.route.intent,'official_docs');assert.equal(d.quality,'insufficient');assert.equal(calls,0)
 for(const [query,intent] of [['Seiko watch price Almaty','commerce'],['current exchange rate','current'],['Kazakhstan tax code','regulated']]){
  const p=await(await handleSearchGateway(request('/api/search',{query,publicQueryApproved:true})))!.json();assert.equal(p.route.intent,intent);assert.equal(p.quality,'insufficient')
 }
 assert.equal(calls,0)
 const e=await(await handleSearchGateway(request('/api/search',{query:'Model Context Protocol',publicQueryApproved:true})))!.json()
 assert.equal(e.route.intent,'reference');assert.equal(e.citations[0].title,'Model Context Protocol');assert.equal(calls,1);assert.equal(e.sponsored.length,0)
 for(let i=0;i<5;i++)await handleSearchGateway(request('/api/search',{query:'current exchange rate',publicQueryApproved:true}))
 assert.equal((await handleSearchGateway(request('/api/search',{query:'current exchange rate',publicQueryApproved:true})))?.status,429)
}finally{globalThis.fetch=original;delete process.env.NETBY_SEARCH_HTTP;delete process.env.BRAVE_SEARCH_API_KEY}
console.log('Public gateway passed: default off, exact routes, anonymous CORS, discoverable OpenAPI, no group access, no paid provider by default, smart routing and bounded quota.')
