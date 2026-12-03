import './style.css';
const groups = [
 ['Память','#deb474'],['Знания','#75d1c4'],['Навыки','#9baceb'],['Опыт','#d18f9e'],
 ['Личность','#c7a2eb'],['Документы','#87becd'],['Проекты','#f0c687'],['Решения','#a8cca5'],
 ['Идеи','#ec9b6b'],['Задачи','#a9b5de'],['Истории','#d2a4c7'],['Связи','#86c9b8'],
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
function draw(){
 const list=visible();svg.replaceChildren();
 const defs=svgNode('defs');const rad=svgNode('radialGradient',{id:'halo'},defs);
 svgNode('stop',{offset:'0%','stop-color':'#bd9050','stop-opacity':'.19'},rad);svgNode('stop',{offset:'100%','stop-color':'#bd9050','stop-opacity':'0'},rad);
 const p=svgNode('g',{transform:'translate(380 331)'});
 const focusIndex=groups.findIndex(([n])=>n===focusGroup), angle=focusIndex*Math.PI/6-Math.PI/2;
 const [cx,cy]=pt(focusIndex<0?0:100,angle);
 const g=svgNode('g',{transform:'scale('+zoom+') translate('+(-cx)+' '+(-cy)+')'},p);
 svgNode('circle',{r:166,fill:'url(#halo)'},g);
 for(const r of [69,91,117,166,224,266,280,302]) svgNode('circle',{r,class:r===91?'orbit inner':'orbit'},g);
 for(let i=0;i<96;i++){
  const a=i*Math.PI/48; const [x1,y1]=pt(296,a),[x2,y2]=pt(i%4===0?305:300,a);
  svgNode('line',{x1,y1,x2,y2,class:'orbit'},g)
 }
 for(const [i,[name,color]] of groups.entries()){
  const a=i*Math.PI/6-Math.PI/2, inGroup=list.filter(x=>x.category===name), on=(!category.value||category.value===name)&&(!search.value.trim()||!!inGroup.length);
  const sector=svgNode('g',{class:'sector',opacity:on?1:.17},g);
  const [x1,y1]=pt(94,a),[x2,y2]=pt(258,a),[lx,ly]=pt(245,a);
  svgNode('line',{x1,y1,x2,y2,stroke:color,opacity:.2},sector);
  for(let j=0;j<24;j++){
   const [x,y]=pt(124+Math.floor(j/4)*13,a+((j%4)-1.5)*.064);
   svgNode('circle',{cx:x,cy:y,r:1.55,fill:color,opacity:.16+(j*7%5)*.035,'pointer-events':'none'},sector);
  }
  if(on) inGroup.slice(0,zoom>1.3||search.value?24:7).forEach((item,j)=>{
   const [x,y]=pt(124+Math.floor(j/4)*13,a+((j%4)-1.5)*.064);
   const picked=item.id===selected;
   if(picked)svgNode('line',{x1:x*.46,y1:y*.46,x2:x,y2:y,stroke:color,opacity:.65,'stroke-dasharray':'3 5'},sector);
   const dot=svgNode('g',{class:'point'},sector);
   svgNode('circle',{cx:x,cy:y,r:6.5,fill:'transparent'},dot);
   svgNode('circle',{cx:x,cy:y,r:picked?5.2:3.05,fill:color,stroke:picked?'#fff':'none'},dot);
   svgNode('title',{},dot).textContent=item.title;
   active(dot,item.title,()=>{selected=item.id;render()});
  });
  const control=svgNode('g',{class:'orbit-label'},sector);
  svgNode('circle',{cx:x2,cy:y2,r:3.6,fill:color},control);
  svgNode('text',{x:lx,y:ly-10,fill:color,'text-anchor':'middle',class:'label'},control).textContent=name.toUpperCase();
  active(control,'Раздел '+name,()=>focus(name));
  for(let j=0;j<4;j++){
   const [x,y]=pt(280,a+(j-1.5)*.066);
   svgNode('circle',{cx:x,cy:y,r:5.7,fill:'#131721',stroke:color,opacity:.48},sector);
   svgNode('circle',{cx:x,cy:y,r:1.2,fill:color,opacity:.65},sector);
  }
 }
 const core=svgNode('g',{class:'core'},g);
 svgNode('circle',{r:55,fill:'#141017',stroke:'#9d794b'},core);
 svgNode('circle',{r:46,fill:'none',stroke:'#664e36','stroke-dasharray':'1 5'},core);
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
 html('h3','Откройте созвездие',detail);html('p','Выберите сектор или точку. Первые записи — демонстрационные, свои можно добавить кнопкой «+ Запись».',detail);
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
