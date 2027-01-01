import {z} from 'zod'
import { publicGraph as graph, graphConfigured } from './search-graph.mjs'
const qid=z.string().regex(/^Q[1-9]\d{0,11}$/)
const pid=z.string().regex(/^P[1-9]\d{0,9}$/)
export const publicGraphInput=z.object({
 qids:z.array(qid).min(1).max(5).optional(),
 titles:z.array(z.string().trim().min(1).max(180)).min(1).max(5).optional(),
 language:z.enum(['en','ru','kk','de','fr','es','tr','ja','zh']).default('en'),
 properties:z.array(pid).min(1).max(5),publicQueryApproved:z.literal(true)
}).strict().refine(x=>(x.qids!==undefined)!==(x.titles!==undefined),{message:'Provide exact QIDs or exact same-language Wikipedia titles, not both.'})
export async function publicGraph(raw:z.infer<typeof publicGraphInput>,fetcher:typeof fetch=fetch){
 return graph(publicGraphInput.parse(raw),fetcher,{userAgent:process.env.NETBY_WIKIDATA_USER_AGENT})
}
export function publicGraphStatus(){return {configured:graphConfigured({userAgent:process.env.NETBY_WIKIDATA_USER_AGENT}),source:'Wikidata',path:'/api/search/graph',paidProviderCalls:0,requiresOperatorConfig:true}}
