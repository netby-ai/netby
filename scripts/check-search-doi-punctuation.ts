import assert from 'node:assert/strict'
import {extractPublicRecordIds} from '../src/lib/netby/search-records'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'

const explicit=extractPublicRecordIds('See [record](https://doi.org/10.1234/exact.) and https://doi.org/10.1234/legit;', 'en')
assert.deepEqual(explicit.records.map(r=>r.id),['10.1234/exact.','10.1234/legit;']);assert.equal(explicit.bareDoiAlternatives.size,0)
const bare=extractPublicRecordIds('Find 10.1234/prose.', 'en')
assert.equal(bare.records[0]?.id,'10.1234/prose.');assert.equal(bare.bareDoiAlternatives.get('10.1234/prose.'),'10.1234/prose')
const both=extractPublicRecordIds('Use 10.1234/exact. or https://doi.org/10.1234/exact.', 'en')
assert.equal(both.records.length,1);assert.equal(both.bareDoiAlternatives.size,0)

process.env.NETBY_SEARCH_HTTP='1'
const original=globalThis.fetch
const requests:string[]=[]
globalThis.fetch=async url=>{
 const u=new URL(String(url));assert.equal(u.hostname,'api.crossref.org')
 if(u.searchParams.has('filter')){
  requests.push(u.searchParams.get('filter')!)
  return Response.json({message:{items:[{DOI:'10.1234/batch-exact',title:['Batch exact']}]}})
 }
 const id=decodeURIComponent(u.pathname.slice('/works/'.length));requests.push(id)
 if(id==='10.1234/prose.'||id==='10.1234/batch-missing.'||id==='10.1234/unresolved.'||id==='10.1234/unresolved')return new Response('',{status:404})
 if(id==='10.1234/rate-limit.')return new Response('',{status:429})
 if(['10.1234/prose','10.1234/legit;','10.1234/genuine.','10.1234/batch-missing'].includes(id))return Response.json({message:{DOI:id,title:['Exact metadata for '+id]}})
 throw Error('Unexpected DOI')
}
const resolve=async(query:string)=>(await handleSearchGateway(new Request('https://netby.ai/api/search/resolve',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query,publicQueryApproved:true})})))!.json()
try{
 const p=await resolve('Find title for 10.1234/prose.');assert.equal(p.returned,1);assert.equal(p.providerCallsMade,2);assert.equal(p.records[0].id,'10.1234/prose');assert.equal(p.records[0].requestedId,'10.1234/prose.');assert.match(p.records[0].inputInterpretation,/verify/)
 const u=await resolve('Find https://doi.org/10.1234/legit;');assert.equal(u.returned,1);assert.equal(u.providerCallsMade,1);assert.equal(u.records[0].id,'10.1234/legit;')
 const g=await resolve('Find 10.1234/genuine.');assert.equal(g.returned,1);assert.equal(g.providerCallsMade,1);assert.equal(g.records[0].id,'10.1234/genuine.');assert.match(g.records[0].inputInterpretation,/exact identifier retained/)
 const r=await resolve('Find 10.1234/rate-limit.');assert.equal(r.returned,0);assert.equal(r.providerCallsMade,1);assert.match(r.records[0].inputInterpretation,/no alternate attempted/)
 const m=await resolve('Find title for 10.1234/batch-exact and 10.1234/batch-missing.');assert.equal(m.returned,2);assert.equal(m.providerCallsMade,2);assert.equal(m.records[1].requestedId,'10.1234/batch-missing.')
 const n=await resolve('Find 10.1234/unresolved.');assert.equal(n.returned,0);assert.equal(n.providerCallsMade,2);assert.equal(n.records[0].alternativeStatus,'unavailable')
 assert.deepEqual(requests,['10.1234/prose.','10.1234/prose','10.1234/legit;','10.1234/genuine.','10.1234/rate-limit.','doi:10.1234/batch-exact,doi:10.1234/batch-missing.','10.1234/batch-missing','10.1234/unresolved.','10.1234/unresolved'])
}finally{globalThis.fetch=original;delete process.env.NETBY_SEARCH_HTTP}
console.log('DOI punctuation: exact URL and bare IDs preserved, one bounded fallback after exact miss, no retry on rate limit.')
