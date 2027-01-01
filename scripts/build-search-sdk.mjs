import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const source=readFileSync(new URL('../sdk/netby-search-v1.mjs',import.meta.url),'utf8');
const integrity='sha256-'+createHash('sha256').update(source).digest('base64');
const output='// Generated from sdk/netby-search-v1.mjs by scripts/build-search-sdk.mjs. Do not edit.\nexport const SEARCH_SDK_SOURCE = '+JSON.stringify(source)+'\nexport const SEARCH_SDK_INTEGRITY = '+JSON.stringify(integrity)+'\n';
writeFileSync(new URL('../src/lib/netby/search-sdk-source.ts',import.meta.url),output);
console.log(integrity);
