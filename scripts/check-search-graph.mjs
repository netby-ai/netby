import assert from 'node:assert/strict';
const path='../src/lib/netby/search-graph.mjs';
const config={userAgent:'EvidenceLab/1.0 (https://example.org/contact)'};
const req={qids:['Q167','Q42','Q123'],properties:['P2044','P17','P31','P999'],publicQueryApproved:true};
const snak=(property,value,type='string',datatype='string')=>({property,snaktype:'value',datatype,datavalue:{type,value}});
const ent=(property,id)=>snak(property,{id},'wikibase-entityid','wikibase-item');
const time=(property,day)=>snak(property,{time:'+'+day+'T00:00:00Z',precision:11,timezone:0,before:0,after:0,calendarmodel:'http://www.wikidata.org/entity/Q1985727'},'time','time');
const row=(id,p,mainsnak,rank='normal',extra={})=>({id:id+'$ab1234cd-1200',type:'statement',rank,mainsnak,...extra});
const qty=(p,n)=>snak(p,{amount:n,lowerBound:null,upperBound:null,unit:'http://www.wikidata.org/entity/Q11573'},'quantity','quantity');
const makeEntity=(id,claims,siteTitle)=>({id,type:'item',labels:{en:{language:'en',value:'Example '+id}},descriptions:{en:{language:'en',value:'description'}},lastrevid:1234,modified:'2026-01-01T00:00:00Z',claims,sitelinks:{enwiki:{site:'enwiki',title:siteTitle}}});
const data={entities:{
 Q167:makeEntity('Q167',{
 P2044:[row('Q167','P2044',qty('P2044','+1010'), 'normal',{references:[{snaks:{P854:[snak('P854','https://example.org/reference','string','url')],P248:[ent('P248','Q5')],P813:[time('P813','2025-01-01')],P577:[time('P577','2023-01-01')]}}],qualifiers:{P585:[time('P585','2023-01-01')]}}),row('Q167','P2044',qty('P2044','+1000'),'preferred'),row('Q167','P2044',qty('P2044','+900'),'deprecated')],
 P17:[row('Q167','P17',{property:'P17',snaktype:'somevalue',datatype:'wikibase-item'})],
 P31:[row('Q167','P31',ent('P44','Q5'))]
 },'Place'),
 Q42:makeEntity('Q42',{P2044:[row('Q42','P2044',qty('P2044','+3'))]},'Person'),
 Q123:makeEntity('Q124',{P2044:[row('Q124','P2044',qty('P2044','+15'))]},'Spoofed'),
}};
let calls=0;
const fake=async(url,init)=>{
 calls++;
 assert.equal(new URL(url).hostname,'www.wikidata.org');
 assert.equal(new URL(url).searchParams.get('action'),'wbgetentities');
 assert.equal(new URL(url).searchParams.get('ids'),'Q167|Q42|Q123');
 assert.equal(init.headers['User-Agent'],config.userAgent);assert.equal(init.redirect,'error');assert.equal(init.headers.Authorization,undefined);assert(init.signal);
 return Response.json(data);
};
const m=await import(path+'?core');
for(const input of [{...req,publicQueryApproved:false},{...req,unknown:'x'},{...req,qids:['Q1|Q2']},{...req,properties:['P17|P18']},{...req,qids:undefined,titles:['Bearer secret-token-here']},{...req,qids:undefined,titles:['https://evil.test']},{...req,qids:undefined,titles:['A|B']},{...req,qids:undefined,titles:['']},{...req,titles:['Example']},{...req,qids:['Q1','Q2','Q3','Q4','Q5','Q6']}]){
 await assert.rejects(()=>m.publicGraph(input,fake,config));
}
assert.equal(calls,0);
const unconfigured=await m.publicGraph(req,fake);
assert.equal(unconfigured.configured,false);assert.equal(unconfigured.providerCalls,0);assert.equal(calls,0);
const badConfig=await m.publicGraph(req,fake,{userAgent:'http-client/1.0'});
assert.equal(badConfig.configured,false);assert.equal(calls,0);
const result=await m.publicGraph(req,fake,config);
assert.equal(calls,1);assert.equal(result.configured,true);assert.equal(result.requested,3);assert.equal(result.returned,2);
assert.equal(result.license,'CC0 structured data');assert.equal(result.paidProviderCalls,0);
assert.equal(result.rows[2].status,'not_found');
const [alt,unknown,spoof,missing]=result.rows[0].properties;
assert.equal(alt.eligibleStatements,2);assert.equal(alt.deprecatedStatements,1);assert.equal(alt.omittedStatements,0);
assert.equal(alt.statements[0].rank,'preferred');assert.equal(alt.statements[0].main.value.amount,'+1000');
const st=alt.statements[1];
assert.equal(st.main.value.unitEntity,'https://www.wikidata.org/wiki/Q11573');
assert.equal(st.main.value.amount,'+1010');
assert.equal(st.references[0].referenceUrls[0],'https://example.org/reference');
assert.equal(st.references[0].snaks.find(s=>s.property==='P248').values[0].value.id,'Q5');
assert.equal(st.references[0].snaks.find(s=>s.property==='P577').values[0].value.time,'+2023-01-01T00:00:00Z');
assert.equal(st.qualifiers[0].values[0].value.precision,11);
assert.equal(st.provenanceStatus,'reference_listed_unverified');
assert.equal(alt.statements[0].provenanceStatus,'unsourced_statement');
assert.equal(unknown.status,'no_known_value');
assert.equal(unknown.statements[0].main.status,'unknown_value');assert.equal(unknown.statements[0].main.value,null);
assert.equal(spoof.status,'no_non_deprecated_statement');assert.equal(missing.status,'no_non_deprecated_statement');
assert.equal(result.rows[0].modified,'2026-01-01T00:00:00Z');
const exact=await (await import(path+'?title')).publicGraph({titles:['Place','Redirect_to_Place','Person','Spoofed'],language:'en',properties:['P2044'],publicQueryApproved:true},async url=>{
 const u=new URL(url);assert.equal(u.searchParams.get('titles'),'Place|Redirect to Place|Person|Spoofed');assert.equal(u.searchParams.get('sites'),'enwiki');assert.equal(u.searchParams.get('ids'),null);return Response.json(data);
},config);
assert.equal(exact.returned,2);
assert.deepEqual(exact.rows.map(r=>r.status),['exact_entity','not_found','exact_entity','not_found']);
const failure=await (await import(path+'?failure')).publicGraph(req,async()=>new Response(null,{status:503}),config);
assert.equal(failure.returned,0);assert.equal(failure.rows[0].status,'source_unavailable');assert.equal(failure.providerCalls,1);
let rc=0;const rate=await import(path+'?rate');
const backoff=await rate.publicGraph(req,async()=>{rc++;return new Response('',{status:429,headers:{'retry-after':'120'}})},config);
assert.equal(backoff.returned,0);assert.match(backoff.notice,/backoff/);await assert.rejects(()=>rate.publicGraph(req,async()=>{rc++;return Response.json(data)},config),/backoff/); assert.equal(rc,1);
const maxlag=await import(path+'?maxlag');
assert.equal((await maxlag.publicGraph(req,async()=>Response.json({error:{code:'maxlag'}}),config)).returned,0);await assert.rejects(()=>maxlag.publicGraph(req,async()=>Response.json(data),config),/backoff/);
const big=await (await import(path+'?big')).publicGraph(req,async()=>new Response('x',{headers:{'content-length':'2097153'}}),config);
assert.equal(big.returned,0);
const heavyClaims=Array.from({length:16},(_,i)=>row('Q1','P17',snak('P17','a'.repeat(300)+i),'normal',{references:[{snaks:{P854:[snak('P854','https://example.org/a?access_token=secret','string','url')]}}]}));
const truncated=await (await import(path+'?heavy')).publicGraph({qids:['Q1'],properties:['P17'],publicQueryApproved:true},async()=>Response.json({entities:{Q1:makeEntity('Q1',{P17:heavyClaims},'Country')}}),config);
assert.equal(truncated.rows[0].properties[0].omittedStatements,10);
assert.equal(truncated.rows[0].properties[0].truncated,true);
assert.equal(truncated.rows[0].properties[0].statements[0].main.truncated,true);
assert.equal(truncated.rows[0].properties[0].statements[0].references[0].referenceUrls.length,0);
assert.equal(JSON.stringify(truncated).includes('access_token=secret'),false);
const quota=await import(path+'?quota');let qc=0;
for(let i=0;i<6;i++)await quota.publicGraph(req,async()=>{qc++;return Response.json(data)},config);
await assert.rejects(()=>quota.publicGraph(req,async()=>{qc++;return Response.json(data)},config),/busy/);assert.equal(qc,6);
console.log('Wikidata graph: strict QID/title/PID validation, one batch, exact identity, conflicting ranked claims, qualifier/reference provenance, explicit gaps, no unconfigured calls, response/truncation bounds, cooldown/quota and credential controls.');
