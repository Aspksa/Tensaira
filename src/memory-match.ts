import type {Entry} from './atlas-data';

const common=new Set(('чтобы когда какое какие какой какая почему зачем сколько '+
 'можешь можно нужно надо пожалуйста привет спасибо расскажи покажи сделай найди '+
 'посмотри объясни проверь вспомни найди это если здесь тогда будет были есть ещё '+
 'очень хочу меня меня мой мои моё моя для над под при про мне что как где кто чем '+
 'the and are can could you your from please show tell me how what where when about is').split(' '));
const terms=(value:string)=>value.normalize('NFKC').toLocaleLowerCase('ru').replace(/ё/g,'е').match(/[\p{L}\p{N}]+/gu)||[];
const isSignal=(word:string)=>(word.length>=3||/^[0-9]{2}$/.test(word))&&!common.has(word);
const describe=(title:string,value:string|null|undefined)=>({title,words:new Set(terms(value||'').filter(isSignal))});
const cache=new WeakMap<Entry,ReturnType<typeof describe>[]>();
function index(row:Entry){
 const known=cache.get(row);if(known)return known;
 const fields=[describe('название',row.title),describe('текст',row.body),describe('путь файла',row.import_path),
  describe('источник',row.import_source)];
 cache.set(row,fields);return fields;
}

export type MemoryHit={id:number;fields:string[]};
export function matchChatMemory(query:string,rows:Entry[]){
 const keys=[...new Set(terms(query).filter(isSignal))].slice(0,40);
 if(!keys.length)return {hits:[] as MemoryHit[],count:0};
 const ranked=rows.flatMap(row=>{
  if(row.demo)return [];
  const fields=index(row);
  const hits=fields.map(f=>keys.filter(word=>f.words.has(word)));
  const coverage=new Set(hits.flat()).size;
  if(!coverage)return [];
  const score=coverage*12+hits[0].length*5+hits[2].length*3+hits[3].length*2+hits[1].length;
  return [{id:row.id,score,fields:fields.filter((_,i)=>hits[i].length>0).map(f=>f.title)}];
 }).sort((a,b)=>b.score-a.score||b.id-a.id);
 return {hits:ranked.slice(0,8).map(({id,fields})=>({id,fields})),count:ranked.length};
}
