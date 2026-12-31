// Offline, license-reviewed JSONL corpus: one publicIndexRecord per line.
// No network. Atomic publication after validation; use a separate staging path.
import {createReadStream,existsSync,renameSync,rmSync,statSync} from 'node:fs'
import {createInterface} from 'node:readline'
import {createRequire} from 'node:module'
import {publicIndexRecord} from '../src/lib/netby/search-index'
const [source,output]=process.argv.slice(2)
if(!source||!output)throw Error('usage: node --import tsx scripts/build-search-sqlite.ts reviewed.jsonl index.sqlite')
if(statSync(source).size>2*1024*1024*1024)throw Error('Input exceeds pilot size limit')
const temp=output+'.building';if(existsSync(temp))throw Error('Staging file already exists; inspect or clear manually.')
const {DatabaseSync}=createRequire(import.meta.url)('node:sqlite')
const db=new DatabaseSync(temp)
try{
 db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL; CREATE TABLE ids(url TEXT PRIMARY KEY); CREATE TABLE netby_index_meta(version INTEGER NOT NULL,document_count INTEGER NOT NULL); CREATE VIRTUAL TABLE docs USING fts5(title,body,url UNINDEXED,retrieved_at UNINDEXED,license UNINDEXED,tokenize='unicode61'); BEGIN;")
 const unique=db.prepare('INSERT OR IGNORE INTO ids(url) VALUES(?)'),insert=db.prepare('INSERT INTO docs(title,body,url,retrieved_at,license) VALUES(?,?,?,?,?)')
 let count=0,lines=0
 const stream=createInterface({input:createReadStream(source),crlfDelay:Infinity})
 for await(const line of stream){if(!line.trim())continue;lines++;if(Buffer.byteLength(line)>65536||lines>500000)throw Error('Record or corpus limit exceeded');const d=publicIndexRecord.parse(JSON.parse(line));if(unique.run(d.url).changes===0)continue;insert.run(d.title,d.text,d.url,d.retrievedAt,d.license);count++;if(count%2000===0){db.exec('COMMIT; BEGIN;');if(statSync(temp).size>2*1024*1024*1024)throw Error('Index exceeds pilot size limit')}}
 if(!count)throw Error('Empty reviewed corpus')
 db.prepare('INSERT INTO netby_index_meta VALUES(1,?)').run(count);db.exec('COMMIT;');db.close()
 if(statSync(temp).size>2*1024*1024*1024)throw Error('Index exceeds pilot size limit')
 renameSync(temp,output);console.log('SQLite FTS5 snapshot: '+count+' reviewed public documents')
}catch(e){try{db.close()}catch{};rmSync(temp,{force:true});throw e}
