import './style.css';
const groups = [
 ['Память','#e7b471'],['Знания','#68dbce'],['Навыки','#75a9f4'],['Опыт','#c692ed'],
 ['Личность','#63dccc'],['Документы','#8cc3e9'],['Проекты','#e9b377'],['Решения','#91cfaf'],
 ['Идеи','#9084ed'],['Задачи','#9ebbe3'],['Истории','#e5a0ad'],['Связи','#66d6ba'],
] as const;
type Entry = {id:number;category:string;title:string;body:string;demo:boolean};
type Message = {id:number;body:string;created_at:string};
function el<T extends HTMLElement>(id:string) {return document.getElementById(id) as T}
const svg = document.querySelector<SVGSVGElement>('#map')!, search=el<HTMLInputElement>('query'), category=el<HTMLSelectElement>('category');
const dialog=el<HTMLDialogElement>('dialog'), form=el<HTMLFormElement>('entry');
let entries:Entry[]=[], messages:Message[]=[], zoom=1, selected:number|null=null, focusGroup:string|null=null;
let noticeTimer:number|undefined;
function notice(message:string){el('notice').textContent=message;window.clearTimeout(noticeTimer);noticeTimer=window.setTimeout(()=>el('notice').textContent='',4700)}
async function api<T>(path:string,data?:unknown):Promise<T>{
 const res=await fetch(path,data===undefined?undefined:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
 if(!res.ok){const err=await res.json().catch(()=>({}));throw Error(err.error||'Не удалось выполнить запрос')}
 return res.json()
}
function svgNode<K extends keyof SVGElementTagNameMap>(tag:K,attrs:Record<string,string|number>={},parent:SVGElement=svg){
 const n=document.createElementNS('http://www.w3.org/2000/svg',tag);
 Object.entries(attrs).forEach(([k,v])=>n.setAttribute(k,String(v)));parent.append(n);return n;
}
function html<K extends keyof HTMLElementTagNameMap>(tag:K,value:string,parent:HTMLElement){
 const n=document.createElement(tag);n.textContent=value;parent.append(n);return n;
}
function active(n:SVGElement,label:string,fn:()=>void){
 n.setAttribute('role','button');n.setAttribute('tabindex','0');n.setAttribute('aria-label',label);
 n.addEventListener('click',fn);n.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();fn()}});
}
const pt=(r:number,a:number)=>[r*Math.cos(a),r*Math.sin(a)] as const;
const visible=()=>{const q=search.value.trim().toLocaleLowerCase('ru'); return entries.filter(x=>(!category.value||x.category===category.value)&&(!q||(x.title+' '+x.body).toLocaleLowerCase('ru').includes(q)))};
function focus(name:string){category.value=category.value===name?'':name;focusGroup=category.value||null;zoom=focusGroup?1.42:1;selected=null;render()}
const radian=Math.PI/180;
const widths=[30,22,32,26,52,29,25,24,39,22,22,37] as const;
const depths=[8,6,7,5,11,8,7,5,9,6,5,7] as const;
let bearing=-90-widths[0]/2;
const layout=groups.map(([name,color],i)=>{
 const width=widths[i], start=bearing;
 bearing+=width;
 return {name,color,width,depth:depths[i],start:start*radian,a:(start+width/2)*radian};
});
const glyphs=[
 'M-3 -2C-3 -4 3 -4 3 -2V2C3 4-3 4-3 2ZM-3 -2C-3 0 3 0 3-2',
 'M-4 -3H-1L0 -2L1 -3H4V3H1L0 4L-1 3H-4ZM0 -2V4',
 'M0 -4L1 -1L4 0L1 1L0 4L-1 1L-4 0L-1 -1Z',
 'M-3 3V0M0 3V-2M3 3V-4',
 'M0 -3A3 3 0 1 1 0 3A3 3 0 1 1 0 -3M-1 1L1 -1',
 'M-3 -4H1L3 -2V4H-3ZM-1 0H1M-1 2H1',
 'M-4 -2H-1L0 -3H4V3H-4Z',
 'M-3 0L-1 2L3 -2',
 'M-2 2L-3 -1L-1 -3H1L3 -1L2 2ZM-1 4H1',
 'M-3 -3H3V3H-3ZM-2 0L-1 1L2 -1',
 'M-4 -3H4V2H0L-2 4V2H-4Z',
 'M-3 -1L-1 -3H2V-1M3 1L1 3H-2V1M-1 1L1 -1',
] as const;
const polar=(r:number,a:number)=>pt(r,a).map(v=>Math.round(v*100)/100).join(' ');
const arc=(r:number,a:number,b:number)=>'M'+polar(r,a)+' A'+r+' '+r+' 0 0 1 '+polar(r,b);
function draw(){
 const list=visible();svg.replaceChildren();
 const defs=svgNode('defs');const rad=svgNode('radialGradient',{id:'halo'},defs);
 svgNode('stop',{offset:'0%','stop-color':'#bd9050','stop-opacity':'.24'},rad);
 svgNode('stop',{offset:'100%','stop-color':'#bd9050','stop-opacity':'0'},rad);
 const p=svgNode('g',{transform:'translate(380 331)'});
 const target=layout.find(group=>group.name===focusGroup);
 const [cx,cy]=target?pt(112,target.a):[0,0];
 const g=svgNode('g',{transform:'scale('+zoom+') translate('+(-cx)+' '+(-cy)+')'},p);
 svgNode('circle',{r:168,fill:'url(#halo)'},g);
 for(const r of [69,91,117,166,224,266,280,302]) svgNode('circle',{r,class:r===91?'orbit inner':'orbit'},g);
 for(let i=0;i<120;i++){
  const a=i*Math.PI/60;const [x1,y1]=pt(296,a),[x2,y2]=pt(i%5===0?304:299,a);
  svgNode('line',{x1,y1,x2,y2,class:'orbit'},g);
 }
 for(const [i,{name,color,width,depth,start,a}] of layout.entries()){
  const inGroup=list.filter(x=>x.category===name), on=(!category.value||category.value===name)&&(!search.value.trim()||!!inGroup.length);
  const sector=svgNode('g',{class:'sector',opacity:on?1:.17,'data-width':width},g);
  sector.style.setProperty('--sector',color);
  const grid=svgNode('g',{'pointer-events':'none'},sector);
  const columns=Math.max(4,Math.round(width/3.5)), half=(width/2-3)*radian;
  const inner=128+(i*7%5)*3, outer=inner+(depth-1)*7.6;
  const cell=(col:number,row:number)=>[inner+row*7.6,a-half+2*half*(col+.5)/columns] as const;
  svgNode('path',{d:arc(outer+7,start+2*radian,start+(width-2)*radian),class:'sector-arc'},grid);
  svgNode('path',{d:'M'+polar(95,a)+' L'+polar(inner-8,a),class:'sector-spoke'},grid);
  for(let row=0;row<depth;row++)for(let col=0;col<columns;col++){
   const [x,y]=pt(...cell(col,row));
   svgNode('circle',{cx:x,cy:y,r:1.55+(row+col)%3*.2,fill:color,opacity:.22+(row*7+col*3)%9*.035},grid);
  }
  const slots=Math.min(columns-1,Math.floor(width/4.5));
  // Keep the map a sample, but leave all matching records available in the results list.
  const limit=zoom>1.3||search.value?slots*2:slots;
  const shown=inGroup.slice(0,limit);
  const chosen=inGroup.find(item=>item.id===selected);
  if(chosen&&!shown.some(item=>item.id===chosen.id))shown.splice(Math.max(0,limit-1),1,chosen);
  const routes=svgNode('g',{'pointer-events':'none'},sector);
  const records=svgNode('g',{},sector);
  if(on) shown.forEach((item,j)=>{
   const row=(j*3+Math.floor(j/slots)*2+i)%depth;
   const col=(j%slots+Math.floor((columns-slots)/2))%columns;
   const [r,theta]=cell(col,row),[x,y]=pt(r,theta);
   const pinAngle=a+((j%slots+.5)/slots-.5)*(width-3)*radian;
   const pinR=j>=slots?292:267+(j%3===0?4:0);
   const [px,py]=pt(pinR,pinAngle);
   const d='M'+polar(71,a+(theta-a)*.64)+' Q'+polar(r*.8,theta)+' '+polar(r,theta)
    +' C'+polar(r+30,theta)+' '+polar(pinR-30,pinAngle)+' '+polar(pinR,pinAngle);
   const picked=item.id===selected;
   const line=svgNode('path',{d,class:'record-link'+(picked?' picked':'')},routes);
   if(picked&&!window.matchMedia('(prefers-reduced-motion: reduce)').matches){
    const pulse=svgNode('circle',{r:2.2,fill:color,class:'signal'},routes);
    svgNode('animateMotion',{path:d,dur:'2.8s',repeatCount:'indefinite'},pulse);
   }
   for(const kind of ['star','pin'] as const){
    const node=svgNode('g',{class:(kind==='star'?'point':'orbit-pin')+(picked?' picked':''),
     transform:'translate('+(kind==='star'?x+' '+y:px+' '+py)+')','data-key':kind+'-'+item.id},records);
    if(kind==='star'){
     svgNode('circle',{r:7,fill:'transparent'},node);
     svgNode('circle',{r:picked?4.4:3.05,class:'star-fill'},node);
    }else{
     svgNode('circle',{r:8.6,class:'pin-ring'},node);
     svgNode('path',{d:glyphs[i],class:'pin-glyph'},node);
    }
    svgNode('title',{},node).textContent=item.title;
    active(node,(kind==='pin'?'На орбите: ':'')+item.title,()=>{
     const key=node.getAttribute('data-key');selected=item.id;render();
     svg.querySelector<SVGElement>('[data-key="'+key+'"]')?.focus({preventScroll:true});
    });
    node.addEventListener('pointerenter',()=>line.classList.add('hot'));
    node.addEventListener('focus',()=>line.classList.add('hot'));
    node.addEventListener('pointerleave',()=>line.classList.remove('hot'));
    node.addEventListener('blur',()=>line.classList.remove('hot'));
   }
  });
  const control=svgNode('g',{class:'orbit-label',transform:'translate('+polar(234,a)+')'},sector);
  svgNode('rect',{x:-36,y:-11,width:72,height:22,rx:4,fill:'transparent'},control);
  svgNode('text',{x:0,y:3,fill:color,'text-anchor':'middle',class:'label'},control).textContent=name.toUpperCase();
  active(control,'Раздел '+name,()=>focus(name));
 }
 const core=svgNode('g',{class:'core'},g);
 svgNode('circle',{r:73,class:'core-aura'},core);
 svgNode('circle',{r:55,fill:'#13121b',stroke:'#c89b5c'},core);
 svgNode('circle',{r:45,fill:'none',stroke:'#9a764b','stroke-dasharray':'1 5'},core);
 svgNode('path',{d:'M0 -22 Q4 -4 22 0 Q4 4 0 22 Q-4 4 -22 0 Q-4 -4 0 -22Z',fill:'#edc688'},core);
 svgNode('text',{x:0,y:37,'text-anchor':'middle',class:'core-label'},core).textContent='ЯДРО';
 active(core,'Ядро: общий вид',reset);
 el('counts').textContent=list.length+' / '+entries.length+' записей';
 el('mode').textContent=zoom===1?'ОБЩИЙ ВИД':Math.round(zoom*100)+'%';
}
function render(){
 draw();const detail=el('detail');detail.replaceChildren();
 const entry=visible().find(x=>x.id===selected);
 if(entry){
  html('div',(entry.demo?'ПРИМЕР • ':'')+entry.category.toUpperCase(),detail).className='eyebrow';
  html('h3',entry.title,detail);html('p',entry.body,detail);
  const back=html('button','Назад к списку',detail);back.type='button';back.onclick=()=>{category.value=entry.category;focusGroup=entry.category;selected=null;render()};return;
 }
 if(category.value||search.value.trim()){
  const list=visible();html('h3',category.value||'Результаты поиска',detail);
  if(!list.length)html('p','Записей не найдено.',detail);
  const result=html('div','',detail);result.className='results';
  list.forEach(x=>{const b=html('button',x.title,result);b.type='button';b.onclick=()=>{selected=x.id;render()}});return;
 }
 html('h3','Откройте созвездие',detail);html('p','Выберите сектор, звезду или значок на внешней орбите. Первые записи — демонстрационные; свои можно добавить кнопкой «+ Запись».',detail);
}
function reset(){zoom=1;focusGroup=null;category.value='';search.value='';selected=null;render()}
function zoomBy(amount:number){zoom=Math.max(.85,Math.min(1.7,Math.round((zoom+amount)*100)/100));draw()}
function renderChat(){
 const box=el('messages');box.replaceChildren();
 if(!messages.length)html('p','Сохранённые мысли появятся здесь.',box).className='empty';
 messages.forEach(m=>{const n=html('p',m.body,box);n.className='bubble'});box.scrollTop=box.scrollHeight;
}
category.add(new Option('Все разделы',''));for(const [name,color] of groups){
 category.add(new Option(name,name));el<HTMLSelectElement>('entryCategory').add(new Option(name,name));
 const button=html('button',name,el('legend'));button.type='button';button.style.setProperty('--swatch',color);button.onclick=()=>focus(name);
}
search.oninput=()=>{selected=null;render()};category.onchange=()=>{selected=null;focusGroup=category.value||null;zoom=focusGroup?1.42:1;render()};
el('in').onclick=()=>zoomBy(.15);el('out').onclick=()=>zoomBy(-.15);el('reset').onclick=reset;
svg.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();zoomBy(e.deltaY<0?.12:-.12)},{passive:false});
el('new').onclick=()=>{el<HTMLSelectElement>('entryCategory').value=category.value||groups[0][0];dialog.showModal()};
el('closeDialog').onclick=()=>dialog.close();
form.onsubmit=async e=>{
 e.preventDefault();const button=form.querySelector<HTMLButtonElement>('[type=submit]')!;button.disabled=true;
 try{const item=await api<Entry>('/api/entries',Object.fromEntries(new FormData(form)));entries.push(item);dialog.close();form.reset();search.value='';category.value=item.category;focusGroup=item.category;zoom=1.42;selected=item.id;render();notice('Запись сохранена в SQLite')}
 catch(err){notice((err as Error).message)}finally{button.disabled=false}
};
el<HTMLFormElement>('chat').onsubmit=async e=>{
 e.preventDefault();const field=el<HTMLTextAreaElement>('message'), body=field.value.trim(), button=el('chat').querySelector<HTMLButtonElement>('button')!;if(!body)return;button.disabled=true;
 try{messages.push(await api<Message>('/api/messages',{body}));if(field.value.trim()===body)field.value='';renderChat()}
 catch(err){notice((err as Error).message)}finally{button.disabled=false}
};
render();renderChat();
Promise.all([api<Entry[]>('/api/entries'),api<Message[]>('/api/messages')]).then(([a,b])=>{entries=a;messages=b;render();renderChat()}).catch(e=>{notice(e.message);el('counts').textContent='База недоступна'});
