import './style.css';
import {paintChatProse} from './chat-prose';
import {animateMapLayer,makeWave,type BeamRoute} from './map-motion';
import {matchChatMemory,type MemoryHit} from './memory-match';
import {byCategory,buckets,densityLayout,sourceBucket,type Entry,type Edge,type Unresolved,type Graph} from './atlas-data';
const groups = [
 ['Память','#e7b471'],['Знания','#68dbce'],['Навыки','#75a9f4'],['Опыт','#c692ed'],
 ['Личность','#63dccc'],['Документы','#8cc3e9'],['Проекты','#e9b377'],['Решения','#91cfaf'],
 ['Идеи','#9084ed'],['Задачи','#9ebbe3'],['Истории','#e5a0ad'],['Связи','#66d6ba'],
] as const;
type MemoryMatch=Pick<Entry,'id'|'title'|'category'|'import_source'|'import_path'>;
type Message = {id:number;body:string;created_at:string;role?:'user'|'assistant';model?:string|null;memory_matches?:MemoryMatch[]};
type CloudSettings = {configured:boolean;storage:'windows'|'session';key_source:'windows'|'env'|'session'|'none';key_warning?:string|null;saved_model:string};
type CatalogModel = {id:string;kind:string};
type Catalog = CloudSettings & {models:string[];other_models?:CatalogModel[];total_models?:number;error?:string};
type CloudEvent = {type:'saved';message:Message;history_count:number}|{type:'done';message:Message}|{type:'delta';text:string}|{type:'error';error:string};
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
let groupFilter:{key:string;label:string}|null=null;
let currentLayout=densityLayout(groups,new Map<string,Entry[]>());
const edgesById=new Map<number,Edge[]>(),issuesById=new Map<number,Unresolved[]>();
type Delta={added:Edge[];removed:Edge[];added_count:number;removed_count:number};
type ChatTracePhase='saving'|'saved-local'|'checking'|'waiting'|'replying'|'answered'|'stopped'|'error';
type ChatTrace={kind:'chat';ids:number[];hits:MemoryHit[];count:number;model:string;phase:ChatTracePhase;
 available:boolean;historyCount:number|null;error?:string;received?:boolean;
 events:Partial<Record<ChatTracePhase,number>>};
type Trace=ChatTrace|
 {kind:'change';action:'save'|'import'|'link';label:string;origin:string;ids:number[];delta:Delta;summary?:string};
