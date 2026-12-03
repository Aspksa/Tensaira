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
export function clusterNodes(rows:Entry[],priority:Set<number>,detailed:boolean,overview=false){
 const normal=detailed?30:rows.length>14?14:Math.min(12,rows.length);
 const heads=rows.filter(row=>priority.has(row.id));
 const capacity=overview?Math.max(3,heads.length):Math.max(normal,heads.length);
 const selected=new Set(heads.map(row=>row.id));
 for(const row of rows){
  if(selected.size>=capacity)break;
  if(row.pinned&&!row.demo)selected.add(row.id);
 }
 if(!overview){
  for(const row of rows){
   if(selected.size>=capacity)break;
   selected.add(row.id);
  }
 }
 const chosen=heads.concat(rows.filter(row=>selected.has(row.id)&&!priority.has(row.id)));
 return {chosen,remaining:rows.filter(row=>!selected.has(row.id))};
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

export function mapTier(zoom:number):'overview'|'stars'|'names'{
 return zoom<1.23?'overview':zoom<1.58?'stars':'names';
}
export function cameraFrame(zoom:number,x:number,y:number,panX:number,panY:number){
 const tx=panX-x*zoom,ty=panY-y*zoom;
 return {
  scene:{x:tx,y:ty,zoom},far:{x:tx*.092,y:ty*.092,zoom:1+(zoom-1)*.056},
  near:{x:tx*.25,y:ty*.25,zoom:1+(zoom-1)*.17},
 };
}
export function cloudChoreography(begin:number,hits:number,sent?:number,received?:number,saved?:number){
 const launch=begin+610,startBranch=(index:number)=>launch+index*66;
 const scanEnds=hits?startBranch(hits-1)+500:launch+90;
 const toModel=sent===undefined?undefined:Math.max(sent,scanEnds+40);
 const fromModel=received===undefined?undefined:Math.max(received,toModel===undefined?scanEnds:toModel+675);
 const toChat=fromModel===undefined?undefined:fromModel+520;
 const toDisk=saved===undefined?undefined:Math.max(saved,toChat===undefined?scanEnds+65:toChat+560);
 return {startBranch,scanEnds,toModel,fromModel,toChat,toDisk};
}
export function nebulaShape(index:number,count:number){
 const radius=Math.min(71,29+Math.log2(1+count)*6);
 const tilt=-48+noise(index*11+248)*97;
 const shapes=[
  [[-12,-10,1.58,.71],[18,10,1.04,.61],[-23,13,.67,.91]],
  [[1,0,1.35,1.16],[-13,4,.78,.62],[24,-9,.72,.52]],
  [[-20,13,1.48,.57],[16,-6,1.24,.68],[5,-16,.71,.62]],
  [[1,-10,1.46,.72],[-19,15,1.04,.66],[24,3,.69,.73]],
 ];
 return {tilt,lobes:shapes[index%shapes.length].map(([x,y,rx,ry])=>({x,y,rx:radius*rx,ry:radius*ry}))};
}
