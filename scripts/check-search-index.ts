import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {buildPublicIndex,ownIndexSearch,ownIndexStatus} from '../src/lib/netby/search-index'
import {handleSearchGateway} from '../src/lib/netby/search-gateway'
const document=(title:string,text:string)=>({title,text,url:'https://example.org/'+title.replaceAll(' ','-'),retrievedAt:'2026-12-31T20:00:00Z',license:'CC0'})
const corpus={version:1,documents:[document('OAuth authorization','PKCE client authorization requires a code verifier. Access tokens are protected.'),document('MCP transport','Streamable HTTP transports deliver protocol messages.'),document('Bread','Flour and yeast.')]}
const index=buildPublicIndex(corpus)
assert.equal(index.count,3);assert.equal(index.search('OAuth authorization PKCE',5)[0]?.title,'OAuth authorization')
assert.equal(index.search('penguin igloo',5).length,0)
const tmp=mkdtempSync(join(tmpdir(),'netby-index-'))
const path=join(tmp,'index.json');writeFileSync(path,JSON.stringify(corpus))
process.env.NETBY_SEARCH_INDEX_PATH=path;process.env.NETBY_SEARCH_HTTP='1'
const orig=globalThis.fetch;globalThis.fetch=async()=>{throw Error('external requests forbidden in local index test')}
try {
 assert.equal(ownIndexStatus().documents,3)
 assert.equal(ownIndexSearch('MCP transport',3)[0]?.title,'MCP transport')
 const req=(q:string,intent:string)=>new Request('https://netby.ai/api/search',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({query:q,intent,publicQueryApproved:true})})
 const r=await(await handleSearchGateway(req('OAuth authorization PKCE','official_docs')))!.json()
 assert.equal(r.citations[0]?.source,'web');assert.equal(r.citations[0]?.title,'OAuth authorization')
 assert.equal(r.route.metered,false)
 const stock=await(await handleSearchGateway(req('today bread price','commerce')))!.json()
 assert.equal(stock.quality,'insufficient')
 delete process.env.NETBY_SEARCH_INDEX_PATH
 assert.equal(ownIndexStatus().configured,false)
}finally{globalThis.fetch=orig;delete process.env.NETBY_SEARCH_HTTP;rmSync(tmp,{recursive:true,force:true})}
console.log('Own text index: retrieval, no-match, free-only route, no network query, and live-commerce abstention passed.')
