/* Pure route preparation, no network, no profiles, no answers fabricated.
 * The caller remains free to skip this planner or execute a smaller batch. */
export function buildSearchBundle(query:string,intent:string,capacity:number,targetCount?:number){
 const q=query.trim(),lower=q.toLowerCase()
 const domains:string[]=[]
 const add=(...names:string[])=>{for(const name of names)if(!domains.includes(name))domains.push(name)}
 // Public, stable first-party source domains for explicitly mentioned entities.
 // These are search filters, never assumed evidence or private endpoints.
 if(/\by\s*combinator\b|\byc\b|вай\s*комбинатор/i.test(q))add('ycombinator.com')
 if(/\bopenai\b|chatgpt/i.test(q)&&intent==='official_docs')add('developers.openai.com','platform.openai.com')
 if(/model context protocol|\bmcp\b/i.test(q)&&intent==='official_docs')add('modelcontextprotocol.io')
 if(/\bgithub\b/i.test(q)&&intent!=='commerce')add('docs.github.com','github.com')
 if(/world health organization|\bwho\b|всемирн.*организац.*здравоохран/i.test(q))add('who.int')
 if(/\bnasa\b/i.test(q))add('nasa.gov')
 if(/international monetary fund|\bimf\b|\bмвф\b/i.test(q))add('imf.org')
 if(/world bank|всемирн.*банк/i.test(q))add('worldbank.org')
 if(/kazakhstan|казахстан|\bkzt\b|тенге/i.test(q)&&intent==='regulated')add('adilet.zan.kz','gov.kz')
 if(/national bank of kazakhstan|национальн.*банк|\bnbk\b/i.test(q))add('nationalbank.kz')
 if(intent==='commerce'||intent==='local'){
  if(/\bolx\b/i.test(q))add('olx.kz')
  if(/\bkaspi\b|каспи/i.test(q))add('obyavleniya.kaspi.kz')
  if(/\bnatumbe\b/i.test(q))add('natumbe.kz')
  // Do not assume local sellers or availability absent from the request.
 }
 if(intent==='research')add('pubmed.ncbi.nlm.nih.gov','doi.org')
 let profile=intent
 if(/\by\s*combinator\b|\byc\b/i.test(q)&&/startup|fund|batch|portfolio|инвест|стартап|иде[йия]/i.test(q))profile='official_portfolio'
 const dedupe=(a:string[])=>[...new Set(a)]
 // Keep the original substantive constraints; only remove leading politeness.
 const concise=q.replace(/^(?:please\s+|find me\s+|could you\s+|найди мне\s+|пожалуйста[, ]+)+/i,'').trim()||q
 const max=Math.min(4,Math.max(1,Math.floor(capacity)))
 const explicitSites=[...q.matchAll(/\bsite:([a-z0-9.-]+)(?:\/[^\s]*)?/gi)].map(m=>m[1]!)
 const queries:string[]=[]
 // If a source constraint is explicit, use it as written. When an official
 // source is named, put its restricted query first. For multi-source tasks,
 // add broad or additional domains to the SAME batch, not sequential calls.
 if(explicitSites.length){queries.push(concise)}
 else if(domains.length&&!['commerce','local','research'].includes(profile)){
  queries.push('site:'+domains[0]+' '+concise)
  if(max>1)queries.push(concise)
 }else if(domains.length){
  queries.push(concise)
  for(const d of domains.slice(0,max-1))queries.push('site:'+d+' '+concise)
 }else queries.push(concise)
 if(max>queries.length&&domains.length>1&&!explicitSites.length)for(const d of domains.slice(1))if(queries.length<max)queries.push('site:'+d+' '+concise)
 const selected=dedupe(queries).slice(0,max).map(s=>({q:s.slice(0,420)}))
 const count=targetCount??(lower.match(/\b(?:top|find|list|identify)\s+(\d{1,2})\b/i)?.[1]??lower.match(/(?:^|\s)(\d{1,2})\s*(?:вариант|пример|стартап|компани|options|examples|companies|startups|ideas)/i)?.[1]??( /\b(?:five)\b|\bпять\b/i.test(lower)?'5':undefined))
 const requested=Number(count)||null
 const verify=profile==='official_portfolio'?['company','original product concept','official acceptance or investment evidence','batch/date']:profile==='commerce'||profile==='local'?['matching item/service','location','listed price','availability status (unknown if unconfirmed)','seller/source URL']:profile==='regulated'?['authoritative text','jurisdiction','effective date','applicable provision']:profile==='official_docs'||profile==='software'?['publisher or official repo','exact relevant detail','version/date','source URL']:profile==='research'?['primary publication','DOI or stable URL','finding and scope','publication date']:['claim','primary source URL','date/context where relevant']
 const directSources:Array<{url:string;purpose:string;access:string}>=[]
 if(profile==='official_portfolio'){
  directSources.push({url:'https://www.ycombinator.com/companies',purpose:'Official startup directory',access:'caller_navigation_only'})
  if(/women|woman|female|женщин|женск/i.test(q)&&/founder|cofounder|founders|основател|фаундер/i.test(q))directSources.unshift({url:'https://www.ycombinator.com/companies/women-founders',purpose:'YC opt-in women-founded company directory; verify named founder in public primary bio',access:'caller_navigation_only'})
 }
 return {profile,queryBatch:selected,directSources,sourceDomains:dedupe([...explicitSites,...domains]).slice(0,6),targetCount:requested===null?null:Math.min(50,Math.max(1,requested)),requiredEvidenceFields:verify,
  execute:'Run these search queries together if your own tool supports batching; otherwise use the first and stay within your call budget.',
  stopWhen:'Stop when the requested count or claim is supported by primary evidence and all required fields are checked; if coverage is exhausted, report the gap rather than adding filler.',
  retryWhen:'Only search again for a missing required field, contradicted claim, or unverified source.',
  reuseAdvice:'For a simple question with a direct known source, skip the planner and go straight to that source.'}
}
