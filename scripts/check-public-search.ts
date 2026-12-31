import assert from 'node:assert/strict'
import { publicSearchInput, searchPublic, publicEvidenceInput, evidencePublic } from '../src/lib/netby/public-search'
const secret='mock-key'
process.env.BRAVE_SEARCH_API_KEY=secret
let calls=0
const mock:typeof fetch=async (input, init)=>{
 calls++;const u=new URL(String(input));const h=new Headers(init?.headers)
 assert.equal(h.get('User-Agent'),'http-client/1.0')
 assert.ok(!u.href.includes('private-account'))
 assert.equal(init?.redirect,'error')
 if(u.hostname==='en.wikipedia.org')return Response.json({query:{search:[{title:'Page',pageid:42,snippet:'<em>evidence</em>'}]}})
 if(u.hostname==='api.crossref.org')return Response.json({message:{items:[{title:['Study'],DOI:'10.1/test'}]}})
 if(u.hostname==='api.github.com')return Response.json({items:[{full_name:'Repo',html_url:'javascript:alert(1)'},{full_name:'Safe repo',html_url:'https://github.com/example/example'}]})
 if(u.hostname==='hn.algolia.com')return new Response('',{status:429})
 if(u.hostname==='api.search.brave.com'){assert.equal(h.get('X-Subscription-Token'),secret);return Response.json({web:{results:[{title:'Public page',url:'https://example.org'}]}})}
 throw Error('unexpected domain')
}
const input=publicSearchInput.parse({query:'public evidence',publicQueryApproved:true,limit:12})
assert.equal(publicSearchInput.safeParse({query:'private',publicQueryApproved:false}).success,false)
const data=await searchPublic('private-account',input,mock)
assert.equal(calls,4);assert.equal(data.organic.length,3);assert.equal(data.organic[0]?.snippet,'evidence')
assert.equal(data.providers.find(p=>p.source==='news')?.status,'unavailable')
assert.equal(data.sponsored.length,0);assert.equal(data.organic.some(x=>x.url.startsWith('javascript:')),false);assert.ok(!JSON.stringify(data).includes(secret))
delete process.env.BRAVE_SEARCH_API_KEY
const web=await searchPublic('private-account',publicSearchInput.parse({query:'test',publicQueryApproved:true,mode:'web'}),mock)
assert.equal(web.organic.length,0);assert.equal(calls,4);assert.equal(web.providers[0]?.status,'unavailable')
const before=calls
await assert.rejects(searchPublic('private-account',publicSearchInput.parse({query:'whsec_bad',publicQueryApproved:true}),mock))
assert.equal(calls,before)
for(let i=0;i<3;i++)await searchPublic('private-account',publicSearchInput.parse({query:'test',publicQueryApproved:true,mode:'web'}),mock)
await assert.rejects(searchPublic('private-account',input,mock),/busy/)
const pack=await evidencePublic('evidence-test',publicEvidenceInput.parse({question:'public evidence',searches:[{query:'public evidence',mode:'knowledge'},{query:'public evidence',mode:'knowledge'},{query:'public research',mode:'research'}],maxEvidence:4,contextCharacters:1000,publicQueryApproved:true}),mock)
assert.equal(pack.queryPlan.length,2);assert.equal(pack.citations.length,2);assert.ok(pack.coverage.evidenceContextCharacters<=1000);assert.equal(pack.sponsored.length,0)
console.log('Public search checks passed: source limits, no account forwarding, consent, no advertising, URL safety, key handling, failures, quotas.')

const {createMcpHandler}=await import('@modelcontextprotocol/server')
const {buildNetbyServer}=await import('../src/lib/netby/server')
const handler=createMcpHandler(()=>buildNetbyServer({userId:'pilot-user',clientId:'pilot-client'}))
const rpc=async(method:string,params:Record<string,unknown>={}):Promise<any>=>{
 const res=await handler.fetch(new Request('https://localhost/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':'2025-11-25'},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})}))
 const txt=await res.text();return JSON.parse(txt.split('\n').find(x=>x.startsWith('data: '))?.slice(6)??txt)
}
delete process.env.NETBY_PUBLIC_SEARCH
assert.equal((await rpc('tools/list')).result.tools.some((t:any)=>t.name==='search_public'),false)
process.env.NETBY_PUBLIC_SEARCH='1'
const list=(await rpc('tools/list')).result.tools
assert.equal(list.find((t:any)=>t.name==='search_route').annotations.openWorldHint,false)
assert.equal(list.find((t:any)=>t.name==='search_public').annotations.openWorldHint,true)
assert.equal(list.find((t:any)=>t.name==='search_sources').annotations.openWorldHint,false)
assert.equal(list.find((t:any)=>t.name==='search_evidence').annotations.openWorldHint,true)
const realFetch=globalThis.fetch
globalThis.fetch=mock
try{
 const response=await rpc('tools/call',{name:'search_public',arguments:{query:'public evidence',mode:'knowledge',publicQueryApproved:true}})
 assert.equal(response.result.structuredContent.organic[0].url,'https://en.wikipedia.org/?curid=42')
 const evidence=await rpc('tools/call',{name:'search_evidence',arguments:{question:'public evidence',searches:[{query:'public evidence',mode:'knowledge'}],publicQueryApproved:true}})
 assert.equal(evidence.result.structuredContent.citations[0].id,'E01')
 const route=await rpc('tools/call',{name:'search_route',arguments:{query:'MCP official docs',availableTools:[{kind:'native_web_search',available:true,authorization:'included',costPerCallUsd:0}],publicQueryApproved:true}})
 assert.equal(route.result.structuredContent.providerCallsMade,0)
 assert.equal(route.result.structuredContent.steps[0].kind,'native_web_search')
 const noApproval=await rpc('tools/call',{name:'search_public',arguments:{query:'public evidence',mode:'knowledge'}})
 assert.ok(noApproval.error||noApproval.result?.isError)
}finally{globalThis.fetch=realFetch;delete process.env.NETBY_PUBLIC_SEARCH}
console.log('Native MCP tool-list and search invocation passed, default-off and approval check verified.')
