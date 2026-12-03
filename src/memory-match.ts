import type {Entry} from './atlas-data';

const common=new Set(('чтобы когда какое какие какой какая почему зачем сколько '+
 'можешь можно нужно надо пожалуйста привет спасибо расскажи покажи сделай найди '+
 'посмотри объясни проверь вспомни найди это если здесь тогда будет были есть ещё '+
 'очень хочу меня мой мои моё моя для над под при про мне что как где кто чем '+
 'the and are can could you your from please show tell me how what where when about is')
 .replace(/ё/g,'е').split(' '));
const normal=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/ё/g,'е');
const wordPattern=/[\p{L}\p{N}\p{M}]+/gu;
const isSignal=(word:string)=>(word.length>=3||/^[0-9]{2}$/.test(word))&&!common.has(word);
// Only strip common Russian inflection endings, not derivational suffixes.
// Exact matching stays available and outranks this approximate key.
function stem(word:string){
 if(word.length<5||!/^[а-я]+$/.test(word))return word;
 const base=word.replace(/(?:иями|ями|ами|ого|его|ому|ему|ыми|ими|иях|ям|ам|ях|ах|ов|ев|ей|ом|ем|ой|ою|ею|ый|ий|ая|яя|ое|ее|ые|ие|ую|юю|ия|ию|ии|а|я|у|ю|ы|и|е|о)$/, '');
 return base.length>=4?base:word;
}

const fieldNames=['название','текст','путь файла','источник'] as const;
type HitKind='exact'|'form'|'typo';
type Occurrence={field:number;offset:number;end:number};
type Posting=Map<Entry,Occurrence[]>;
type Corpus={exact:Map<string,Posting>;forms:Map<string,Posting>;size:number};
export type MemoryHit={
 id:number;fields:string[];words:string[];kinds:HitKind[];excerpt?:string;
};
const knownCorpora=new WeakMap<readonly Entry[],Corpus>();

function add(index:Map<string,Posting>,key:string,row:Entry,occurrence:Occurrence){
 let posting=index.get(key);
 if(!posting)index.set(key,posting=new Map());
 let spots=posting.get(row);
 if(!spots)posting.set(row,spots=[]);
 if(!spots.some(x=>x.field===occurrence.field))spots.push(occurrence);
}
function indexCorpus(rows:readonly Entry[]){
 const cached=knownCorpora.get(rows);if(cached)return cached;
 const corpus:Corpus={exact:new Map(),forms:new Map(),size:0};
 for(const row of rows){
  if(row.demo||row.lesson==='cancelled')continue;
  corpus.size++;
  [row.title,row.body,row.import_path||'',row.import_source||''].forEach((value,field)=>{
   const seen=new Set<string>();
   for(const hit of value.matchAll(wordPattern)){
    const word=normal(hit[0]);if(!isSignal(word)||seen.has(word))continue;
    seen.add(word);
    const spot={field,offset:hit.index,end:hit.index+hit[0].length};
    add(corpus.exact,word,row,spot);
    if(/^[а-я]{4,}$/.test(word))add(corpus.forms,stem(word),row,spot);
   }
  });
 }
 knownCorpora.set(rows,corpus);return corpus;
}

