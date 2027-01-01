import assert from 'node:assert/strict'
import {extractPublicRecordIds} from '../src/lib/netby/search-records'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'

const extracted=extractPublicRecordIds('Find 10.1234/Alpha, https://github.com/test/repo and https://en.wikipedia.org/wiki/Alpha_(biology); https://ru.wikipedia.org/wiki/Алматы; https://example.com/github.com/fake/repo', 'en')
assert.deepEqual(extracted.records,[{kind:'crossref_doi',id:'10.1234/Alpha'},{kind:'github_repository',id:'test/repo'},{kind:'wikipedia_article',id:'Alpha (biology)',language:'en'},{kind:'wikipedia_article',id:'Алматы',language:'ru'}])
assert.deepEqual(extracted.gaps,[])
assert.equal(extractPublicRecordIds('https://github.com.evil.test/test/repo https://example.test/github.com/a/b', 'en').records.length,0)
assert.equal(extractPublicRecordIds('https://en.wikipedia.org/wiki/Bad%7CTitle https://en.wikipedia.org/wiki/Alpha?oldid=10 https://github.com/test/repo/blob/main/README.md','en').records.length,0)

process.env.NETBY_SEARCH_HTTP='1'
const original=globalThis.fetch
const requests:URL[]=[]
globalThis.fetch=async(url,options)=>{
 assert.equal(options?.redirect,'error')
 const u=new URL(String(url));requests.push(u)
 if(u.hostname==='api.github.com')return Response.json({full_name:'test/repo',html_url:'https://github.com/test/repo',private:false,stargazers_count:7})
 if(u.hostname==='api.crossref.org'){
  assert.ok(u.searchParams.has('filter'))
  if(u.searchParams.get('filter')?.includes('10.1234/partial'))return Response.json({message:{items:[{DOI:'10.1234/partial',title:['Partial record']},{DOI:'10.1234/wrong',title:['Wrong DOI']}]}})
  return Response.json({message:{items:[{DOI:'10.1234/second',title:['Second']},{DOI:'10.1234/first',title:['First'],author:[{family:'A'}]}]}})
 }
 if(u.hostname==='ru.wikipedia.org')return new Response('',{status:429})
 if(u.hostname==='en.wikipedia.org'){
  assert.equal(u.searchParams.get('formatversion'),'2')
  if(u.searchParams.get('titles')==='Wrong')return Response.json({query:{pages:[{title:'Not requested',ns:0,fullurl:'https://en.wikipedia.org/wiki/Not_requested'}]}})
  if(u.searchParams.get('titles')==='One')return Response.json({query:{pages:[{title:'One',ns:0,fullurl:'https://en.wikipedia.org/wiki/One',extract:'One summary'}]}})
  assert.equal(u.searchParams.get('titles'),'alias title|Venus')
  assert.equal(u.searchParams.get('exlimit'),'2')
  return Response.json({query:{normalized:[{from:'alias title',to:'Alias title'}],redirects:[{from:'Alias title',to:'Earth'}],pages:[{title:'Venus',ns:0,fullurl:'https://en.wikipedia.org/wiki/Venus'},{title:'Unexpected',ns:0,fullurl:'https://en.wikipedia.org/wiki/Unexpected'},{title:'Earth',ns:0,fullurl:'https://en.wikipedia.org/wiki/Earth',extract:'Earth evidence',touched:'2026-12-31T00:00:00Z'}]}})
 }
 throw Error('Unexpected host')
}
const req=(path:string,body:unknown)=>new Request('https://netby.ai'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
const j=async(path:string,body:unknown)=>(await handleSearchGateway(req(path,body)))!.json()
const resolve=(query:string)=>j('/api/search/resolve',{query,publicQueryApproved:true})
try{
 const result=await resolve('Titles and metadata of DOI 10.1234/first and 10.1234/second, https://github.com/test/repo, https://en.wikipedia.org/wiki/alias_title and https://en.wikipedia.org/wiki/Venus')
 assert.equal(result.requested,5);assert.equal(result.returned,5);assert.equal(result.providerCallsMade,3)
 assert.deepEqual(result.records.map((r:any)=>r.kind),['crossref_doi','crossref_doi','github_repository','wikipedia_article','wikipedia_article'])
 assert.equal(result.records[0].title,'First');assert.equal(result.records[3].title,'Earth');assert.equal(result.records[3].sourceUrl,'https://en.wikipedia.org/wiki/Earth')
 assert.equal(result.records[4].summary,null);assert.ok(result.records[4].missingFields.includes('summary'))
 assert.ok(result.records[2].missingFields.includes('license'))
 const mismatched=await resolve('https://en.wikipedia.org/wiki/One and https://ru.wikipedia.org/wiki/Один')
 assert.equal(mismatched.returned,1);assert.equal(mismatched.providerCallsMade,2);assert.equal(mismatched.status,'execute_bundle')
 assert.equal(mismatched.records[1].language,'ru');assert.equal(mismatched.records[1].status,'unavailable')
 const partial=await resolve('10.1234/partial and 10.1234/missing')
 assert.equal(partial.returned,1);assert.equal(partial.providerCallsMade,1);assert.equal(partial.records[1].status,'unavailable')
 const wrong=await resolve('https://en.wikipedia.org/wiki/Wrong')
 assert.equal(wrong.returned,0);assert.equal(wrong.status,'execute_bundle');assert.equal(wrong.records[0].status,'unavailable')
 const before=requests.length
 const long=await resolve('10.1234/a 10.1234/b 10.1234/c 10.1234/d 10.1234/e https://en.wikipedia.org/wiki/Six')
 assert.equal(long.recordBatches.length,2);assert.equal(long.recordBatches[1][0].id,'Six');assert.equal(requests.length,before)
 const bad=await handleSearchGateway(req('/api/search/records',{records:[{kind:'wikipedia_article',id:'A|B'}],publicQueryApproved:true}))
 assert.equal(bad?.status,400);assert.equal(requests.length,before)
 const malformed=await resolve('https://en.wikipedia.org/wiki/A%7CB and https://github.com/test/repo/blob/main/README')
 assert.equal(malformed.status,'execute_bundle');assert.equal(malformed.records.length,0);assert.equal(requests.length,before)
}finally{globalThis.fetch=original;delete process.env.NETBY_SEARCH_HTTP}
console.log('Mixed exact identifiers: preserved input order and edition, one call per batch, partial/failure and spoof protections.')
