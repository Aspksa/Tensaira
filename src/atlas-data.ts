/** Pure helpers for grouping actual user records rather than decorative dots. */
export type Entry = {
 id:number;category:string;title:string;body:string;demo:boolean;
 pinned?:boolean;lesson?:'active'|'cancelled'|null;
 import_source?:string|null;import_path?:string|null;
};
export type Edge = {source_id:number;target_id:number;kind:'wiki'};
export type Unresolved = {source_id:number;title:string;reason:'ambiguous'|'missing';candidates?:number[]};
export type Graph = {edges:Edge[];unresolved:Unresolved[]};
export type Bucket = {key:string;label:string;items:Entry[]};

export function byCategory(entries:Entry[]){
 const byName=new Map<string,Entry[]>();
 for(const entry of entries){
  const list=byName.get(entry.category);
  if(list)list.push(entry);else byName.set(entry.category,[entry]);
 }
 return byName;
}
export function densityLayout(groups:ReadonlyArray<readonly [string,string]>,rows:Map<string,Entry[]>){
 const weights=groups.map(([name])=>Math.sqrt(rows.get(name)?.length||0));
 const sum=weights.reduce((a,b)=>a+b,0),n=groups.length;
 const equal=360/n;
 // A floor protects small/empty sectors; square roots limit large outliers.
 const widths=weights.map(w=>sum?equal*.82+360*.18*w/sum:equal);
 let bearing=-90-widths[0]/2;
 return groups.map(([name,color],i)=>{
  const width=widths[i],start=bearing;
  bearing+=width;
  return {name,color,width,start:start*Math.PI/180,a:(start+width/2)*Math.PI/180,count:rows.get(name)?.length||0};
 });
}
export function sourceBucket(entry:Entry){
 if(entry.lesson)return {key:'lessons',label:'Уроки Тэнсайры'};
 const file=entry.import_path;
 if(!file)return {key:'notes',label:'Записи'};
 const segments=file.split('/');segments.pop();
 const parent=segments.join('/');
 const source=entry.import_source||'Импорт';
 return {key:JSON.stringify([source,parent]),label:parent?source+' / '+parent:source};
}
export function buckets(entries:Entry[],limit=6):Bucket[]{
 const bySource=new Map<string,Bucket>();
 for(const entry of entries){
  const {key,label}=sourceBucket(entry);
  const known=bySource.get(key);
  if(known)known.items.push(entry);else bySource.set(key,{key,label,items:[entry]});
 }
 const list=[...bySource.values()].sort((a,b)=>Number(b.key==='lessons')-Number(a.key==='lessons')||b.items.length-a.items.length||a.label.localeCompare(b.label,'ru'));
 if(list.length<=limit)return list;
 return [...list.slice(0,limit-1),{key:'more',label:'Другие группы',items:list.slice(limit-1).flatMap(x=>x.items)}];
}
