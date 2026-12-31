import assert from 'node:assert/strict'
import {lookupPublicRecords,publicRecordsInput} from '../src/lib/netby/search-records'
let calls=0
const fake:typeof fetch=async(input,init)=>{
 calls++;assert.equal(init?.redirect,'error');const u=new URL(String(input))
 assert.equal(u.hostname,'api.github.com');const id=u.pathname.replace('/repos/','')
 return Response.json({full_name:id,html_url:'https://github.com/'+id,private:false,stargazers_count:100,language:'Python',license:{spdx_id:'MIT'},archived:false,updated_at:'2026-12-31T00:00:00Z'})
}
const input=publicRecordsInput.parse({records:['a/one','b/two','c/three'].map(id=>({kind:'github_repository',id})),publicQueryApproved:true})
const a=await lookupPublicRecords(input,fake);assert.equal(a.returned,3);assert.equal(a.sourceCalls,3);assert.equal(calls,3);assert.equal(a.records[0]?.license,'MIT');assert.equal(a.paidProviderCalls,0)
const b=await lookupPublicRecords(input,fake);assert.equal(b.sourceCalls,0);assert.equal(calls,3)
await assert.rejects(lookupPublicRecords(publicRecordsInput.parse({records:[{kind:'github_repository',id:'http://127.0.0.1'}],publicQueryApproved:true}),fake))
assert.equal(calls,3)
console.log('Exact public record batching passed: parallel public metadata, provenance, no private host, cache.')