let trace:Trace|null=null,traceStarted=0, memoryReady=false, memoryAvailable=false;
let chatRoutes:SVGGElement|undefined;
let openedTrace:{id:number;time:number}|null=null;
let graphEpoch=0,graphState:'loading'|'ready'|'error'='loading';
const searchIndex=new WeakMap<Entry,string>();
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
const selectedEntry=()=>selected===null?undefined:entries.find(x=>x.id===selected&&(!demoToggle.checked||!x.demo));
function indexedText(entry:Entry){
 const known=searchIndex.get(entry);if(known!==undefined)return known;
 const index=[entry.title,entry.body,entry.import_path||'',entry.import_source||''].join('\u0000').toLocaleLowerCase('ru');
 searchIndex.set(entry,index);return index;
}
const visible=(pool=shownEntries())=>{
 const q=search.value.trim().toLocaleLowerCase('ru');
 return pool.filter(x=>(!category.value||x.category===category.value)
  &&(!groupFilter||sourceBucket(x).key===groupFilter.key)
  &&(!q||indexedText(x).includes(q)));
};
function linked(id:number){
 const pool=new Map(shownEntries().map(x=>[x.id,x]));
 return (edgesById.get(id)||[]).flatMap(edge=>{
  const incoming=edge.target_id===id;
  const item=pool.get(incoming?edge.source_id:edge.target_id);
  return item?[{item,edge,incoming}]:[];
 });
}
async function refreshGraph(){
 const epoch=++graphEpoch;
 try{
  const graph=await api<Graph>('/api/graph?choices=1');
  if(epoch!==graphEpoch)return;
  edgesById.clear();issuesById.clear();
  for(const edge of graph.edges)for(const id of [edge.source_id,edge.target_id]){
   const list=edgesById.get(id);if(list)list.push(edge);else edgesById.set(id,[edge]);
  }
  for(const issue of graph.unresolved){
   const list=issuesById.get(issue.source_id);if(list)list.push(issue);else issuesById.set(issue.source_id,[issue]);
  }
  graphState='ready';
 }catch{
  if(epoch!==graphEpoch)return;
  edgesById.clear();issuesById.clear();graphState='error';
 }
 // Preserve a direct record focus even if a background index refresh redraws.
 const key=document.activeElement?.getAttribute('data-key');
 render();
 if(key&&/^(star|pin)-\d+$/.test(key))svg.querySelector<SVGElement>('[data-key="'+key+'"]')?.focus({preventScroll:true});
}
function selectRecord(id:number){
 if(!entries.some(x=>x.id===id&&(!demoToggle.checked||!x.demo)))return;
 if(!visible().some(x=>x.id===id)){
  groupFilter=null;category.value='';search.value='';setFocusGroup(null);
 }
 selected=id;openedTrace={id,time:performance.now()};render();
}
function renderRelations(entry:Entry,parent:HTMLElement){
 if(graphState==='loading')return;
 if(graphState==='error'){html('p','Связи сейчас недоступны.',parent).className='relations-note';return}
 const neighbors=linked(entry.id),issues=issuesById.get(entry.id)||[];
 const section=html('section','',parent);section.className='relations';
 html('h4','Связи · '+neighbors.length,section);
 if(neighbors.length){
  const list=html('div','',section);list.className='relations-list';
  for(const {item,incoming} of neighbors.slice(0,60)){
   const button=html('button','',list);button.type='button';
   html('strong',item.title,button);
   html('small',(incoming?'Ссылается сюда':'Упомянута в тексте')+' · '+item.category,button);
   button.onclick=()=>{
    selectRecord(item.id);
    // The relationship list is redrawn; move focus to the new heading.
    const heading=el(fullMap?'mapDetail':'detail').querySelector('h3');
    if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true})}
   };
  }
  if(neighbors.length>60)html('p','Ещё связей: '+(neighbors.length-60)+'. Уточните раздел или найдите запись поиском.',section).className='relations-note';
 }else html('p','Подтверждённых связей нет.',section).className='relations-note';
 if(issues.length){
  const details=html('details','',section);details.className='unresolved-links';
  html('summary','Не удалось связать · '+issues.length,details);
  const available=new Map(shownEntries().map(row=>[row.id,row]));
  for(const issue of issues.slice(0,60)){
   html('p','[['+issue.title+']] · '+(issue.reason==='ambiguous'?'совпало несколько названий. Выберите нужную запись:':'запись не найдена'),details);
   for(const id of (issue.candidates||[]).slice(0,20)){
    const candidate=available.get(id);if(!candidate)continue;
    const button=html('button','Связать с «'+candidate.title+'» · '+(candidate.import_path||candidate.category+' · №'+id),details);
    button.type='button';
    button.onclick=async()=>{
     const controls=Array.from(details.querySelectorAll('button'));controls.forEach(b=>b.disabled=true);
     try{
      const data=await api<{trace:Delta}>('/api/graph/choose',{source_id:entry.id,target_id:id,title:issue.title});
      setFocusGroup(null);
      setTrace({kind:'change',action:'link',label:'Выбор записи',origin:'Подтверждена связь для [['+issue.title+']]',ids:[entry.id,id],delta:data.trace});
      await refreshGraph();
      const heading=el(fullMap?'mapDetail':'detail').querySelector('h3');
      if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true})}
     }catch(err){notice((err as Error).message);controls.forEach(b=>b.disabled=false)}
    };
   }
   if((issue.candidates?.length||0)>20)html('p','Показаны первые 20 вариантов. Уточните названия, чтобы различать записи.',details);
  }
  if(issues.length>60)html('p','И ещё '+(issues.length-60),details);
 }
}
function showImportSource(entry:Entry,parent:HTMLElement){
 const source=entry.import_path?'Импорт · '+entry.import_source+' / '+entry.import_path:entry.demo?'Встроенный пример':'Создана вручную';
 html('p','Источник: '+source,parent).className='import-source';
}
demoToggle.onchange=()=>{
 try{localStorage.setItem('tensaira.hideDemo',String(demoToggle.checked))}catch{/* optional preference */}
 if(!selectedEntry())selected=null;

 render();
};
function setTrace(next:Trace|null){
 trace=next;traceStarted=performance.now();openedTrace=null;
 const details=el<HTMLDetailsElement>('memoryTrace');
 const summary=next?.kind==='chat'?'След работы · сообщение из чата':next?'След работы · '+next.label:'След работы';
 if(next?.kind==='change'){
  el('brainStatusText').textContent=next.label;
  el('brainMatchCount').textContent='Связи: +'+next.delta.added_count+' / −'+next.delta.removed_count;
  el('traceSummary').dataset.state='record';
 }
 el('traceStatus').textContent=next?summary:'';
 details.hidden=!next;details.open=false;
}
function renderTrace(rows:Entry[]){
 const panel=el('traceBody');panel.replaceChildren();
 if(!trace)return;
 const t=trace, index=new Map(rows.map(row=>[row.id,row]));
 const step=(title:string,value:string)=>{
  const row=html('div','',panel);row.className='trace-step';
  html('span',title,row);html('p',value,row);
 };
 const record=(item:Entry,parent:HTMLElement)=>{
  const button=html('button',item.title,parent);button.type='button';button.title=item.import_path||item.category;
  button.onclick=()=>{
   selectRecord(item.id);
   const target=svg.querySelector<SVGElement>('[data-key="star-'+item.id+'"]');
   target?.focus({preventScroll:true});
  };
 };
 if(t.kind==='chat'){
  step('Откуда','Новое сообщение из чата Тэнсайры.');
  step('Что',!t.available?'Локальная память недоступна.':t.count?'Ядро нашло записей: '+t.count+'. Золотом показано: '+t.ids.length+'.':'Ядро не нашло совпадений по словам. Записи не подсвечены.');
  step('Куда',chatDestination(t));
  panel.lastElementChild?.lastElementChild?.setAttribute('id','traceDestination');
  for(const match of t.hits){
   const item=index.get(match.id);if(!item)continue;
   const hit=html('div','',panel);hit.className='trace-route';
   record(item,hit);
   html('small','Совпадение: '+match.fields.join(' · '),hit);
  }
  html('p',chatPrivacy(t),panel).className='trace-local trace-chat-policy';
  return;
 }else{
  step('Откуда',t.origin);
  step('Что',t.summary||'Записи и ссылки [[Название]] проверены в локальной базе.');
  step('Куда','Карта памяти · новых связей: '+t.delta.added_count+' · снято: '+t.delta.removed_count);
  for(const [edges,removed] of [[t.delta.added,false],[t.delta.removed,true]] as const){
   let count=0;
   for(const edge of edges){
    const from=index.get(edge.source_id),to=index.get(edge.target_id);
    if(!from||!to)continue;
    const route=html('div','',panel);route.className='trace-route';
    html('span',removed?'Снята':'Новая',route);record(from,route);
    html('span','→',route);record(to,route);
    if(++count===8)break;
   }
  }
  if(t.ids.length){
   const label=html('div','',panel);label.className='trace-touched';
   html('span','Записи: ',label);
   for(const id of t.ids.slice(0,8)){const item=index.get(id);if(item)record(item,label)}
  }
  if(t.delta.added_count>8||t.delta.removed_count>8)html('p','Показаны первые восемь маршрутов каждого типа.',panel);
 }
 html('p','Только на этом устройстве. В Cloud.ru не отправлено.',panel).className='trace-local';
}
function chatPrivacy(t:ChatTrace):string{
 if(!t.model)return 'Сообщение и найденные записи не уходят в Cloud.ru.';
 const note='Найденные записи остаются на этом ПК и не используются моделью.';
 if(t.historyCount===null)return note;
 return 'Для модели подготовлено: сообщение из чата'+
  (t.historyCount?' и фрагменты недавнего диалога ('+t.historyCount+'). ':'. ')+note;
}
function chatDestination(t:ChatTrace):string{
 const model=shortModel(t.model);
 switch(t.phase){
 case 'saving':return 'Чат → локальная история: сохраняю сообщение.';
 case 'saved-local':return 'Чат → локальная история SQLite: сообщение сохранено. Модель не вызывалась.';
 case 'checking':return 'Ядро → Cloud.ru: проверяю модель '+model+'.';
 case 'waiting':return 'Ядро → '+model+': жду ответ.';
 case 'replying':return model+' → чат: приходит ответ.';
 case 'answered':return model+' → чат → SQLite: ответ сохранён.';
 case 'stopped':return 'Чтение остановлено'+(t.received?' после начала ответа.':'.');
 case 'error':return (t.model?'Облачный ответ не завершён: ':'Не удалось сохранить сообщение: ')+(t.error||'ошибка.');
 }
}
function beginChatTrace(body:string,model:string):ChatTrace{
 const {hits,count}=matchChatMemory(body,entries);
 const current:ChatTrace={kind:'chat',ids:hits.map(x=>x.id),hits,count,model,available:memoryAvailable,
  phase:model?'checking':'saving',historyCount:null,events:{}};
 selected=null;setFocusGroup(null);
 setTrace(current);render();
 return current;
}
function chatProgress(current:ChatTrace,phase:ChatTracePhase,error?:string){
 current.phase=phase;current.error=error;current.events[phase]??=performance.now();
 if(phase==='replying'||phase==='answered')current.received=true;
 if(trace!==current)return;
 const target=el('traceDestination');
 if(target)target.textContent=chatDestination(current);
 const note=el('traceBody').querySelector('.trace-chat-policy');
 if(note)note.textContent=chatPrivacy(current);
 el('traceStatus').textContent=chatDestination(current);
 paintChatRoutes();
}
const phaseCaption:Record<ChatTracePhase,string>={
 saving:'Сохранение на ПК','saved-local':'Сохранено на ПК',checking:'Подготовка запроса',
 waiting:'Ожидание модели',replying:'Ответ возвращается',answered:'Ответ сохранён',
 stopped:'Остановлено',error:'Сбой',
};
function paintChatRoutes(){
 if(!chatRoutes)return;
 const layer=chatRoutes, status=el('traceSummary');
 layer.replaceChildren();
 const t=trace?.kind==='chat'?trace:null;
 if(!t){delete mapPane.dataset.brainState;return}
 mapPane.dataset.brainState=t.phase;status.dataset.state=t.phase;
 el('brainStatusText').textContent=phaseCaption[t.phase];
 el('brainMatchCount').textContent=t.available?'Найдено: '+t.count:'Память недоступна';
 const frozen=t.phase==='error'||t.phase==='stopped';
 const paths:BeamRoute[]=[];
 const waves:ReturnType<typeof makeWave>[]=[];
 const route=(name:string,d:string,color:string,start:number,duration:number,quiet=false)=>{
  const attrs={d,class:'brain-route '+color+(quiet?' quiet':''),'data-route':name};
  svgNode('path',{d,class:'brain-track '+color},layer);
  const path=svgNode('path',{...attrs,'marker-end':'url(#brain-'+color+')'},layer);
  if(!frozen)paths.push({path,start,duration});
 };
 const port=(x:number,y:number,name:string,color:string)=>{
  const g=svgNode('g',{class:'brain-station '+color,transform:'translate('+x+' '+y+')'},layer);
  svgNode('circle',{r:9,class:'brain-port-ring'},g);
  svgNode('circle',{r:2.9,class:'brain-port-dot'},g);
  svgNode('text',{x:0,y:-16,class:'brain-port','text-anchor':'middle'},g).textContent=name;
 };
 const replyAt=t.events.replying??t.events.answered;
 const sentAt=t.events.waiting;
 const persisted=t.events['saved-local']??t.events.answered;
 // Offset the return wire so its arrow never covers the original request.
 route('chat-in','M308 -78 C226 -86 137 -84 63 -27','gold',traceStarted,610,replyAt!==undefined||frozen);
 port(310,-78,'ЧАТ','gold');
 if(t.model){
  port(-310,-78,'CLOUD.RU','sky');
  if(sentAt!==undefined)
   route('model-out','M-63 -27 C-137 -83 -226 -84 -300 -79','sky',sentAt,650,replyAt!==undefined||frozen);
  if(replyAt!==undefined){
   route('model-reply','M-302 -71 C-223 -30 -134 24 -61 14','sky',replyAt,560,frozen);
   route('chat-reply','M61 14 C134 24 223 -30 301 -71','gold',replyAt+420,550,frozen);
  }
 }
 if(persisted!==undefined){
  route('sqlite','M0 64 C-16 94 -16 143 0 174','mint',
   replyAt===undefined?Math.max(persisted,traceStarted+530):Math.max(persisted,replyAt+850),520);
  port(0,188,'НА ПК','mint');
 }
 if(!motionOff.matches&&!frozen){
  waves.push(makeWave(layer,0,0,traceStarted+440,56,112,920));
  if(replyAt!==undefined)waves.push(makeWave(layer,0,0,replyAt+430,50,100,800));
 }
 animateMapLayer(layer,paths,waves,motionOff);
}
function setFocusGroup(name:string|null){
 focusGroup=name;zoom=name?1.42:1;panX=0;panY=0;
}
function focus(name:string){

 category.value=category.value===name&&!groupFilter?'':name;
 groupFilter=null;
 setFocusGroup(category.value||null);selected=null;render();
}
function updateCamera(){
 if(!camera)return;
 const target=currentLayout.find(group=>group.name===focusGroup);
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
 const item=fullMap?selectedEntry():undefined;
 panel.hidden=!item;
 if(!item)return;
 const top=html('div','',panel);top.className='map-detail-top';
 html('span',item.category.toUpperCase(),top).className='eyebrow';
 const close=html('button','×',top);
 close.type='button';close.setAttribute('aria-label','Закрыть запись');
 close.onclick=()=>{selected=null;render();expand.focus()};
 html('h3',item.title,panel);showImportSource(item,panel);html('p',item.body,panel);renderRelations(item,panel);
}
const radian=Math.PI/180;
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
 const sourceRows=shownEntries(),list=visible(sourceRows);
 const focused=selectedEntry(),neighbors=focused?linked(focused.id):[];
 const traced=new Set<number>(trace?.ids.slice(0,8)||[]);
 const newEdges=trace?.kind==='change'?trace.delta.added.slice(0,8):[];
 for(const edge of newEdges){traced.add(edge.source_id);traced.add(edge.target_id)}
 const priority=new Set<number>([...traced,...(focused?[focused.id,...neighbors.slice(0,28).map(x=>x.item.id)]:[])]);
 const animateTrace=trace?.kind==='change'&&performance.now()-traceStarted<2200&&!motionOff.matches;
 mapPane.classList.toggle('memory-tracing',!!trace&&animateTrace&&(trace.kind==='chat'||trace.ids.length>0));
 const nodeRows=new Map(list.map(row=>[row.id,row]));
 if(focused)nodeRows.set(focused.id,focused);
 for(const {item} of neighbors.slice(0,28))nodeRows.set(item.id,item);
 for(const row of sourceRows)if(traced.has(row.id))nodeRows.set(row.id,row);
 const grouped=byCategory([...nodeRows.values()]);
 currentLayout=densityLayout(groups,byCategory(sourceRows));
 if(!camera){
  const defs=svgNode('defs');const rad=svgNode('radialGradient',{id:'halo'},defs);
  svgNode('stop',{offset:'0%','stop-color':'#bd9050','stop-opacity':'.24'},rad);
  svgNode('stop',{offset:'100%','stop-color':'#bd9050','stop-opacity':'0'},rad);
  const arrow=svgNode('marker',{id:'relationArrow',viewBox:'0 0 8 8',refX:6,refY:4,markerWidth:6,markerHeight:6,orient:'auto-start-reverse'},defs);
  svgNode('path',{d:'M0 0L8 4L0 8Z',fill:'#93e8d0'},arrow);
  const goldArrow=svgNode('marker',{id:'traceArrow',viewBox:'0 0 8 8',refX:6,refY:4,markerWidth:6,markerHeight:6,orient:'auto'},defs);
  svgNode('path',{d:'M0 0L8 4L0 8Z',fill:'#ffcf7e'},goldArrow);
  for(const [name,fill] of [['gold','#ffcf7e'],['sky','#82d4ef'],['mint','#a4e7c8']]){
   const port=svgNode('marker',{id:'brain-'+name,viewBox:'0 0 8 8',refX:6,refY:4,markerWidth:6,markerHeight:6,orient:'auto'},defs);
   svgNode('path',{d:'M0 0L8 4L0 8Z',fill},port);
  }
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
 const edgeLayer=svgNode('g',{class:'atlas-edges','pointer-events':'none'},g);
 const positions=new Map<number,readonly [number,number]>();
 const detailZoom=zoom>=LABEL_ZOOM;
 for(const [i,{name,color,width,start,a,count}] of currentLayout.entries()){
  const inGroup=grouped.get(name)||[];
  const enabled=(!category.value||category.value===name)&&(!search.value.trim()||!!inGroup.length);
  const related=inGroup.some(row=>priority.has(row.id));
  const activeSection=inGroup.length>0&&(enabled||related);
  const sector=svgNode('g',{class:'sector',opacity:focused?(related?1:.2):(enabled||related?1:.19),
   'data-width':width.toFixed(2),'data-count':count,'data-name':name},g);
  sector.style.setProperty('--sector',color);
  sector.classList.toggle('sector-open',enabled&&category.value===name);
  const columns=Math.max(4,Math.min(11,Math.round(width/3.5))),half=(width/2-3)*radian;
  const inner=126+(i*7%5)*3;
  const dense=inGroup.length>8;
  const room=detailZoom?30:dense?0:8;
  const shown=inGroup.slice(0,room);
  const added=new Set(shown.map(row=>row.id));
  for(const item of inGroup){
   if(!priority.has(item.id)||added.has(item.id))continue;
   let replace=shown.length-1;
   while(replace>=0&&priority.has(shown[replace].id))replace--;
   if(replace>=0){added.delete(shown[replace].id);shown[replace]=item}
   else shown.push(item);
   added.add(item.id);
  }
  const hidden=inGroup.filter(row=>!added.has(row.id));
  const aggregate=buckets(hidden);
  const outer=Math.min(208,inner+Math.max(2,Math.ceil(shown.length/columns))*12+(aggregate.length?15:0));
  const first=start+1.6*radian,last=start+(width-1.6)*radian;
  if(activeSection){
   const outline=arc(outer+12,first,last)+' L'+polar(inner-8,last)
    +' A'+(inner-8)+' '+(inner-8)+' 0 0 0 '+polar(inner-8,first)+' Z';
   svgNode('path',{d:outline,fill:'transparent',class:'sector-hit'},sector);
   sector.addEventListener('pointerenter',e=>{if(e.pointerType!=='touch')sector.classList.add('sector-hover')});
   sector.addEventListener('pointerleave',()=>sector.classList.remove('sector-hover'));
  }
  const grid=svgNode('g',{'pointer-events':'none',opacity:count?1:.37},sector);
  svgNode('path',{d:arc(outer+7,start+2*radian,start+(width-2)*radian),class:'sector-arc'},grid);
  if(inGroup.length)svgNode('path',{d:'M'+polar(95,a)+' L'+polar(inner-8,a),class:'sector-spoke'},grid);
  const routes=svgNode('g',{'pointer-events':'none'},sector);
  const records=svgNode('g',{},sector);
  const pins=Math.min(shown.length,Math.max(3,Math.floor(width/4.7)),8);
  if(activeSection)shown.forEach((item,j)=>{
   const row=Math.floor(j/columns),col=j%columns,across=Math.min(columns,shown.length-row*columns);
   const r=inner+row*13+(col%2)*5;
   const theta=a-half+2*half*(col+.5)/across,[x,y]=pt(r,theta);
   const pinAngle=a+((j+.5)/pins-.5)*(width-3)*radian;
   const pinR=266+(j%3)*6,[px,py]=pt(pinR,pinAngle);
   const pinned=j<pins;
   const d='M'+polar(71,a+(theta-a)*.64)+' Q'+polar(r*.8,theta)+' '+polar(r,theta)
    +(pinned?' C'+polar(r+30,theta)+' '+polar(pinR-30,pinAngle)+' '+polar(pinR,pinAngle):'');
   const picked=item.id===selected,isRelated=!!focused&&priority.has(item.id)&&!picked,dim=!!focused&&!priority.has(item.id);
   positions.set(item.id,[x,y]);
   if(detailZoom&&(!focused||picked||isRelated)&&(!focusGroup||focusGroup===name||isRelated))
    labelSpecs.push({x,y,theta,item,color,picked});
   const line=svgNode('path',{d,class:'record-link'+(dim?' record-dim':'')+(picked?' picked':'')},routes);

   for(const kind of (pinned?['star','pin']:['star'])){
    const node=svgNode('g',{class:(kind==='star'?'point':'orbit-pin')+(dim?' record-dim':'')+(picked?' picked':'')+(isRelated?' related':''),
     transform:'translate('+(kind==='star'?x+' '+y:px+' '+py)+')','data-key':kind+'-'+item.id},records);
    if(kind==='star'){
     svgNode('circle',{r:8,fill:'transparent'},node);
     svgNode('circle',{r:picked?5.4:isRelated?4.1:3.3,class:'star-fill'},node);
    }else{
     svgNode('circle',{r:8.6,class:'pin-ring'},node);
     svgNode('path',{d:glyphs[i],class:'pin-glyph'},node);
    }
    if(kind==='star'&&traced.has(item.id)){
     svgNode('circle',{r:9,class:'trace-halo'+(animateTrace?' pulse-once':'')},node);
    }
    svgNode('title',{},node).textContent=item.title;
    active(node,(kind==='pin'?'На орбите: ':'')+item.title,()=>{
     const key=node.getAttribute('data-key');selectRecord(item.id);
     (svg.querySelector<SVGElement>('[data-key="'+key+'"]')||svg.querySelector<SVGElement>('[data-key="star-'+item.id+'"]'))
      ?.focus({preventScroll:true});
    });
    node.addEventListener('pointerenter',()=>line.classList.add('hot'));
    node.addEventListener('focus',()=>line.classList.add('hot'));
    node.addEventListener('pointerleave',()=>line.classList.remove('hot'));
    node.addEventListener('blur',()=>line.classList.remove('hot'));
   }
  });
  if(activeSection)aggregate.forEach((bucket,j)=>{
   const theta=a-half+2*half*(j+.5)/aggregate.length;
   const radius=shown.length?Math.min(215,outer+7):(155+(j%2)*26);
   const node=svgNode('g',{class:'atlas-cluster'+(focused?' record-dim':''),transform:'translate('+polar(radius,theta)+')',
    'data-records':bucket.items.length},records);
   const size=Math.max(10,Math.min(16,7+Math.log2(bucket.items.length+1)));
   svgNode('circle',{r:size,class:'cluster-disc'},node);
   svgNode('text',{x:0,y:3,'text-anchor':'middle',class:'cluster-count'},node).textContent=String(bucket.items.length);
   const n=bucket.items.length,last=n%10,teens=n%100>=11&&n%100<=14;
   const label=bucket.label+' · '+n+' '+(!teens&&last===1?'запись':!teens&&last>=2&&last<=4?'записи':'записей');
   svgNode('title',{},node).textContent=label;
   active(node,label,()=>{

    category.value=name;setFocusGroup(name);zoom=1.68;
    groupFilter=bucket.key==='more'||detailZoom?null:{key:bucket.key,label:bucket.label};
    selected=null;render();
    const heading=el('detail').querySelector('h3');
    if(!fullMap&&heading){heading.tabIndex=-1;heading.focus({preventScroll:true})}
    else svg.querySelector<SVGElement>('[data-sector="'+name+'"]')?.focus({preventScroll:true});
   });
  });
  const control=svgNode('g',{class:'orbit-label',transform:'translate('+polar(239,a)+')'},sector);
  svgNode('rect',{x:-42,y:-12,width:84,height:27,rx:4,fill:'transparent'},control);
  svgNode('text',{x:0,y:1,fill:color,'text-anchor':'middle',class:'label'},control).textContent=name.toUpperCase();
  svgNode('text',{x:0,y:13,fill:color,'text-anchor':'middle',class:'sector-count'},control).textContent=String(count);
  control.setAttribute('data-sector',name);
  control.addEventListener('focus',()=>sector.classList.add('sector-focus'));
  control.addEventListener('blur',()=>sector.classList.remove('sector-focus'));
  active(control,'Раздел '+name,()=>{
   focus(name);svg.querySelector<SVGElement>('[data-sector="'+name+'"]')?.focus({preventScroll:true});
  });
 }
 if(trace?.kind==='chat'&&trace.ids.length){
  const searchLayer=svgNode('g',{class:'brain-memory-layer','pointer-events':'none','aria-hidden':'true'},g);
  const readings:BeamRoute[]=[];
  const waves:ReturnType<typeof makeWave>[]=[];
  trace.ids.forEach((id,i)=>{
   const pos=positions.get(id);if(!pos)return;
   const [x,y]=pos;
   const d='M'+x*.43+' '+y*.43+' Q'+(x*.72-y*.11)+' '+(y*.72+x*.11)+' '+x+' '+y;
   const start=traceStarted+470+i*83;
   const path=svgNode('path',{d,class:'brain-memory-link','data-memory-id':id},searchLayer);
   if(performance.now()-start<1240&&!motionOff.matches){
    readings.push({path,start,duration:510,size:.78});
    waves.push(makeWave(searchLayer,x,y,start+400,5,21,790));
   }
  });
  animateMapLayer(searchLayer,readings,waves,motionOff);
 }
 const actionLayer=svgNode('g',{class:'brain-action-layer','pointer-events':'none','aria-hidden':'true'},g);
 const actionBeams:BeamRoute[]=[], actionWaves:ReturnType<typeof makeWave>[]=[];
 const action=trace?.kind==='change'?trace:null;
 const displayAction=action&&(action.action==='save'||(action.action==='import'&&action.ids.length));
 const stem=(x:number,y:number)=>'M'+x*.42+' '+y*.42+' Q'+(x*.69+y*.17)+' '+(y*.72-x*.17)+' '+x+' '+y;
 if(displayAction){
  const imported=action.action==='import', name=imported?'ФАЙЛЫ':'ЗАПИСЬ';
  const x=imported?-238:238,y=182, sign=imported?-1:1;
  const color=imported?'mint':'violet';
  const d='M'+x+' '+y+' C'+(159*sign)+' 135 '+(82*sign)+' 141 '+(41*sign)+' 49';
  const path=svgNode('path',{d,class:'brain-action-path '+color,'data-action-route':action.action},actionLayer);
  const dock=svgNode('g',{class:'brain-action-dock '+color,transform:'translate('+x+' '+y+')'},actionLayer);
  svgNode('circle',{r:9,class:'brain-port-ring'},dock);
  svgNode('circle',{r:2.7,class:'brain-port-dot'},dock);
  svgNode('text',{x:0,y:24,class:'brain-port','text-anchor':'middle'},dock).textContent=name;
  if(animateTrace)actionBeams.push({path,start:traceStarted,duration:580});
  action.ids.slice(0,8).forEach((id,i)=>{
   const position=positions.get(id);if(!position)return;
   const [x,y]=position;
   const path=svgNode('path',{d:stem(x,y),class:'brain-action-path '+color,'data-action-record':id},actionLayer);
   const start=traceStarted+445+i*79;
   if(animateTrace){actionBeams.push({path,start,duration:500,size:.77});actionWaves.push(makeWave(actionLayer,x,y,start+445,5,21))}
  });
 }
 if(openedTrace&&focused?.id===openedTrace.id){
  const position=positions.get(openedTrace.id);
  if(position){
   const [x,y]=position;
   const path=svgNode('path',{d:stem(x,y),class:'brain-action-path violet','data-action-route':'open'},actionLayer);
   if(!motionOff.matches&&performance.now()-openedTrace.time<1400){
    actionBeams.push({path,start:openedTrace.time,duration:520,size:.91});
    actionWaves.push(makeWave(actionLayer,x,y,openedTrace.time+465,5,20));
   }
  }
 }
 // Confirmed inter-record links use arrows, independent of temporary search routes.
 if(focused||newEdges.length){
  const drawn=new Set<string>();
  const fresh=new Set(newEdges.map(e=>e.source_id+':'+e.target_id));
  const routes=[...newEdges,...neighbors.map(n=>n.edge)];
  const allKeys=new Set(routes.map(e=>e.source_id+':'+e.target_id));
  for(const edge of routes){
   const key=edge.source_id+':'+edge.target_id,reverse=edge.target_id+':'+edge.source_id;
   const isNew=fresh.has(key);
   if(drawn.has(key)||(!isNew&&drawn.has(reverse)))continue;
   const start=positions.get(edge.source_id),end=positions.get(edge.target_id);
   if(!start||!end)continue;
   drawn.add(key);
   const dx=end[0]-start[0],dy=end[1]-start[1],distance=Math.hypot(dx,dy);
   if(distance<1)continue;
   const len=Math.min(9,distance*.25),ux=dx/distance,uy=dy/distance;
   const mx=(start[0]+end[0])*.5,my=(start[1]+end[1])*.5;
   // Bow long chords away from the core so record links don't resemble spokes.
   const outward=mx*(-uy)+my*ux;
   const bend=Math.min(182,Math.max(Math.min(94,distance*.31),2.04*(88-Math.abs(outward))))*(outward<0?-1:1);
   const cx=mx-uy*bend,cy=my+ux*bend;
   const both=!isNew&&!fresh.has(reverse)&&allKeys.has(reverse);
   const line=svgNode('path',{d:'M'+(start[0]+ux*len)+' '+(start[1]+uy*len)+' Q'+cx+' '+cy+' '+(end[0]-ux*len)+' '+(end[1]-uy*len),
    class:'atlas-relation'+(edge.target_id===focused?.id?' is-incoming':'')+(isNew?' trace-new':''),
    'marker-end':isNew?'url(#traceArrow)':'url(#relationArrow)'},edgeLayer);
   if(isNew){
    const path=svgNode('path',{d:line.getAttribute('d')!,class:'brain-action-path mint is-link','data-action-route':'link'},actionLayer);
    const start=traceStarted+(displayAction?770:0)+Math.max(0,newEdges.indexOf(edge))*100;
    if(animateTrace){
     actionBeams.push({path,start,duration:610,size:.85});
     actionWaves.push(makeWave(actionLayer,end[0],end[1],start+545,5,19));
    }
   }
   if(both){line.setAttribute('marker-start','url(#relationArrow)');drawn.add(reverse);}
  }
 }
 animateMapLayer(actionLayer,actionBeams,actionWaves,motionOff);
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
 chatRoutes=svgNode('g',{class:'brain-route-layer','pointer-events':'none','aria-hidden':'true'},g);paintChatRoutes();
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
 el('mode').textContent=focused?'ФОКУС · СВЯЗИ: '+neighbors.length:
  zoom===1?'ОБЩИЙ ВИД':Math.round(zoom*100)+'%'+(zoom>=LABEL_ZOOM?' · НАЗВАНИЯ':'');
}
function render(){
 draw();renderTrace(shownEntries());renderMapDetail();const detail=el('detail');detail.replaceChildren();detail.hidden=false;
 const entry=selectedEntry();
 if(entry){
  html('div',(entry.demo?'ПРИМЕР • ':'')+entry.category.toUpperCase(),detail).className='eyebrow';
  html('h3',entry.title,detail);showImportSource(entry,detail);html('p',entry.body,detail);renderRelations(entry,detail);
  const back=html('button','Назад к списку',detail);back.type='button';back.onclick=()=>{if(trace?.kind!=='chat'){groupFilter=null;category.value=entry.category;setFocusGroup(entry.category)}selected=null;render()};return;
 }
 if(category.value||search.value.trim()){
  const list=visible();html('h3',groupFilter?.label||category.value||'Результаты поиска',detail);
  if(!list.length)html('p','Записей не найдено.',detail);
  const result=html('div','',detail);result.className='results';
  let shown=0;
  const next=()=>{
   for(const x of list.slice(shown,shown+60)){
    const b=html('button',x.title,result);b.type='button';b.onclick=()=>selectRecord(x.id);
   }
   shown+=60;
   more.hidden=shown>=list.length;
  };
  const more=html('button','Показать ещё',detail);more.type='button';more.onclick=next;next();return;
 }
 detail.hidden=true;
}
function reset(){setTrace(null);setFocusGroup(null);groupFilter=null;category.value='';search.value='';selected=null;render()}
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
function addChatParagraph(box:HTMLElement,assistant:boolean,model?:string|null){
 const message=html('article','',box);message.className='chat-entry '+(assistant?'chat-answer':'chat-user');
 const label=html('small',assistant?'Тэнсайра':'Вы',message);label.className='speaker-label';
 if(model)label.title=model;
 const text=html(assistant?'div':'p','',message);text.className='message-text'+(assistant?' chat-prose':'');
 return {message,text};
}
function showChatMatches(m:Message,parent:HTMLElement){
 if(!m.memory_matches?.length)return;
 const list=html('details','',parent);list.className='chat-matches';
 html('summary','Совпадения в памяти · '+m.memory_matches.length,list);
 html('p',m.role==='assistant'?'Найдено по вашему сообщению. Эти записи не передавались модели.':'Найдено в локальной памяти.',list);
 const items=html('ul','',list);
 for(const item of m.memory_matches){
  const row=html('li','',items);
  const control=html('button',item.title,row);control.type='button';
  html('small',item.import_path?(item.import_source||'Файл')+' / '+item.import_path:item.category+' · локальная запись',row);
  control.onclick=()=>{
   selectRecord(item.id);
   const detail=el('detail'),heading=detail.querySelector('h3');
   if(heading&&!detail.hidden){heading.tabIndex=-1;heading.focus();}
  };
 }
}
function renderChat(){
 const box=el('messages');
 const oldTop=box.scrollTop,follow=!box.childElementCount||box.scrollHeight-box.scrollTop-box.clientHeight<45;
 const opened=new Set(Array.from(box.querySelectorAll('article:has(details[open])')).map(row=>row.id));
 box.replaceChildren();
 if(!messages.length){
  const empty=html('div','',box);empty.className='chat-welcome';
  html('span','✦',empty).setAttribute('aria-hidden','true');
  html('p',activeModel?'С чего начнём?':'Запишите первую мысль.',empty).className='welcome-title';
  html('p',activeModel?'Можно задать вопрос или продолжить разговор.':'Здесь можно сохранить мысль и увидеть, с чем она связана на карте.',empty).className='welcome-copy';
 }
 messages.forEach(m=>{
  const assistant=m.role==='assistant';
  const {message,text}=addChatParagraph(box,assistant,m.model);
  message.id='message-'+m.id;
  if(assistant)paintChatProse(m.body,text);else text.textContent=m.body;
  showChatMatches(m,message);
  if(opened.has(message.id))message.querySelector('details')?.setAttribute('open','');
 });
 box.scrollTop=follow?box.scrollHeight:oldTop;
}
function followChat(force=false){
 const box=el('messages');
 if(force||box.scrollHeight-box.scrollTop-box.clientHeight<60)box.scrollTop=box.scrollHeight;
}
category.add(new Option('Все разделы',''));for(const [name,color] of groups){
 category.add(new Option(name,name));el<HTMLSelectElement>('entryCategory').add(new Option(name,name));el<HTMLSelectElement>('importCategory').add(new Option(name,name));
 const button=html('button',name,el('legend'));button.type='button';button.style.setProperty('--swatch',color);button.onclick=()=>focus(name);
}
search.oninput=()=>{selected=null;render()};
category.onchange=()=>{selected=null;groupFilter=null;setFocusGroup(category.value||null);render()};
el('in').onclick=()=>zoomBy(.15);el('out').onclick=()=>zoomBy(-.15);el('reset').onclick=reset;
svg.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey&&!fullMap)return;e.preventDefault();zoomBy(e.deltaY<0?.12:-.12)},{passive:false});
el('new').onclick=()=>{el<HTMLSelectElement>('entryCategory').value=category.value||groups[0][0];dialog.showModal()};
el('closeDialog').onclick=()=>dialog.close();
form.onsubmit=async e=>{
 e.preventDefault();const button=form.querySelector<HTMLButtonElement>('[type=submit]')!;button.disabled=true;
 try{
  const {trace:delta,...item}=await api<Entry & {trace:Delta}>('/api/entries',Object.fromEntries(new FormData(form)));
  entries.push(item);dialog.close();form.reset();search.value='';groupFilter=null;category.value=item.category;setFocusGroup(delta.added_count?null:item.category);selected=item.id;
  setTrace({kind:'change',action:'save',label:'Новая запись',origin:'Ручной ввод · '+item.title,ids:[item.id],delta});
  render();void refreshGraph();notice('Запись сохранена в SQLite');
 }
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
 chatSubmit.dataset.state=cloudController?'stop':activeModel?'send':'save';
 chatSubmit.disabled=localSending||!initialHistoryReady||!memoryReady||settingsBusy;
 chatField.readOnly=busy;
 chatField.placeholder=activeModel?'Напишите Тэнсайре…':'Напишите мысль…';
 openSettings.disabled=busy;
 const mode=el('chatMode');mode.textContent=activeModel?shortModel(activeModel):'Локальные заметки';
 mode.title=activeModel;mode.dataset.mode=activeModel?'cloud':'local';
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
async function cloudReply(body:string,model:string,current:ChatTrace){
 const controller=new AbortController();
 cloudController=controller;updateChatControls();setCloudPhase('connecting');
 const box=el('messages');
 let preview:HTMLElement|undefined;
 let completed=false;
 try{
  const response=await fetch('/api/cloud/chat',{method:'POST',signal:controller.signal,
   headers:{'Content-Type':'application/json'},body:JSON.stringify({body,model,allow_paid:true,memory_ids:current.ids})});
  if(!response.ok||!response.body){
   const details=await response.json().catch(()=>({}));
   throw Error(details.error||'Запрос Cloud.ru не принят.');
  }
  const reader=response.body.getReader(), decoder=new TextDecoder();
  let buffer='';
  const receive=(line:string)=>{
   if(!line.trim())return;
   const event=JSON.parse(line) as CloudEvent;
   if(event.type==='saved'){
    rememberMessage(event.message);chatField.value='';renderChat();followChat(true);
    current.historyCount=event.history_count;chatProgress(current,'waiting');
   }
   else if(event.type==='delta'){
    if(!preview){
     setCloudPhase('streaming');chatProgress(current,'replying');
     const draft=addChatParagraph(box,true,model);
     draft.message.classList.add('is-writing');preview=draft.text;
    }
    const wasFollowing=box.scrollHeight-box.scrollTop-box.clientHeight<60;
    preview.append(document.createTextNode(event.text));
    if(wasFollowing)followChat(true);
   }else if(event.type==='done'){
    rememberMessage(event.message);renderChat();completed=true;setCloudPhase('done');chatProgress(current,'answered');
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
   setCloudPhase('stopped');chatProgress(current,'stopped');notice('Чтение остановлено. Уже использованные токены могут быть оплачены.');
  }else{
   setCloudPhase('error');chatProgress(current,'error',(err as Error).message);notice((err as Error).message);
  }
  if(preview?.parentElement){
   const parent=preview.parentElement;
   parent.classList.remove('is-writing');
   html('small','Показ ответа прерван',parent).className='chat-interruption';
  }
 }finally{
  cloudController=null;updateChatControls();
 }
}
chatForm.onsubmit=async e=>{
 e.preventDefault();
 if(cloudController){cloudController.abort();return}
 if(localSending||!initialHistoryReady||!memoryReady||settingsBusy)return;
 const body=chatField.value.trim();
 if(!body)return;
 const model=activeModel, current=beginChatTrace(body,model);
 if(model){await cloudReply(body,model,current);return}
 localSending=true;updateChatControls();
 try{
  rememberMessage(await api<Message>('/api/messages',{body,memory_ids:current.ids}));chatField.value='';renderChat();followChat(true);chatProgress(current,'saved-local');
 }catch(err){
  chatProgress(current,'error',(err as Error).message);notice((err as Error).message);
 }finally{localSending=false;updateChatControls()}
};
const importForm=el<HTMLFormElement>('importForm'), importFields=el<HTMLFieldSetElement>('importFields');
const importFolder=el<HTMLInputElement>('importFolder'), importFiles=el<HTMLInputElement>('importFiles');
const importSource=el<HTMLInputElement>('importSource'), importCategory=el<HTMLSelectElement>('importCategory');
const importSubmit=el<HTMLButtonElement>('importSubmit'), importClose=el<HTMLButtonElement>('importClose');
const importStatus=el('importStatus');
const allowedText=/\.(txt|md|markdown)$/i, singleSize=256*1024, batchSize=4*1024*1024;
type ImportFile={file:File;path:string};
type ImportTotals={added:number;updated:number;unchanged:number;changed_ids:number[];trace:Delta};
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
   entries=await api<Entry[]>('/api/entries');memoryAvailable=true;search.value='';groupFilter=null;category.value=section;setFocusGroup(counts.trace.added_count?null:section);selected=null;
   setTrace({kind:'change',action:'import',label:'Импорт',origin:'Файлы · '+source,ids:counts.changed_ids,delta:counts.trace,summary});
   render();void refreshGraph();
  }catch{importStatus.textContent+=' · Записи сохранены. Обновите страницу для просмотра.'}
 }catch(err){importStatus.textContent=(err as Error).message}
 finally{importing=false;importFields.disabled=false;importSubmit.disabled=false;importClose.disabled=false}
};
render();renderChat();updateChatControls();
api<Entry[]>('/api/entries').then(rows=>{entries=rows;memoryAvailable=true;render();void refreshGraph()})
 .catch(e=>{notice(e.message);el('counts').textContent='База недоступна'})
 .finally(()=>{memoryReady=true;updateChatControls()});
api<Message[]>('/api/messages').then(rows=>{
 messages=rows;renderChat();initialHistoryReady=true;updateChatControls();
}).catch(e=>notice(e.message));
