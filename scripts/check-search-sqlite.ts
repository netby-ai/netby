import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {ownIndexSearch,ownIndexStatus} from '../src/lib/netby/search-index'
const tmp=mkdtempSync(join(tmpdir(),'netby-fts-'));const f=join(tmp,'input.jsonl'),db=join(tmp,'index.sqlite')
const docs=[{title:'OAuth authorization',text:'PKCE code verifier in an authorization flow.',url:'https://example.org/oauth',retrievedAt:'2026-12-31T00:00:00Z',license:'CC0'},{title:'Public transport',text:'Bicycle stations and rental fares.',url:'https://example.org/bikes',retrievedAt:'2026-12-31T00:00:00Z',license:'CC0'}]
writeFileSync(f,docs.map(x=>JSON.stringify(x)).join('\n'))
try{
 execFileSync(process.execPath,['--import','tsx','scripts/build-search-sqlite.ts',f,db],{stdio:'pipe'})
 process.env.NETBY_SEARCH_SQLITE_PATH=db
 assert.equal(ownIndexStatus().engine,'sqlite_fts5');assert.equal(ownIndexStatus().documents,2)
 assert.equal(ownIndexSearch('OAuth PKCE',5)[0]?.url,'https://example.org/oauth')
 assert.equal(ownIndexSearch('unmatched penguin',5).length,0)
 assert.equal(ownIndexSearch('" OR * ;;',5).length,0)
}finally{delete process.env.NETBY_SEARCH_SQLITE_PATH;rmSync(tmp,{recursive:true,force:true})}
console.log('SQLite public text index: offline ingestion, FTS5, provenance and safe no-match.')
