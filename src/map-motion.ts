const ns='http://www.w3.org/2000/svg';
const running=new WeakMap<SVGGElement,()=>void>();
export type BeamRoute={path:SVGPathElement;start:number;duration:number;size?:number};
type Wave={ring:SVGCircleElement;start:number;duration:number;from:number;to:number};
type Point={x:number;y:number};
const clamp=(value:number)=>Math.max(0,Math.min(1,value));

function shape<K extends keyof SVGElementTagNameMap>(tag:K,parent:SVGElement,attrs:Record<string,string|number>){
 const node=document.createElementNS(ns,tag);
 for(const [key,value] of Object.entries(attrs))node.setAttribute(key,String(value));
 parent.append(node);return node;
}

export function makeWave(group:SVGGElement,x:number,y:number,start:number,from:number,to:number,duration=720){
 const ring=shape('circle',group,{class:'brain-wave',cx:x,cy:y,r:from,opacity:0});
 return {ring,start,duration,from,to};
}

function prepareBeam(route:BeamRoute,layer:SVGGElement){
 const color=['sky','mint','violet'].find(name=>route.path.classList.contains(name))||'gold';
 const beam=shape('g',layer,{class:'energy-beam '+color,opacity:0});
 const ribbons=[.32,.59,.79,1].map((_,i)=>shape('path',beam,{class:'energy-tail tail-'+i}));
 const tip=shape('g',beam,{class:'energy-tip'});
 const size=route.size??1;
 shape('ellipse',tip,{class:'energy-halo',rx:13*size,ry:7*size});
 shape('ellipse',tip,{class:'energy-glow',rx:7.7*size,ry:3.9*size});
 shape('ellipse',tip,{class:'energy-core',rx:4.7*size,ry:2.2*size});
 const length=route.path.getTotalLength(),samples=Math.max(16,Math.ceil(length/4));
 // Sample once per route, not every frame. All fragments follow the same curve.
 const points=Array.from({length:samples+1},(_,i)=>route.path.getPointAtLength(length*i/samples));
 const tail=Math.min(.62,72*size/Math.max(1,length));
 const at=(ratio:number):Point=>{
  const sample=clamp(ratio)*samples,i=Math.floor(sample),a=points[i],b=points[Math.min(samples,i+1)],f=sample-i;
  return {x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f};
 };
 return {...route,beam,ribbons,tip,tail,at};
}

const tailStops=[0,.28,.52,.76,1];
const format=({x,y}:Point)=>x.toFixed(1)+' '+y.toFixed(1);

/** Build reusable finite-duration beams around real event times; never rerun on redraw. */
export function animateMapLayer(group:SVGGElement,packets:BeamRoute[],waves:Wave[],reduce:MediaQueryList){
 running.get(group)?.();
 if(reduce.matches||!group.isConnected){
  for(const wave of waves)wave.ring.remove();
  return;
 }
 const now=performance.now();
 const items=packets.filter(p=>p.start+p.duration+200>now).map(p=>prepareBeam(p,group));
 let pending:number|undefined;
 const clear=()=>{
  if(pending!==undefined)cancelAnimationFrame(pending);
  items.forEach(item=>item.beam.remove());
  waves.forEach(wave=>wave.ring.remove());
  running.delete(group);
 };
 const frame=(at:number)=>{
  if(reduce.matches||!group.isConnected){clear();return}
  let active=false;
  for(const item of items){
   const elapsed=at-item.start;
   active ||= elapsed<item.duration+200;
   if(elapsed<0||elapsed>=item.duration+200){
    item.beam.setAttribute('opacity','0');continue;
   }
   const progress=clamp(elapsed/item.duration);
   const fade=elapsed<item.duration?Math.min(elapsed/90,1):clamp(1-(elapsed-item.duration)/200);
   item.beam.setAttribute('opacity',fade.toFixed(3));
   const tailLength=item.tail*(elapsed>item.duration?fade:1);
   const begin=Math.max(0,progress-tailLength);
   for(const [i,ribbon] of item.ribbons.entries()){
    const low=begin+(progress-begin)*tailStops[i],high=begin+(progress-begin)*tailStops[i+1];
    let d='M'+format(item.at(low));
    for(let n=1;n<=5;n++)d+=' L'+format(item.at(low+(high-low)*n/5));
    ribbon.setAttribute('d',d);
   }
   const tip=item.at(progress),before=item.at(progress-.008),after=item.at(progress+.008);
   const angle=Math.atan2(after.y-before.y,after.x-before.x)*180/Math.PI;
   item.tip.setAttribute('transform','translate('+format(tip)+') rotate('+angle.toFixed(1)+')');
  }
  for(const {ring,start,duration,from,to} of waves){
   const t=(at-start)/duration;
   active ||= t<1;
   ring.setAttribute('r',String(from+(to-from)*clamp(t)));
   ring.setAttribute('opacity',String(t<0||t>=1?0:(1-t)**1.5*.85));
  }
  if(active)pending=requestAnimationFrame(frame);else clear();
 };
 if(items.length||waves.length){running.set(group,clear);frame(now)}
}
