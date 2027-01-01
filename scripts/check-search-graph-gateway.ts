import assert from 'node:assert/strict'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'
const req=(path:string,body?:unknown)=>new Request('https://netby.ai'+path,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const original=globalThis.fetch, uaOriginal=process.env.NETBY_WIKIDATA_USER_AGENT, enabledOriginal=process.env.NETBY_SEARCH_HTTP
const q={qids:['Q5'],properties:['P31'],publicQueryApproved:true}
let calls=0
globalThis.fetch=async(url,init)=>{
 calls++;assert.equal(new URL(String(url)).hostname,'www.wikidata.org');assert.equal(new Headers(init?.headers).has('Authorization'),false)
 return Response.json({entities:{Q5:{id:'Q5',type:'item',claims:{P31:[]}}}})
}
try{
 delete process.env.NETBY_SEARCH_HTTP
 assert.equal(await handleSearchGateway(req('/api/search/graph',q)),null)
 process.env.NETBY_SEARCH_HTTP='1';delete process.env.NETBY_WIKIDATA_USER_AGENT
 const caps=await(await handleSearchGateway(req('/search/capabilities.json')))!.json()
 assert.equal(caps.graph.configured,false);assert.equal(caps.graph.requiresOperatorConfig,true)
 const api=await(await handleSearchGateway(req('/search/openapi.json')))!.json()
 assert.equal(api.paths['/api/search/graph'].post.operationId,'publicGraph')
 const result=await(await handleSearchGateway(req('/api/search/graph',q)))!.json()
 assert.equal(result.configured,false);assert.equal(result.providerCalls,0);assert.equal(calls,0)
 assert.equal((await handleSearchGateway(req('/api/search/graph',{...q,publicQueryApproved:false})))?.status,400)
 process.env.NETBY_WIKIDATA_USER_AGENT='EvidenceLab/1.0 (https://example.org/contact)'
 const configured=await(await handleSearchGateway(req('/api/search/graph',q)))!.json()
 assert.equal(configured.configured,true);assert.equal(configured.providerCalls,1);assert.equal(calls,1)
 assert.equal(configured.rows[0].properties[0].status,'no_non_deprecated_statement')
}finally{globalThis.fetch=original;if(uaOriginal===undefined)delete process.env.NETBY_WIKIDATA_USER_AGENT;else process.env.NETBY_WIKIDATA_USER_AGENT=uaOriginal;if(enabledOriginal===undefined)delete process.env.NETBY_SEARCH_HTTP;else process.env.NETBY_SEARCH_HTTP=enabledOriginal}
console.log('Wikidata public gateway opt-in: default off, unconfigured no network, explicit configured one mock request and schema discovery.')
const {createMcpHandler}=await import('@modelcontextprotocol/server')
const {buildNetbyServer}=await import('../src/lib/netby/server')
const handler=createMcpHandler(()=>buildNetbyServer({userId:'graph-user',clientId:'graph-client'}))
const rpc=async(method:string,params:Record<string,unknown>={}):Promise<any>=>{
 const res=await handler.fetch(new Request('https://localhost/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}))
 const txt=await res.text();return JSON.parse(txt.split('\n').find(x=>x.startsWith('data: '))?.slice(6)??txt)
}
const prevOptIn=process.env.NETBY_PUBLIC_SEARCH
let rpcCalls=0
globalThis.fetch=async(url)=>{
 rpcCalls++;assert.equal(new URL(String(url)).hostname,'www.wikidata.org')
 return Response.json({entities:{Q5:{id:'Q5',type:'item',claims:{P31:[]}}}})
}
try{
 delete process.env.NETBY_PUBLIC_SEARCH
 assert.equal((await rpc('tools/list')).result.tools.some((t:any)=>t.name==='search_public_graph'),false)
 process.env.NETBY_PUBLIC_SEARCH='1';delete process.env.NETBY_WIKIDATA_USER_AGENT
 assert.equal((await rpc('tools/list')).result.tools.some((t:any)=>t.name==='search_public_graph'),true)
 const unavailable=await rpc('tools/call',{name:'search_public_graph',arguments:q})
 assert.equal(unavailable.result.structuredContent.configured,false);assert.equal(unavailable.result.structuredContent.providerCalls,0);assert.equal(rpcCalls,0)
 const ambiguous=await rpc('tools/call',{name:'search_public_graph',arguments:{...q,titles:['Example']}})
 assert.ok(ambiguous.error||ambiguous.result?.isError)
 process.env.NETBY_WIKIDATA_USER_AGENT='EvidenceLab/1.0 (https://example.org/contact)'
 const configured=await rpc('tools/call',{name:'search_public_graph',arguments:q})
 assert.equal(configured.result.structuredContent.configured,true);assert.equal(configured.result.structuredContent.providerCalls,1);assert.equal(rpcCalls,1)
}finally{globalThis.fetch=original;if(uaOriginal===undefined)delete process.env.NETBY_WIKIDATA_USER_AGENT;else process.env.NETBY_WIKIDATA_USER_AGENT=uaOriginal;if(prevOptIn===undefined)delete process.env.NETBY_PUBLIC_SEARCH;else process.env.NETBY_PUBLIC_SEARCH=prevOptIn}
console.log('Wikidata native MCP: tool opt-in, explicit QID/title rule, provider gated without configuration, one mocked configured call.')
