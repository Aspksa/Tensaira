import type {Entry} from './atlas-data';

const sky=[
 [-155,-122,'#f1cb78'],[-244,-210,'#ffdb85'],[175,-139,'#f6ae66'],
 [-222,113,'#ee869e'],[-129,167,'#f998ab'],[230,143,'#a9a0ff'],
 [226,-54,'#ffc079'],[-65,-221,'#f9d989'],[123,182,'#c4abff'],
 [160,-236,'#f4af75'],[-233,19,'#ff99b1'],[225,235,'#b4a8f4'],
] as const;
export function skyPoint(index:number){
 const [x,y,color]=sky[index%sky.length];
 return {x,y,color};
}
export function clusterNodes(rows:Entry[],priority:Set<number>,detailed:boolean){
 const normal=detailed?30:rows.length>14?14:Math.min(12,rows.length);
 const heads=rows.filter(row=>priority.has(row.id));
 const chosen=heads.concat(rows.filter(row=>!priority.has(row.id)).slice(0,Math.max(0,normal-heads.length)));
 const shown=new Set(chosen.map(row=>row.id));
 return {chosen,remaining:rows.filter(row=>!shown.has(row.id))};
}
/** Stable variation in the background does not represent memory records. */
export function noise(i:number){
 let x=Math.imul(i+1,0x9e3779b1);
 x^=x>>>15;x=Math.imul(x,0x85ebca6b);x^=x>>>13;
 return (x>>>0)/4294967296;
}
export function starPoint(i:number,group:number,detailed:boolean){
 const angle=i*2.39996323+group*.78;
 const r=((detailed?14:15)*Math.sqrt(i+1)+7)*(.78+noise(i*7+group*57)*.37);
 const stretch=.65+noise(i+group*73)*.24;
 const x=Math.cos(angle)*r*1.04,y=Math.sin(angle)*r*stretch;
 const scale=Math.max(1,24/Math.hypot(x,y));
 return {x:x*scale,y:y*scale,shine:noise(i*3+group*77)};
}
export const shot=(n:number)=>Math.round(n*10)/10;
