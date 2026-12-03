const ns='http://www.w3.org/2000/svg';
const running=new WeakMap<SVGGElement,number>();
type Packet={path:SVGPathElement;start:number;duration:number};
type Wave={ring:SVGCircleElement;start:number;duration:number;from:number;to:number};
const clamp=(value:number)=>Math.max(0,Math.min(1,value));

export function makeWave(group:SVGGElement,x:number,y:number,start:number,from:number,to:number,duration=720):Wave{
 const ring=document.createElementNS(ns,'circle');
 ring.setAttribute('class','brain-wave');ring.setAttribute('cx',String(x));ring.setAttribute('cy',String(y));
 ring.setAttribute('r',String(from));ring.setAttribute('opacity','0');
 group.append(ring);
 return {ring,start,duration,from,to};
}

/** Accommodate SVG redraws by using event times instead of restarting their animations. */
export function animateMapLayer(group:SVGGElement,packets:Packet[],waves:Wave[],reduce:MediaQueryList){
 const earlier=running.get(group);
 if(earlier!==undefined)cancelAnimationFrame(earlier);
 running.delete(group);
 if(reduce.matches||!group.isConnected)return;
 const now=performance.now();
 const items=packets.filter(p=>p.start+p.duration+130>now).map(p=>{
  const dots=Array.from({length:5},(_,i)=>{
   const dot=document.createElementNS(ns,'circle');
   const color=p.path.classList.contains('sky')?' sky':p.path.classList.contains('mint')?' mint':'';
   dot.setAttribute('class','brain-packet'+(i?' brain-tail':'')+color);
   dot.setAttribute('r',String(i===0?3.5:Math.max(.7,2.4-i*.38)));
   dot.setAttribute('opacity','0');
   group.append(dot);return dot;
  });
  return {...p,length:p.path.getTotalLength(),dots};
 });
 const clear=()=>{
  for(const item of items)for(const dot of item.dots)dot.remove();
  for(const wave of waves)wave.ring.remove();
  running.delete(group);
 };
 const frame=(at:number)=>{
  if(reduce.matches||!group.isConnected){clear();return}
  let active=false;
  for(const item of items){
   const elapsed=at-item.start;
   active ||= elapsed<item.duration+130;
   for(const [i,dot] of item.dots.entries()){
    const progress=(elapsed-i*29)/item.duration;
    if(progress<0||progress>=1){dot.setAttribute('opacity','0');continue}
    const pos=item.path.getPointAtLength(item.length*clamp(progress));
    dot.setAttribute('cx',String(pos.x));dot.setAttribute('cy',String(pos.y));
    dot.setAttribute('opacity',String(Math.min(progress*15,(1-progress)*14,1)*(1-i*.17)));
   }
  }
  for(const {ring,start,duration,from,to} of waves){
   const t=(at-start)/duration;
   active ||= t<1;
   ring.setAttribute('r',String(from+(to-from)*clamp(t)));
   ring.setAttribute('opacity',String(t<0||t>=1?0:(1-t)**1.5*.85));
  }
  if(active)running.set(group,requestAnimationFrame(frame));else clear();
 };
 if(items.length||waves.length)frame(now);
}
