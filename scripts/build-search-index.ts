// Build from locally collected, permission-reviewed public Markdown/text only.
// Run offline on operator-provided manifest, never on user input or group data.
import {readFileSync,writeFileSync,renameSync,statSync} from 'node:fs'
import {resolve,dirname} from 'node:path'
import {z} from 'zod'
import {indexFormat} from '../src/lib/netby/search-index'
const [manifestPath,outputPath]=process.argv.slice(2)
if(!manifestPath||!outputPath)throw Error('usage: tsx scripts/build-search-index.ts manifest.json output.json')
const manifest=z.array(z.object({title:z.string(),url:z.url(),path:z.string(),license:z.string(),retrievedAt:z.iso.datetime()}).strict()).max(10000).parse(JSON.parse(readFileSync(manifestPath,'utf8')))
const documents=manifest.map(({path,...meta})=>{
 const file=resolve(dirname(manifestPath),path)
 if(statSync(file).size>256000)throw Error('Source exceeds 256 KB: '+meta.url)
 // Strip decorative markup, inline HTML tags, Markdown link destinations and code fences.
 // Preserve ordinary text, heading text, and code content.
 const text=readFileSync(file,'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/,'').replace(/<[^>]*>/g,' ').replace(/!\[[^\]]*\]\([^)]*\)/g,'').replace(/\[([^\]]+)\]\([^)]*\)/g,'$1').replace(/^\s*#{1,6}\s+/gm,'').replace(/\r/g,'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim().slice(0,12000)
 return {...meta,text}
})
const data=indexFormat.parse({version:1,documents})
const encoded=JSON.stringify(data)
if(Buffer.byteLength(encoded)>32*1024*1024)throw Error('Index exceeds pilot size limit')
writeFileSync(outputPath+'.tmp',encoded,{mode:0o600})
renameSync(outputPath+'.tmp',outputPath)
console.log('Wrote '+data.documents.length+' reviewed public documents')
