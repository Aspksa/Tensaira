import './style.css';
const groups = [
 ['Память','#e7b471'],['Знания','#68dbce'],['Навыки','#75a9f4'],['Опыт','#c692ed'],
 ['Личность','#63dccc'],['Документы','#8cc3e9'],['Проекты','#e9b377'],['Решения','#91cfaf'],
 ['Идеи','#9084ed'],['Задачи','#9ebbe3'],['Истории','#e5a0ad'],['Связи','#66d6ba'],
] as const;
type Entry = {id:number;category:string;title:string;body:string;demo:boolean;import_source?:string|null;import_path?:string|null};
type Message = {id:number;body:string;created_at:string;role?:'user'|'assistant';model?:string|null};
type CloudSettings = {configured:boolean;storage:'windows'|'session';key_source:'windows'|'env'|'session'|'none';key_warning?:string|null;saved_model:string};
type CatalogModel = {id:string;kind:string};
type Catalog = CloudSettings & {models:string[];other_models?:CatalogModel[];total_models?:number;error?:string};
type CloudEvent = {type:'saved'|'done';message:Message}|{type:'delta';text:string}|{type:'error';error:string};
type CloudPhase = 'offline'|'ready'|'connecting'|'streaming'|'done'|'error'|'stopped';
function el<T extends HTMLElement>(id:string) {return document.getElementById(id) as T}
const svg = document.querySelector<SVGSVGElement>('#map')!, search=el<HTMLInputElement>('query'), category=el<HTMLSelectElement>('category');
const dialog=el<HTMLDialogElement>('dialog'), form=el<HTMLFormElement>('entry');
const importDialog=el<HTMLDialogElement>('importDialog');
const demoToggle=el<HTMLInputElement>('hideDemo');
try{demoToggle.checked=localStorage.getItem('tensaira.hideDemo')==='true'}catch{/* optional preference */}
let entries:Entry[]=[], messages:Message[]=[], zoom=1, selected:number|null=null, focusGroup:string|null=null;
let noticeTimer:number|undefined;
let panX=0,panY=0, fullMap=false;
let camera:SVGGElement|undefined;
const LABEL_ZOOM=1.55, MAX_ZOOM=2.35;
const mapPane=el('mapPane'), expand=el<HTMLButtonElement>('expandMap');
const chatForm=el<HTMLFormElement>('chat'), chatField=el<HTMLTextAreaElement>('message');
const chatSubmit=el<HTMLButtonElement>('chatSubmit');
const chatNote=el('chatNote');
const settingsDialog=el<HTMLDialogElement>('cloudSettings');
const openSettings=el<HTMLButtonElement>('openCloudSettings'), closeSettings=el<HTMLButtonElement>('closeCloudSettings');
const keyInput=el<HTMLInputElement>('cloudKey'), keySave=el<HTMLButtonElement>('saveCloudKey');
const keyForget=el<HTMLButtonElement>('forgetCloudKey');
const modelSave=el<HTMLButtonElement>('saveDefaultModel'), modelSearch=el<HTMLInputElement>('modelSearch');
const keyPanel=el<HTMLDetailsElement>('keyPanel'), modelList=el<HTMLFieldSetElement>('modelList');
let activeModel='', draftModel='', catalogModels:string[]=[], lastCatalog:Catalog|null=null;
const settingsResult=el('settingsResult');
let cloudSettings:CloudSettings|null=null, readyCatalog=false, settingsBusy=false, catalogVersion=0;
let cloudController:AbortController|null=null, localSending=false, initialHistoryReady=false;
let catalogStatus='';
let cloudPhase:CloudPhase='offline';
const coreCaption:Record<CloudPhase,string>={offline:'ЯДРО',ready:'ЯДРО',connecting:'СВЯЗЬ',streaming:'ОТВЕТ',done:'ГОТОВО',error:'СБОЙ',stopped:'ПАУЗА'};
const motionOff=window.matchMedia('(prefers-reduced-motion: reduce)');
let drag:{id:number;x:number;y:number;ox:number;oy:number;scale:number}|null=null;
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
const shownEntries=()=>entries.filter(x=>!demoToggle.checked||!x.demo);
const visible=()=>{
 const q=search.value.trim().toLocaleLowerCase('ru');
 return shownEntries().filter(x=>(!category.value||x.category===category.value)
  &&(!q||(x.title+' '+x.body+' '+(x.import_path||'')+' '+(x.import_source||'')).toLocaleLowerCase('ru').includes(q)));
};
function showImportSource(entry:Entry,parent:HTMLElement){
 if(entry.import_path)html('p',entry.import_source+' / '+entry.import_path,parent).className='import-source';
}
demoToggle.onchange=()=>{
 try{localStorage.setItem('tensaira.hideDemo',String(demoToggle.checked))}catch{/* optional preference */}
 if(!visible().some(entry=>entry.id===selected))selected=null;
 render();
};
function setFocusGroup(name:string|null){
 focusGroup=name;zoom=name?1.42:1;panX=0;panY=0;
}
function focus(name:string){
 category.value=category.value===name?'':name;
 setFocusGroup(category.value||null);selected=null;render();
}
function updateCamera(){
 if(!camera)return;
 const target=layout.find(group=>group.name===focusGroup);
 const [cx,cy]=target?pt(112,target.a):[0,0];
 camera.style.transform='translate('+panX+'px,'+panY+'px) scale('+zoom+') translate('+(-cx)+'px,'+(-cy)+'px)';
 mapPane.classList.toggle('is-movable',zoom>1);
}
function coordinateScale(){
 const m=svg.getScreenCTM();
 return m&&m.a>0?m.a:1;
}
function setFullMap(enabled:boolean){
 fullMap=enabled;document.body.classList.toggle('atlas-expanded',enabled);
 expand.textContent=enabled?'Вернуть чат':'На весь экран';
 expand.setAttribute('aria-pressed',String(enabled));
 renderMapDetail();
}
function renderMapDetail(){
 const panel=el('mapDetail');panel.replaceChildren();
 const item=fullMap?visible().find(x=>x.id===selected):undefined;
 panel.hidden=!item;
 if(!item)return;
 const top=html('div','',panel);top.className='map-detail-top';
 html('span',item.category.toUpperCase(),top).className='eyebrow';
 const close=html('button','×',top);
 close.type='button';close.setAttribute('aria-label','Закрыть запись');
 close.onclick=()=>{selected=null;render();expand.focus()};
 html('h3',item.title,panel);showImportSource(item,panel);html('p',item.body,panel);
}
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
 const list=visible();
 if(!camera){
  const defs=svgNode('defs');const rad=svgNode('radialGradient',{id:'halo'},defs);
  svgNode('stop',{offset:'0%','stop-color':'#bd9050','stop-opacity':'.24'},rad);
  svgNode('stop',{offset:'100%','stop-color':'#bd9050','stop-opacity':'0'},rad);
  const pivot=svgNode('g',{transform:'translate(380 331)'});
  camera=svgNode('g',{class:'map-camera'},pivot);
 }
 const g=camera;g.replaceChildren();updateCamera();
 const labelSpecs:Array<{x:number;y:number;theta:number;item:Entry;color:string;picked:boolean}> = [];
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
  sector.classList.toggle('sector-open',on&&category.value===name);
  const grid=svgNode('g',{'pointer-events':'none'},sector);
  const columns=Math.max(4,Math.round(width/3.5)), half=(width/2-3)*radian;
  const inner=128+(i*7%5)*3, outer=inner+(depth-1)*7.6;
  const first=start+1.6*radian,last=start+(width-1.6)*radian;
  if(on){
   const outline=arc(outer+14,first,last)+' L'+polar(inner-8,last)
    +' A'+(inner-8)+' '+(inner-8)+' 0 0 0 '+polar(inner-8,first)+' Z';
   svgNode('path',{d:outline,fill:'transparent',class:'sector-hit'},sector);
   sector.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')sector.classList.add('sector-hover')});
   sector.addEventListener('pointerleave',()=>sector.classList.remove('sector-hover'));
  }
  const cell=(col:number,row:number)=>[inner+row*7.6,a-half+2*half*(col+.5)/columns] as const;
  svgNode('path',{d:arc(outer+7,start+2*radian,start+(width-2)*radian),class:'sector-arc'},grid);
  svgNode('path',{d:'M'+polar(95,a)+' L'+polar(inner-8,a),class:'sector-spoke'},grid);
  for(let row=0;row<depth;row++)for(let col=0;col<columns;col++){
   const [x,y]=pt(...cell(col,row));
   svgNode('circle',{cx:x,cy:y,r:1.55+(row+col)%3*.2,fill:color,opacity:.22+(row*7+col*3)%9*.035},grid);
  }
  const slots=Math.min(columns-1,Math.floor(width/4.5));
  // Keep the map a sample, but leave all matching records available in the results list.
  const limit=zoom>=LABEL_ZOOM||search.value?slots*2:slots;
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
   if(zoom>=LABEL_ZOOM&&(!focusGroup||focusGroup===name))
    labelSpecs.push({x,y,theta,item,color,picked});
   const line=svgNode('path',{d,class:'record-link'+(picked?' picked':'')},routes);
   if(picked&&!motionOff.matches){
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
  control.setAttribute('data-sector',name);
  control.addEventListener('focus',()=>sector.classList.add('sector-focus'));
  control.addEventListener('blur',()=>sector.classList.remove('sector-focus'));
  active(control,'Раздел '+name,()=>{
   focus(name);svg.querySelector<SVGElement>('[data-sector="'+name+'"]')?.focus({preventScroll:true});
  });
 }
 // At close zoom, reserve space for each chosen title so labels do not pile up.
 if(labelSpecs.length){
  const labels=svgNode('g',{'pointer-events':'none','aria-hidden':'true'},g);
  const bounds:Array<{x:number;y:number;w:number}>=[];
  labelSpecs.sort((a,b)=>Number(b.picked)-Number(a.picked)).forEach(({x,y,theta,item,color,picked})=>{
   const title=[...item.title];
   const shown=title.length>24?title.slice(0,23).join('')+'…':item.title;
   const w=Math.min(141,[...shown].length*5.2+5),right=Math.cos(theta)>=0;
   const left=right?x+7:x-7-w;
   const baseline=[-6,9,-18,20].map(n=>y+n).find(n=>!bounds.some(b=>
    (b.x-3)<left+w&&b.x+b.w+3>left&&Math.abs(b.y-n)<12));
   if(baseline===undefined)return;
   bounds.push({x:left,y:baseline,w});
   svgNode('text',{x:right?x+7:x-7,y:baseline,'text-anchor':right?'start':'end',
    fill:color,class:'record-title'+(picked?' picked':'')},labels).textContent=shown;
  });
 }
 const core=svgNode('g',{class:'core'},g);
 svgNode('circle',{r:73,class:'core-aura'},core);
 svgNode('circle',{r:55,fill:'#13121b',stroke:'#c89b5c'},core);
 svgNode('circle',{r:45,fill:'none',stroke:'#9a764b','stroke-dasharray':'1 5'},core);
 svgNode('path',{d:'M0 -22 Q4 -4 22 0 Q4 4 0 22 Q-4 4 -22 0 Q-4 -4 0 -22Z',fill:'#edc688'},core);
 const work=svgNode('g',{class:'core-work','aria-hidden':'true','pointer-events':'none'},core);
 svgNode('circle',{r:42,class:'core-track'},work);
 svgNode('circle',{r:42,class:'core-sweep'},work);
 svgNode('circle',{r:30,class:'core-ripple'},work);
 svgNode('circle',{r:30,class:'core-ripple core-ripple-delay'},work);
 svgNode('text',{x:0,y:37,'text-anchor':'middle',class:'core-label'},core).textContent=coreCaption[cloudPhase];
 active(core,'Ядро: общий вид',()=>{reset();svg.querySelector<SVGElement>('.core')?.focus({preventScroll:true})});
 el('counts').textContent=list.length+' / '+shownEntries().length+' записей';
 el('mode').textContent=zoom===1?'ОБЩИЙ ВИД':Math.round(zoom*100)+'%'+(zoom>=LABEL_ZOOM?' · НАЗВАНИЯ':'');
}
function render(){
 draw();renderMapDetail();const detail=el('detail');detail.replaceChildren();detail.hidden=false;
 const entry=visible().find(x=>x.id===selected);
 if(entry){
  html('div',(entry.demo?'ПРИМЕР • ':'')+entry.category.toUpperCase(),detail).className='eyebrow';
  html('h3',entry.title,detail);showImportSource(entry,detail);html('p',entry.body,detail);
  const back=html('button','Назад к списку',detail);back.type='button';back.onclick=()=>{category.value=entry.category;setFocusGroup(entry.category);selected=null;render()};return;
 }
 if(category.value||search.value.trim()){
  const list=visible();html('h3',category.value||'Результаты поиска',detail);
  if(!list.length)html('p','Записей не найдено.',detail);
  const result=html('div','',detail);result.className='results';
  list.forEach(x=>{const b=html('button',x.title,result);b.type='button';b.onclick=()=>{selected=x.id;render()}});return;
 }
 detail.hidden=true;
}
function reset(){setFocusGroup(null);category.value='';search.value='';selected=null;render()}
function zoomBy(amount:number){
 zoom=Math.max(.85,Math.min(MAX_ZOOM,Math.round((zoom+amount)*100)/100));
 if(zoom<=1){panX=0;panY=0}
 draw();
}
function finishDrag(e:PointerEvent){
 if(drag?.id!==e.pointerId)return;
 drag=null;mapPane.classList.remove('map-dragging');
}
svg.addEventListener('pointerdown',e=>{
 if(zoom<=1||!e.isPrimary||e.button!==0||(e.target instanceof Element&&e.target.closest('[role="button"]')))return;
 drag={id:e.pointerId,x:e.clientX,y:e.clientY,ox:panX,oy:panY,scale:coordinateScale()};
 svg.setPointerCapture(e.pointerId);mapPane.classList.add('map-dragging');
});
svg.addEventListener('pointermove',e=>{
 if(!drag||drag.id!==e.pointerId)return;
 const clamp=(n:number)=>Math.max(-445,Math.min(445,n));
 panX=clamp(drag.ox+(e.clientX-drag.x)/drag.scale);
 panY=clamp(drag.oy+(e.clientY-drag.y)/drag.scale);
 updateCamera();
});
for(const event of ['pointerup','pointercancel','lostpointercapture'] as const)svg.addEventListener(event,finishDrag);
expand.onclick=()=>setFullMap(!fullMap);
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&fullMap&&!dialog.open&&!importDialog.open&&!settingsDialog.open){
  e.preventDefault();setFullMap(false);expand.focus({preventScroll:true});
 }
});
function renderChat(){
 const box=el('messages');box.replaceChildren();
 if(!messages.length){
  const blank=html('div','',box);blank.className='conversation-empty';
  html('span','✦',blank).setAttribute('aria-hidden','true');
  html('p',activeModel?'С чего начнём?':'Запишите первую мысль.',blank);
 }
 messages.forEach(m=>{
  if(m.role==='assistant'){
   const reply=html('div','',box);reply.className='bubble assistant-bubble';
   const label=html('small','Тэнсайра',reply);label.title=m.model||'';
   html('p',m.body,reply);
  }else html('p',m.body,box).className='bubble';
 });box.scrollTop=box.scrollHeight;
}
category.add(new Option('Все разделы',''));for(const [name,color] of groups){
 category.add(new Option(name,name));el<HTMLSelectElement>('entryCategory').add(new Option(name,name));el<HTMLSelectElement>('importCategory').add(new Option(name,name));
 const button=html('button',name,el('legend'));button.type='button';button.style.setProperty('--swatch',color);button.onclick=()=>focus(name);
}
search.oninput=()=>{selected=null;render()};category.onchange=()=>{selected=null;setFocusGroup(category.value||null);render()};
el('in').onclick=()=>zoomBy(.15);el('out').onclick=()=>zoomBy(-.15);el('reset').onclick=reset;
svg.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey&&!fullMap)return;e.preventDefault();zoomBy(e.deltaY<0?.12:-.12)},{passive:false});
el('new').onclick=()=>{el<HTMLSelectElement>('entryCategory').value=category.value||groups[0][0];dialog.showModal()};
el('closeDialog').onclick=()=>dialog.close();
form.onsubmit=async e=>{
 e.preventDefault();const button=form.querySelector<HTMLButtonElement>('[type=submit]')!;button.disabled=true;
 try{const item=await api<Entry>('/api/entries',Object.fromEntries(new FormData(form)));entries.push(item);dialog.close();form.reset();search.value='';category.value=item.category;setFocusGroup(item.category);selected=item.id;render();notice('Запись сохранена в SQLite')}
 catch(err){notice((err as Error).message)}finally{button.disabled=false}
};
function setCloudPhase(phase:CloudPhase){
 const states:Record<CloudPhase,string>={
  offline:'Локальный режим',ready:'Модель выбрана',connecting:'Отправляю запрос',
  streaming:'Тэнсайра отвечает',done:'Ответ сохранён',error:'Ошибка Cloud.ru',stopped:'Чтение остановлено',
 };
 cloudPhase=phase;mapPane.dataset.cloudPhase=phase;
 const label=svg.querySelector('.core-label');
 if(label)label.textContent=coreCaption[phase];
 const status=el('cloudState');
 if(status.textContent!==states[phase])status.textContent=states[phase];
}
function shortModel(model:string){return model.split('/').pop()||model}
function updateChatControls(){
 const busy=!!cloudController||localSending;
 chatSubmit.textContent=cloudController?'Стоп':activeModel?'Отправить':'Сохранить';
 chatSubmit.disabled=localSending||!initialHistoryReady||settingsBusy;
 chatField.readOnly=busy;
 chatField.placeholder=activeModel?'Напишите Тэнсайре…':'Напишите мысль…';
 openSettings.disabled=busy;
 const mode=el('chatMode');mode.textContent=activeModel?shortModel(activeModel):'Локальные заметки';
 mode.title=activeModel;
 el('cloudPolicy').hidden=!activeModel;
 chatNote.textContent=activeModel?'Cloud.ru · платный запрос · до 1 200 токенов':'Только на этом ПК';
}
function settingsControls(){
 const status=el('keyState'), badge=el('keyBadge');
 if(cloudSettings){
  const state=cloudSettings.key_source==='windows'?'Защищён профилем Windows.':
   cloudSettings.key_source==='env'?'Подключён через переменную среды.':
   cloudSettings.configured?'Действует до закрытия приложения.':'Подключите Cloud.ru для ответов в чате.';
  status.textContent=state+(cloudSettings.key_warning?' '+cloudSettings.key_warning:'');
  badge.textContent=cloudSettings.configured?'Подключён':'Не настроен';
  badge.classList.toggle('is-connected',cloudSettings.configured);
  el('keyPanelLabel').textContent=cloudSettings.configured?'Управлять ключом':'Добавить ключ';
 }else status.textContent='Проверяю подключение…';
 keyInput.disabled=settingsBusy;keySave.disabled=settingsBusy;
 keyForget.disabled=settingsBusy||(!cloudSettings?.configured&&!cloudSettings?.key_warning);
 modelSave.disabled=settingsBusy||!readyCatalog||draftModel===(cloudSettings?.saved_model||'');
 modelList.disabled=settingsBusy||!readyCatalog;
 modelSearch.disabled=settingsBusy||!readyCatalog||!catalogModels.length;
 closeSettings.disabled=settingsBusy;
 updateChatControls();
}
function renderModelList(){
 modelList.querySelectorAll('.model-option,.model-empty').forEach(x=>x.remove());
 const query=modelSearch.value.trim().toLowerCase();
 const found=[{id:'',name:'Локальные заметки'},...catalogModels.map(id=>({id,name:shortModel(id)}))]
  .filter(row=>!query||(row.id+' '+row.name).toLowerCase().includes(query));
 found.forEach(({id,name})=>{
  const label=html('label','',modelList);label.className='model-option';
  const radio=html('input','',label);radio.type='radio';radio.name='defaultModel';radio.value=id;
  radio.checked=id===draftModel;
  const words=html('span','',label);words.className='model-option-label';
  html('strong',name,words);html('small',id||'Без запросов к Cloud.ru',words);
 });
 if(!found.length)html('p','Ничего не найдено.',modelList).className='model-empty';
}
function renderModelCatalog(){
 const all=lastCatalog?.total_models??catalogModels.length;
 el('modelCount').textContent=all||lastCatalog?.configured
  ?'Для чата: '+catalogModels.length+' · В каталоге ключа: '+all
  :'Список появится после подключения ключа.';
 const other=lastCatalog?.other_models||[];
 const tail=el('otherModels');tail.hidden=!other.length;
 el('otherModelsTitle').textContent='Остальные позиции · '+other.length;
 const list=el('otherModelsList');list.replaceChildren();
 const labels:Record<string,string>={embedding:'Эмбеддинги',rerank:'Переранжирование',ocr:'OCR',audio:'Аудио',image:'Изображения',video:'Видео',unknown:'Чат не подтверждён'};
 other.forEach(item=>{const row=html('li','',list);html('span',item.id,row);html('small',labels[item.kind]||'Другая категория',row)});
 renderModelList();
}
modelSearch.oninput=renderModelList;
modelList.onchange=e=>{
 if(e.target instanceof HTMLInputElement&&e.target.name==='defaultModel'){
  draftModel=e.target.value;settingsControls();
 }
};
async function loadCloudCatalog(applyDefault:boolean){
 const version=++catalogVersion;readyCatalog=false;settingsControls();
 try{
  const state=await api<Catalog>('/api/cloud/models');
  if(version!==catalogVersion)return false;
  const preferred=applyDefault?state.saved_model:activeModel;
  cloudSettings=state;lastCatalog=state;catalogModels=state.models;
  activeModel=catalogModels.includes(preferred)?preferred:'';
  draftModel=catalogModels.includes(state.saved_model)?state.saved_model:'';
  catalogStatus=state.error||'';
  if(!state.error&&state.saved_model&&!catalogModels.includes(state.saved_model)&&state.configured)
   catalogStatus='Ранее выбранная модель недоступна с этим ключом.';
  readyCatalog=true;renderModelCatalog();renderChat();
  setCloudPhase(activeModel?'ready':'offline');return !state.error;
 }catch{
  if(version!==catalogVersion)return false;
  catalogStatus='Список Cloud.ru не загрузился. Локальные заметки доступны.';
  lastCatalog=null;catalogModels=[];activeModel='';draftModel='';
  renderModelCatalog();renderChat();setCloudPhase('offline');
  return false;
 }finally{if(version===catalogVersion)settingsControls()}
}
openSettings.onclick=()=>{
 keyInput.value='';modelSearch.value='';settingsResult.textContent=catalogStatus;
 draftModel=catalogModels.includes(cloudSettings?.saved_model||'')?cloudSettings!.saved_model:'';
 keyPanel.open=!cloudSettings?.configured;
 renderModelList();settingsControls();settingsDialog.showModal();
};
closeSettings.onclick=()=>{if(!settingsBusy)settingsDialog.close()};
settingsDialog.addEventListener('cancel',e=>{if(settingsBusy)e.preventDefault()});
settingsDialog.addEventListener('close',()=>{keyInput.value=''});
async function saveCloudSettings(payload:Record<string,string>,onSuccess:(state:CloudSettings)=>Promise<void>|void){
 if(settingsBusy||cloudController||localSending)return;
 settingsBusy=true;++catalogVersion;settingsResult.textContent='Сохраняю…';settingsControls();
 try{
  const state=await api<CloudSettings>('/api/cloud/settings',payload);
  cloudSettings=state;
  await onSuccess(state);
 }catch(err){
  settingsResult.textContent=(err as Error).message;
 }finally{settingsBusy=false;settingsControls()}
}
el<HTMLFormElement>('keyForm').onsubmit=e=>{
 e.preventDefault();
 const key=keyInput.value.trim();if(!key)return;
 void saveCloudSettings({action:'save_key',key},async state=>{
  keyInput.value='';modelSearch.value='';
  const refreshed=await loadCloudCatalog(true);keyPanel.open=!refreshed;
  const saved=state.key_source==='windows'?'Ключ сохранён на этом ПК.':'Ключ сохранён на текущий запуск.';
  settingsResult.textContent=refreshed?saved:saved+' '+catalogStatus;
  if(refreshed&&catalogModels.length)requestAnimationFrame(()=>modelSearch.focus());
 });
};
keyForget.onclick=()=>{
 if(!window.confirm('Удалить сохранённый ключ и перейти к локальным заметкам?'))return;
 void saveCloudSettings({action:'forget_key'},async()=>{
  keyInput.value='';modelSearch.value='';await loadCloudCatalog(true);keyPanel.open=true;
  settingsResult.textContent='Ключ отключён. История чата сохранена.';
 });
};
el<HTMLFormElement>('defaultModelForm').onsubmit=e=>{
 e.preventDefault();if(!readyCatalog)return;
 void saveCloudSettings({action:'set_model',model:draftModel},state=>{
  activeModel=state.saved_model;setCloudPhase(activeModel?'ready':'offline');renderChat();
  settingsResult.textContent='Модель сохранена.';
 });
};
void loadCloudCatalog(true);
function rememberMessage(message:Message){
 if(!messages.some(row=>row.id===message.id))messages.push(message);
}
async function cloudReply(body:string,model:string){
 const controller=new AbortController();
 cloudController=controller;updateChatControls();setCloudPhase('connecting');
 const box=el('messages');
 let preview:HTMLParagraphElement|undefined;
 let completed=false;
 try{
  const response=await fetch('/api/cloud/chat',{method:'POST',signal:controller.signal,
   headers:{'Content-Type':'application/json'},body:JSON.stringify({body,model,allow_paid:true})});
  if(!response.ok||!response.body){
   const details=await response.json().catch(()=>({}));
   throw Error(details.error||'Запрос Cloud.ru не принят.');
  }
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let buffer='';
  const receive=(line:string)=>{
   if(!line.trim())return;
   const event=JSON.parse(line) as CloudEvent;
   if(event.type==='saved'){rememberMessage(event.message);chatField.value='';renderChat()}
   else if(event.type==='delta'){
    if(!preview){
     setCloudPhase('streaming');
     const draft=html('div','',box);draft.className='bubble assistant-bubble';
     html('small','Тэнсайра',draft).title=model;preview=html('p','',draft);
    }
    preview.append(document.createTextNode(event.text));box.scrollTop=box.scrollHeight;
   }else if(event.type==='done'){
    rememberMessage(event.message);renderChat();completed=true;setCloudPhase('done');
   }else if(event.type==='error')throw Error(event.error);
  };
  try{
   while(true){
    const value=await reader.read();
    buffer+=decoder.decode(value.value,{stream:!value.done});
    const lines=buffer.split('\n');buffer=lines.pop()||'';
    lines.forEach(receive);
    if(value.done){receive(buffer);break}
   }
   if(!completed)throw Error('Соединение прервалось до конца ответа.');
  }finally{await reader.cancel().catch(()=>{})}
 }catch(err){
  if(controller.signal.aborted){
   setCloudPhase('stopped');notice('Чтение остановлено. Уже использованные токены могут быть оплачены.');
  }else{
   setCloudPhase('error');notice((err as Error).message);
  }
  if(preview)html('small','Показ ответа прерван',preview.parentElement!);
 }finally{
  cloudController=null;updateChatControls();
 }
}
chatForm.onsubmit=async e=>{
 e.preventDefault();
 if(cloudController){cloudController.abort();return}
 if(localSending||!initialHistoryReady)return;
 const body=chatField.value.trim();
 if(!body)return;
 if(activeModel){await cloudReply(body,activeModel);return}
 localSending=true;updateChatControls();
 try{rememberMessage(await api<Message>('/api/messages',{body}));chatField.value='';renderChat()}
 catch(err){notice((err as Error).message)}finally{localSending=false;updateChatControls()}
};
const importForm=el<HTMLFormElement>('importForm'), importFields=el<HTMLFieldSetElement>('importFields');
const importFolder=el<HTMLInputElement>('importFolder'), importFiles=el<HTMLInputElement>('importFiles');
const importSource=el<HTMLInputElement>('importSource'), importCategory=el<HTMLSelectElement>('importCategory');
const importSubmit=el<HTMLButtonElement>('importSubmit'), importClose=el<HTMLButtonElement>('importClose');
const importStatus=el('importStatus');
const allowedText=/\.(txt|md|markdown)$/i, singleSize=256*1024, batchSize=4*1024*1024;
type ImportFile={file:File;path:string};
type ImportTotals={added:number;updated:number;unchanged:number};
let staged:ImportFile[]=[], skipped=0, importing=false;
function selectImport(input:HTMLInputElement,other:HTMLInputElement){
 if(!input.files?.length)return;
 other.value='';
 const list=[...input.files];
 const root=list[0].webkitRelativePath.split('/')[0];
 importSource.value=(root||'Выбранные файлы').slice(0,120);
 const supported=list.filter(f=>allowedText.test(f.name));
 staged=supported.filter(f=>f.size<=singleSize).map(file=>{
  const relative=file.webkitRelativePath;
  return {file,path:relative?relative.split('/').slice(1).join('/'):file.name};
 });
 skipped=list.length-staged.length;
 const exceeds=staged.length>100||staged.reduce((acc,x)=>acc+x.file.size,0)>batchSize;
 importSubmit.disabled=exceeds||staged.length===0;
 importStatus.textContent=exceeds?'За раз можно выбрать до 100 текстовых файлов общим размером до 4 МиБ.':
  'Готово к импорту: '+staged.length+(skipped?' · Пропущено (формат или размер): '+skipped:'');
}
importFolder.onchange=()=>selectImport(importFolder,importFiles);
importFiles.onchange=()=>selectImport(importFiles,importFolder);
el('importOpen').onclick=()=>{
 importForm.reset();staged=[];skipped=0;importSubmit.disabled=true;
 importCategory.value=category.value||'Документы';
 importStatus.textContent='Выберите файлы UTF‑8 (до 256 КиБ каждый).';
 importDialog.showModal();
};
importClose.onclick=()=>{if(!importing)importDialog.close()};
importDialog.addEventListener('cancel',e=>{if(importing)e.preventDefault()});
importForm.onsubmit=async e=>{
 e.preventDefault();
 if(importing||!staged.length)return;
 const source=importSource.value.trim(), section=importCategory.value;
 if(!source){importStatus.textContent='Введите название источника.';return}
 importing=true;importFields.disabled=true;importSubmit.disabled=true;importClose.disabled=true;
 importStatus.textContent='Читаю выбранные файлы…';
 try{
  const files:Array<{path:string;body:string}>=[];
  const unreadable:string[]=[];
  const decoder=new TextDecoder('utf-8',{fatal:true});
  for(const {file,path} of staged){
   try{
    if(file.size>singleSize)throw Error('limit');
    const body=decoder.decode(await file.arrayBuffer());
    if(body.includes(String.fromCharCode(0)))throw Error('binary');
    files.push({path,body});
   }catch{unreadable.push(path)}
  }
  if(!files.length){importStatus.textContent='Нет подходящих файлов UTF‑8 до 256 КиБ.';return}
  const payload={source,category:section,files};
  if(new Blob([JSON.stringify(payload)]).size>9*1024*1024)throw Error('Выберите меньшую порцию файлов.');
  importStatus.textContent='Сохраняю записи локально…';
  const counts=await api<ImportTotals>('/api/import',payload);
  const ignored=skipped+unreadable.length;
  const summary='Добавлено: '+counts.added+' · Обновлено: '+counts.updated+' · Без изменений: '+counts.unchanged+
   (ignored?' · Пропущено: '+ignored:'');
  importStatus.textContent=summary+(unreadable.length?
   '. Не прочитаны (лимит или не UTF‑8): '+unreadable.slice(0,3).join(', ')+(unreadable.length>3?' и ещё '+(unreadable.length-3):''):'');
  try{
   entries=await api<Entry[]>('/api/entries');search.value='';category.value=section;setFocusGroup(section);selected=null;render();
  }catch{importStatus.textContent+=' · Записи сохранены. Обновите страницу для просмотра.'}
 }catch(err){importStatus.textContent=(err as Error).message}
 finally{importing=false;importFields.disabled=false;importSubmit.disabled=false;importClose.disabled=false}
};
render();renderChat();updateChatControls();
api<Entry[]>('/api/entries').then(rows=>{entries=rows;render()}).catch(e=>{notice(e.message);el('counts').textContent='База недоступна'});
api<Message[]>('/api/messages').then(rows=>{
 messages=rows;renderChat();initialHistoryReady=true;updateChatControls();
}).catch(e=>notice(e.message));
