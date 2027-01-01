import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {runInNewContext} from 'node:vm'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'
const req=(path:string)=>new Request('https://netby.ai'+path)
process.env.NETBY_SEARCH_HTTP='1'
try{
 const response=(await handleSearchGateway(req('/search/client-v1.1.1.mjs')))!
 assert.equal(response.status,200)
 assert.match(response.headers.get('cache-control')!,/immutable/)
 assert.equal(response.headers.get('access-control-allow-origin'),'*')
 const source=await response.text()
 assert.equal(source,await readFile(new URL('../sdk/netby-search-v1.1.1.mjs',import.meta.url),'utf8'))
 const hash=createHash('sha256').update(source).digest('hex')
 const manifest=await (await handleSearchGateway(req('/search/agent.json')))!.json()
 assert.equal(manifest.latestLocalSdk.version,'1.1.1')
 assert.equal(manifest.latestLocalSdk.integrity,'sha256-'+createHash('sha256').update(source).digest('base64'))
 for(const [path,expected] of [['/search/client-v1.0.0.mjs','acfb50dfd3d45818d25b08112bea193d4b8ec289e6cd1f9a30c2ea0f468d9df2'],['/search/client-v1.1.0.mjs','68d27b3259a6838939b62c26e04fc9ccab107c30e0c8013e02822fa3d520446b']]){
   const previous=await (await handleSearchGateway(req(path)))!.text()
   assert.equal(createHash('sha256').update(previous).digest('hex'),expected)
 }
 const sandbox={}
 assert.equal(runInNewContext('typeof URL',sandbox),'undefined')
 const {executeSearch,compactEvidence}=runInNewContext('(function(){'+source.replace(/^export /gm,'')+'\nreturn {executeSearch,compactEvidence};})()',sandbox)
 const good='https://source.org/report?q=annual%20report'
 const second='https://www.other.org/official'
 const rejects=['https://test@source.org/report','https://source.org:443/report','https://127.0.0.1/','https://[::1]/','https://localhost/report','https://a.local/data','https://source.org\\evil.org/','https://source.org/report?api%5fkey=foo','https://source.org/report?%2574oken=foo','https://source.org/report?x-amz-signature=foo','https://source.org/report?x=foo%0a','https://source.org/%5cfoo','https://source.org/../foo','https://source.org/%2e%2e/foo','https://source.org/report?pass=foo','https://☃.org/','https://source.org/report?x=%GG','http://source.org/report','https://source.org./report']
 const raw={content:[{type:'text',text:`Primary report (${good})
【turn42search0】 [wordlim: 200] Crawled: today; Official results 42 stores in 2026.
--------------------------------------------------------------------------------
Another source (${second})
【turn42search1】 [wordlim: 200] Official results 51 stores in 2026.`}]}
 const r=await executeSearch('Find official 2026 store figures',{queries:['official 2026 stores'],native:{authorization:'included',batchLimit:4},read:{authorization:'included',batchLimit:2},publicReadApproved:true,maxCalls:2,requirements:[{id:'figure',terms:['42','2026'],domain:'source.org',requireRead:true}],readPolicy:{enabled:true,sourceProof:true,allowDomains:['source.org','www.other.org'],maxUrls:2},searchBatch:()=>raw,readBatch:({urls}:any)=>{assert.deepEqual(Array.from(urls),[good,second]);return {content:[{type:'text',text:`Primary report (${good})
【turn43view0】 [wordlim: 200] Crawled: today; Content type: text/html; Source: open({"ref_id":"${good}","lineno":null}); Total lines: 20
L1: Official results 42 stores in 2026.`}]}}})
 assert.equal(r.calls.native,1);assert.equal(r.calls.read,1);assert.equal(r.calls.planning,0)
 assert.equal(r.evidencePack.deduplicatedSources,2)
 assert.equal(r.evidencePack.sources.find((s:any)=>s.url===good).kind,'read')
 assert.equal(r.evidencePack.requirements[0].status,'literal_candidate_unverified')
 const bad=compactEvidence([{kind:'native',data:{results:rejects.map(url=>({url,title:'Unsafe',snippet:'42 stores'}))}}])
 assert.equal(bad.invalidUrls,rejects.length);assert.equal(bad.sources.length,0)
 console.log('SDK v1.1.1 portable without URL global; native result parsed, exact allowed read proof, blocked '+rejects.length+' unsafe URL variants; sha256 '+hash)
}finally{delete process.env.NETBY_SEARCH_HTTP}
