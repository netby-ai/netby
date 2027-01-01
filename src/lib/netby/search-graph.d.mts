export interface PublicGraphInput {
  qids?: string[];
  titles?: string[];
  language?: 'en'|'ru'|'kk'|'de'|'fr'|'es'|'tr'|'ja'|'zh';
  properties: string[];
  publicQueryApproved: true;
}
export interface PublicGraphConfig {userAgent?:string;}
export interface PublicGraphResult {
  source:string;sourceUrl:string;license:string;termsUrl:string;apiPolicyUrl:string;attribution:string;
  configured:boolean;retrievedAt:string;requested:number;returned:number;rows:unknown[];providerCalls:number;paidProviderCalls:0;notice:string;
}
export function validatePublicGraph(raw:unknown): {language:string;qids?:string[];titles?:string[];properties:string[]};
export function publicGraph(raw:PublicGraphInput, fetcher?:typeof fetch, config?:PublicGraphConfig):Promise<PublicGraphResult>;
export function graphConfigured(config?:PublicGraphConfig):boolean;
