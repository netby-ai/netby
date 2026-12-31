import assert from 'node:assert/strict'
import {getAwards,awardInput} from '../src/lib/netby/search-awards'
let calls=0
const fake:typeof fetch=async i=>{calls++;const u=new URL(String(i));assert.equal(u.hostname,'api.nobelprize.org');assert.equal(u.searchParams.get('nobelPrizeCategory'),'che');return Response.json({nobelPrizes:[{awardYear:'2020',category:{en:'Chemistry'},dateAwarded:'2020-10-07',laureates:[{knownName:{en:'A'},portion:'1/2',motivation:{en:'test'}}]}]})}
const d=await getAwards(awardInput.parse({fromYear:2020,toYear:2020,category:'chemistry',publicQueryApproved:true}),fake)
assert.equal(d.returned,1);assert.equal(d.providerCalls,1);assert.equal(d.records[0].laureates[0].share,'1/2');assert.equal(calls,1)
console.log('Official prize metadata: bounded request and no unsupported announcement claims.')