const alphabets=['абвгдежзийклмнопрстуфхцчшщъыьэюя','abcdefghijklmnopqrstuvwxyz'];
function uniqueCorrection(word:string,exact:Corpus['exact']){
 if(word.length<6||word.length>24)return undefined;
 const alphabet=/^[а-я]+$/.test(word)?alphabets[0]:/^[a-z]+$/.test(word)?alphabets[1]:'';
 if(!alphabet)return undefined;
 let found:string|undefined;
 const ambiguous=(candidate:string)=>{
  if(candidate===word||!exact.has(candidate)||candidate===found)return false;
  if(found!==undefined)return true;
  found=candidate;return false;
 };
 for(let i=0;i<=word.length;i++){
  const left=word.slice(0,i),right=word.slice(i),rest=right.slice(1);
  if(i<word.length&&ambiguous(left+rest))return undefined;
  if(i+1<word.length&&ambiguous(left+word[i+1]+word[i]+word.slice(i+2)))return undefined;
  for(const char of alphabet){
   if(ambiguous(left+char+right)||(i<word.length&&ambiguous(left+char+rest)))return undefined;
  }
 }
 return found;
}
const fieldWeights=[1.55,1,1.3,1.15], kindWeights={exact:1,form:.72,typo:.52};
function excerpt(body:string,spot:Occurrence){
 // Include context around the actual hit, including deep in imported files.
 let start=Math.max(0,spot.offset-58),end=Math.min(body.length,Math.min(spot.offset+102, Math.max(spot.end+56,spot.offset+84)));
 if(start>0&&/[\uDC00-\uDFFF]/.test(body[start]))start--;
 if(end<body.length&&/[\uD800-\uDBFF]/.test(body[end-1]))end++;
 return (start?'…':'')+body.slice(start,end).replace(/\s+/gu,' ').trim()+(end<body.length?'…':'');
}

export function matchChatMemory(query:string,rows:readonly Entry[]){
 // Snapshots are immutable; the caller replaces the array on add/reimport.
 const keys=[...new Set((normal(query).match(wordPattern)||[]).filter(isSignal))].slice(0,40);
 if(!keys.length)return {hits:[] as MemoryHit[],count:0};
 const {exact,forms,size}=indexCorpus(rows);
 const ranked=new Map<Entry,{fields:Set<number>;weights:Map<string,number>;matched:Set<string>;kinds:Set<HitKind>;score:number;
  snippet?:{spot:Occurrence;weight:number};covered:number}>();
 let correctionAttempts=0;
 for(const word of keys){
  const literal=exact.get(word),family=forms.get(stem(word));
  const corrected=!literal&&!family&&correctionAttempts++<8?uniqueCorrection(word,exact):undefined;
  const variants=corrected?exact.get(corrected):undefined;
  const choices=new Map<Entry,Map<number,{spot:Occurrence;kind:HitKind}>>();
  for(const [posting,kind] of [[literal,'exact'],[family,'form'],[variants,'typo']] as const){
   for(const [row,spots] of posting||[]){
    let fields=choices.get(row);if(!fields)choices.set(row,fields=new Map());
    for(const spot of spots)if(!fields.has(spot.field))fields.set(spot.field,{spot,kind});
   }
  }
  const rarity=1+Math.min(2,Math.log((1+size)/(1+choices.size)));
  for(const [row,matches] of choices){
   let result=ranked.get(row);
   if(!result)ranked.set(row,result={fields:new Set(),weights:new Map(),matched:new Set(),kinds:new Set(),score:0,covered:0});
   // Exact/form may find the same source word for two query inflections.
   // Count a grammatical family only once so it cannot crowd out a second concept.
   const wordFamily=stem(word);
   result.matched.add(word);
   let best=0;
   for(const {spot,kind} of matches.values()){
    const weight=fieldWeights[spot.field]*kindWeights[kind]*rarity;
    best=Math.max(best,weight);
    result.fields.add(spot.field);result.kinds.add(kind);
    if(spot.field===1&&(!result.snippet||weight>result.snippet.weight))result.snippet={spot,weight};
   }
   const previous=result.weights.get(wordFamily);
   if(previous===undefined)result.covered++;
   if(best>(previous??0)){
    result.score+=best-(previous??0);result.weights.set(wordFamily,best);
   }
  }
 }
 const list=[...ranked].sort(([ar,a],[br,b])=>b.covered-a.covered||b.score-a.score||br.id-ar.id);
 return {count:list.length,hits:list.slice(0,8).map(([row,hit]):MemoryHit=>({
  id:row.id,fields:fieldNames.filter((_,i)=>hit.fields.has(i)),
  words:[...hit.matched].slice(0,5),kinds:[...hit.kinds],
  ...(hit.snippet?{excerpt:excerpt(row.body,hit.snippet.spot)}:{})
 }))};
}
