import './style.css';
import {paintChatProse} from './chat-prose';
import {animateMapLayer,makeWave,type BeamRoute} from './map-motion';
import {matchChatMemory,type MemoryHit} from './memory-match';
import {byCategory,buckets,sourceBucket,type Entry,type Edge,type Unresolved,type Graph} from './atlas-data';
import {skyPoint,starPoint,clusterNodes,noise,shot,mapTier,cameraFrame,cloudChoreography,nebulaShape} from './constellation';
const groups = [
 ['Память','#e7b471'],['Знания','#68dbce'],['Навыки','#75a9f4'],['Опыт','#c692ed'],
 ['Личность','#63dccc'],['Документы','#8cc3e9'],['Проекты','#e9b377'],['Решения','#91cfaf'],
 ['Идеи','#9084ed'],['Задачи','#9ebbe3'],['Истории','#e5a0ad'],['Связи','#66d6ba'],
] as const;
type MemoryMatch=Pick<Entry,'id'|'title'|'category'|'import_source'|'import_path'>&{lesson_takeaway?:string|null};
type LessonEvent={state:'pending'|'learned'|'known'|'cancelled';entry_id:number|null};
type LessonDraft={draft_id:string;situation:string;takeaway:string;message_id:number;body:string;created_at:string};
type LessonRef={id:number;body:string;created_at:string};
type Lesson={entry_id:number;situation:string;takeaway:string;cancelled:boolean;source_count:number;
 sources:LessonRef[];recall_count:number;recalls:LessonRef[]};
const isLessonCommand=(text:string)=>/^(?:(?:запомни )?урок|поправка) *:/iu.test(text.trim());
type Message = {id:number;body:string;created_at:string;role?:'user'|'assistant';model?:string|null;memory_matches?:MemoryMatch[];lesson_event?:LessonEvent};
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

const edgesById=new Map<number,Edge[]>(),issuesById=new Map<number,Unresolved[]>();
type Delta={added:Edge[];removed:Edge[];added_count:number;removed_count:number};
type ChatTracePhase='saving'|'saved-local'|'checking'|'waiting'|'replying'|'answered'|'stopped'|'error';
type ChatTrace={kind:'chat';ids:number[];hits:MemoryHit[];count:number;model:string;phase:ChatTracePhase;
 available:boolean;resultMessageId?:number;historyCount:number|null;error?:string;received?:boolean;
 events:Partial<Record<ChatTracePhase,number>>};
type Trace=ChatTrace|
 {kind:'change';action:'save'|'import'|'link';label:string;origin:string;ids:number[];delta:Delta;summary?:string};
let trace:Trace|null=null,traceStarted=0, memoryReady=false, memoryAvailable=false;
let chatRoutes:SVGGElement|undefined;
let openedTrace:{id:number;time:number}|null=null;
let graphEpoch=0,graphState:'loading'|'ready'|'error'='loading';
const searchIndex=new WeakMap<Entry,string>();
let camera:SVGGElement|undefined,farSky:SVGGElement|undefined,nearSky:SVGGElement|undefined;
let flightTo:number|null=null,flightPoint:readonly [number,number]|null=null;
const MAX_ZOOM=2.35;
const mapPane=el('mapPane'), expand=el<HTMLButtonElement>('expandMap');
const chatForm=el<HTMLFormElement>('chat'), chatField=el<HTMLTextAreaElement>('message');
const chatSubmit=el<HTMLButtonElement>('chatSubmit');
const chatNote=el('chatNote');
const chatBox=el<HTMLElement>('messages'),latest=el<HTMLButtonElement>('chatLatest');
const CHAT_DRAFT='tensaira.chat.draft.v1';
let chatFollowing=true;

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
function svgNode<K extends keyof SVGElementTagNameMap>(tag:K,attrs:Record<string,string|number>={},parent:SVGElement|HTMLElement=svg){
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
 selected=id;flightTo=id;panX=0;panY=0;zoom=Math.max(1.7,zoom);
 openedTrace={id,time:performance.now()};render();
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
function addPinControl(entry:Entry,parent:HTMLElement){
 if(entry.demo)return;
 const pin=html('button',entry.pinned?'★ Закреплено':'☆ Закрепить',parent);
 pin.type='button';pin.className='record-pin';pin.setAttribute('aria-pressed',String(!!entry.pinned));
 pin.onclick=async()=>{
  pin.disabled=true;
  const shouldFocus=document.activeElement===pin;
  try{
   const state=await api<{id:number;pinned:boolean}>('/api/entries/pin',{id:entry.id,pinned:!entry.pinned});
   const row=entries.find(x=>x.id===state.id);
   if(row)row.pinned=state.pinned;
   const focused=shouldFocus&&document.activeElement===pin;
   render();
   if(focused)el(fullMap?'mapDetail':'detail').querySelector<HTMLButtonElement>('.record-pin')?.focus({preventScroll:true});
  }catch(error){notice((error as Error).message);pin.disabled=false;}
 };
}
function openJournal(){
 search.value='';category.value='Опыт';selected=null;
 groupFilter={key:'lessons',label:'Уроки Тэнсайры'};setFocusGroup('Опыт');render();
}
function renderDrafts(parent:HTMLElement){
 const stack=html('section','',parent);stack.className='lesson-drafts';
 void api<LessonDraft[]>('/api/lessons/pending').then(drafts=>{
  if(!stack.isConnected||!drafts.length)return;
  const panel=html('details','',stack);
  html('summary','Черновики уроков · '+drafts.length,panel);
  html('p','Эти выводы ещё не участвуют в поиске.',panel);
  for(const draft of drafts){
   const item=html('article','',panel);
   html('h4',draft.takeaway,item);
   html('p','Из сообщения №'+draft.message_id+': «'+draft.body.slice(0,200)+(draft.body.length>200?'…':'')+'»',item);
   const actions=html('div','',item);actions.className='lesson-draft-actions';
   for(const [text,action] of [['Принять урок','approve'],['Не запоминать','dismiss']]){
    const b=html('button',text,actions);b.type='button';
    b.onclick=async()=>{
     const buttons=actions.querySelectorAll('button');buttons.forEach(button=>button.disabled=true);
     try{
      const result=await api<{entry_id:number|null}>('/api/lessons/review',{draft_id:draft.draft_id,action});
      if(result.entry_id!==null){
       entries=await api<Entry[]>('/api/entries');selectRecord(result.entry_id);void refreshGraph();
       notice('Урок добавлен в дневник.');
      }else{
       item.remove();const count=panel.querySelectorAll('article').length;
       if(count)panel.querySelector('summary')!.textContent='Черновики уроков · '+count;
       else stack.remove();
      }
     }catch(error){buttons.forEach(button=>button.disabled=false);notice((error as Error).message);}
    };
   }
  }
 }).catch(error=>{if(stack.isConnected)html('p',(error as Error).message,stack);});
}
function learnedFromMessage(event:LessonEvent|undefined){
 if(!event||!['learned','pending'].includes(event.state))return;
 if(event.state==='learned'){
  void api<Entry[]>('/api/entries').then(rows=>{entries=rows;render();return refreshGraph();})
   .catch(error=>notice((error as Error).message));
 }else if(groupFilter?.key==='lessons'&&selected===null)render();
}
function showLesson(entry:Entry,parent:HTMLElement){
 const panel=html('section','',parent);panel.className='lesson-journal';
 html('span',entry.lesson==='cancelled'?'ДНЕВНИК · УРОК ОТМЕНЁН':'ДНЕВНИК · УРОК ТЭНСАЙРЫ',panel).className='eyebrow';
 html('p',entry.body,panel).className='lesson-content';
 const status=html('p','Читаю дневник…',panel);
 const drawRefs=(title:string,total:number,rows:LessonRef[])=>{
  const list=html('details','',panel);html('summary',title+' · '+total,list);
  if(!total)html('p','Пока нет.',list);
  if(total>rows.length)html('p','Последние '+rows.length+' сообщений.',list);
  for(const row of rows){
   const b=html('button','№'+row.id+' · '+row.created_at+' UTC',list);b.type='button';
   html('p',row.body.length>170?row.body.slice(0,170)+'…':row.body,list);
   b.onclick=()=>{
    if(fullMap)setFullMap(false);
    const message=document.getElementById('message-'+row.id);
    if(message){message.tabIndex=-1;message.focus({preventScroll:true});message.scrollIntoView({block:'nearest'});}
   };
  }
 };
 void api<Lesson>('/api/lessons',{id:entry.id}).then(result=>{
  if(!panel.isConnected)return;
  status.remove();
  drawRefs('Из каких сообщений',result.source_count,result.sources);
  drawRefs('Вспомнила в чате',result.recall_count,result.recalls);
  const control=html('button',result.cancelled?'Восстановить урок':'Отменить урок',panel);
  control.type='button';control.className='lesson-toggle';
  control.onclick=async()=>{
   control.disabled=true;
   try{
    const updated=await api<Lesson>('/api/lessons',{id:entry.id,action:result.cancelled?'restore':'cancel'});
    entries=entries.map(x=>x.id===entry.id?{...x,lesson:updated.cancelled?'cancelled':'active'}:x);
    if(updated.cancelled&&trace?.kind==='chat'&&trace.ids.includes(entry.id)){
     trace.ids=trace.ids.filter(id=>id!==entry.id);
     trace.hits=trace.hits.filter(hit=>hit.id!==entry.id);
     trace.count=Math.max(0,trace.count-1);
    }
    const restore=document.activeElement===control;
    render();
    if(restore){
     const heading=el(fullMap?'mapDetail':'detail').querySelector('h3');
     if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
    }
    notice(updated.cancelled?'Урок остался в дневнике, но не участвует в поиске.':'Урок снова участвует в поиске.');
   }catch(error){notice((error as Error).message);control.disabled=false;}
  };
 }).catch(error=>{if(panel.isConnected)status.textContent=(error as Error).message});
}
function showRecordText(entry:Entry,parent:HTMLElement){
 if(entry.lesson)showLesson(entry,parent);
 else{showImportSource(entry,parent);html('p',entry.body,parent);}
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
  step('Что',!t.available?'Локальная память недоступна.':t.count?'Ядро нашло записей: '+t.count+'. Золотом показано: '+t.ids.length+'.':'Ядро не нашло совпадений в личных записях.');
  step('Куда',chatDestination(t));
  panel.lastElementChild?.lastElementChild?.setAttribute('id','traceDestination');
  for(const match of t.hits){
   const item=index.get(match.id);if(!item)continue;
   const hit=html('div','',panel);hit.className='trace-route';
   record(item,hit);
   showMemoryEvidence(match,hit);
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
function beginChatTrace(body:string,model:string,command=false):ChatTrace{
 const {hits,count}=command?{hits:[],count:0}:matchChatMemory(body,entries);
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
 const sent=t.events.waiting,received=t.events.replying??t.events.answered,saved=t.events['saved-local']??t.events.answered;
 const {toModel:sentAt,fromModel:replyAt,toChat,toDisk:persisted}=cloudChoreography(traceStarted,t.ids.length,sent,received,saved);
 // Offset the return wire so its arrow never covers the original request.
 route('chat-in','M308 -78 C226 -86 137 -84 63 -27','gold',traceStarted,610,replyAt!==undefined||frozen);
 port(310,-78,'ЧАТ','gold');
 if(t.model){
  port(-310,-78,'CLOUD.RU','sky');
  if(sentAt!==undefined)
   route('model-out','M-63 -27 C-137 -83 -226 -84 -300 -79','sky',sentAt,650,replyAt!==undefined||frozen);
  if(replyAt!==undefined){
   route('model-reply','M-302 -71 C-223 -30 -134 24 -61 14','sky',replyAt,560,frozen);
   route('chat-reply','M61 14 C134 24 223 -30 301 -71','gold',toChat!,550,frozen);
  }
 }
 if(persisted!==undefined){
  route('sqlite','M0 64 C-16 94 -16 143 0 174','mint',
   persisted,520);
  port(0,188,'НА ПК','mint');
 }
 if(!motionOff.matches&&!frozen){
  waves.push(makeWave(layer,0,0,traceStarted+540,51,t.ids.length?119:91,690));
  if(t.ids.length>1)waves.push(makeWave(layer,0,0,traceStarted+620,45,95,610));
  if(replyAt!==undefined)waves.push(makeWave(layer,0,0,replyAt+430,50,100,800));
 }
 animateMapLayer(layer,paths,waves,motionOff);
}
function setFocusGroup(name:string|null){
 focusGroup=name;flightTo=null;flightPoint=null;zoom=name?1.34:1;panX=0;panY=0;
}
function focus(name:string){

 category.value=category.value===name&&!groupFilter?'':name;
 groupFilter=null;
 setFocusGroup(category.value||null);selected=null;render();
}
function updateCamera(){
 if(!camera)return;
 const index=groups.findIndex(([name])=>name===focusGroup);
 const anchor=index<0?{x:0,y:0}:skyPoint(index);
 const [x,y]=flightPoint??[anchor.x,anchor.y];
 const frame=cameraFrame(zoom,x,y,panX,panY);
 const scaleAtCenter=(layer:SVGGElement|undefined,pose:{x:number;y:number;zoom:number})=>{
  if(layer)layer.style.transform='translate('+pose.x+'px,'+pose.y+'px) scale('+pose.zoom+')';
 };
 scaleAtCenter(camera,frame.scene);scaleAtCenter(farSky,frame.far);scaleAtCenter(nearSky,frame.near);
 mapPane.classList.toggle('map-flying',flightTo!==null&&!drag);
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
 if(!enabled)requestAnimationFrame(sizeComposer);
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
 html('h3',item.title,panel);addPinControl(item,panel);showRecordText(item,panel);renderRelations(item,panel);
}
function watchDirectory(target:HTMLButtonElement,locate:()=>SVGElement|null){
 const refresh=()=>locate()?.classList.toggle('is-previewed',target.matches(':hover,:focus-visible'));
 for(const action of ['pointerenter','pointerleave','focus','blur'])target.addEventListener(action,refresh);
}
function makeNightSky(defs:SVGDefsElement){
 const nebulae=[
  {x:146,y:190,rx:280,ry:118,angle:29,light:'#674987',opacity:.21},
  {x:630,y:432,rx:252,ry:171,angle:-35,light:'#403281',opacity:.19},
  {x:502,y:190,rx:255,ry:111,angle:19,light:'#886040',opacity:.145},
  {x:270,y:558,rx:287,ry:102,angle:-29,light:'#94476c',opacity:.15},
 ];
 const horizon=svgNode('g',{class:'constellation-backdrop','aria-hidden':'true','pointer-events':'none'});
 farSky=svgNode('g',{class:'parallax-layer sky-far'},horizon);
 nearSky=svgNode('g',{class:'parallax-layer sky-near'},horizon);
 for(const [i,n] of nebulae.entries()){
  const fog=svgNode('radialGradient',{id:'horizon-nebula-'+i},defs);
  for(const [offset,strength] of [[0,1],[.31,.55],[.66,.19],[1,0]])
   svgNode('stop',{offset:(offset*100)+'%','stop-color':n.light,'stop-opacity':n.opacity*strength},fog);
  svgNode('ellipse',{cx:n.x,cy:n.y,rx:n.rx,ry:n.ry,transform:'rotate('+n.angle+' '+n.x+' '+n.y+')',
   fill:'url(#horizon-nebula-'+i+')'},farSky);
 }
 for(let layer=0;layer<3;layer++){
  const path=Array.from({length:92},(_,j)=>{
   const i=j+layer*127, x=shot(noise(i*3)*922-83),y=shot(noise(i*3+401)*844-84);
   return 'M'+x+' '+y+'h'+(.17+noise(i+621)*1.1).toFixed(1);
  }).join(' ');
  svgNode('path',{class:'cosmic-dust dust-'+layer,d:path},layer===2?nearSky:farSky);
 }
 for(let i=0;i<24;i++){
  const x=shot(noise(i+487)*745+7),y=shot(noise(i+681)*650+10),bright=noise(i+829)>.73;
  const star=svgNode('g',{class:bright?'distant-flare':'distant-pin',transform:'translate('+x+' '+y+')'},nearSky);
  if(bright)svgNode('path',{d:'M-2.8 0h5.6 M0 -2.8v5.6',class:'distant-ray'},star);
  svgNode('circle',{r:bright?1.18:.57,class:'deep-star'},star);
 }
}
function renderDirectory(all:Map<string,Entry[]>,filtered:Map<string,Entry[]>){
 const directory=el('atlasDirectory');
 const activeElement=document.activeElement;
 const restore=activeElement instanceof HTMLElement&&directory.contains(activeElement)?activeElement.dataset.directoryKey:undefined;
 const top=directory.scrollTop,left=directory.scrollLeft;
 directory.replaceChildren();
 const label=html('div','',directory);label.className='directory-heading';
 html('span','СОЗВЕЗДИЯ',label);html('small',String(all.size).padStart(2,'0'),label);
 const allButton=html('button','Вся память',directory);allButton.type='button';allButton.className='directory-all';allButton.dataset.directoryKey='all';
 allButton.setAttribute('aria-pressed',String(!category.value&&!search.value.trim()));allButton.onclick=()=>reset();
 const picked=selectedEntry();
 groups.forEach(([name],index)=>{
  const rows=all.get(name)||[];
  if(!rows.length&&category.value!==name&&name!=='Опыт')return;
  const btn=html('button','',directory);
  btn.type='button';btn.className='directory-group';btn.dataset.directoryKey='group-'+index;
  btn.style.setProperty('--constellation',skyPoint(index).color);
  html('span',name,btn);html('small',String(rows.length),btn);
  btn.setAttribute('aria-pressed',String(category.value===name));
  btn.onclick=()=>focus(name);
  watchDirectory(btn,()=>svg.querySelector<SVGElement>('[data-name="'+name+'"]'));
  if(category.value!==name&&picked?.category!==name)return;
  if(name==='Опыт'){
   const count=rows.filter(row=>row.lesson).length;
   const journal=html('button','✦ Уроки Тэнсайры · '+count,directory);
   journal.className='directory-journal';journal.type='button';journal.dataset.directoryKey='journal';
   journal.setAttribute('aria-pressed',String(groupFilter?.key==='lessons'));
   journal.onclick=openJournal;
  }
  const subset=filtered.get(name)||[], list=html('div','',directory);list.className='directory-sample';
  const ordered=[...subset.filter(row=>row.pinned),...subset.filter(row=>!row.pinned)];
  const shortlist=picked?.category===name?[picked,...ordered.filter(row=>row.id!==picked.id)].slice(0,7):ordered.slice(0,7);
  for(const entry of shortlist){
   const record=html('button',(entry.pinned?'★ ':'')+entry.title,list);record.type='button';record.dataset.directoryKey='note-'+entry.id;
   record.setAttribute('aria-pressed',String(selected===entry.id));record.title=entry.title;
   record.onclick=()=>selectRecord(entry.id);
   watchDirectory(record,()=>svg.querySelector<SVGElement>('[data-key="star-'+entry.id+'"]'));
  }
  if(subset.length>7){
   const more=html('button','Все записи · '+subset.length,list);
   more.type='button';more.dataset.directoryKey='more-'+index;
   more.onclick=()=>{
    if(fullMap)setFullMap(false);
    selected=null;render();
    const heading=el('detail').querySelector('h3');
    if(heading){heading.tabIndex=-1;heading.focus();}
   };
  }
 });
 if(!all.size)html('p','Записей пока нет.',directory);
 directory.scrollTop=top;directory.scrollLeft=left;
 if(restore)Array.from(directory.querySelectorAll<HTMLButtonElement>('[data-directory-key]'))
  .find(item=>item.dataset.directoryKey===restore)?.focus({preventScroll:true});
}
function clampConstellation(n:number){return Math.min(64,28+Math.log2(1+n)*5.5)}
function draw(){
 const sourceRows=shownEntries(),list=visible(sourceRows);
 const focused=selectedEntry(),neighbors=focused?linked(focused.id):[];
 const traced=new Set<number>(trace?.ids.slice(0,8)||[]);
 const newEdges=trace?.kind==='change'?trace.delta.added.slice(0,8):[];
 for(const edge of newEdges){traced.add(edge.source_id);traced.add(edge.target_id)}
 const priority=new Set<number>([...traced,...(focused?[focused.id,...neighbors.slice(0,28).map(x=>x.item.id)]:[])]);
 const animateTrace=trace?.kind==='change'&&performance.now()-traceStarted<2200&&!motionOff.matches;
 mapPane.classList.toggle('memory-tracing',!!trace&&animateTrace&&(trace.kind==='chat'||trace.ids.length>0));
 const useAll=!search.value.trim()&&!groupFilter;
 const nodeRows=new Map((useAll?sourceRows:list).map(row=>[row.id,row]));
 if(focused)nodeRows.set(focused.id,focused);
 for(const {item} of neighbors.slice(0,28))nodeRows.set(item.id,item);
 for(const row of sourceRows)if(traced.has(row.id))nodeRows.set(row.id,row);
 const grouped=byCategory([...nodeRows.values()]);
 const fullGroups=byCategory(sourceRows);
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
  groups.forEach((_,i)=>{
   const glow=svgNode('radialGradient',{id:'cluster-light-'+i},defs);
   const color=skyPoint(i).color;
   for(const [offset,opacity] of [['0%','.39'],['25%','.21'],['58%','.062'],['100%','0']])
    svgNode('stop',{offset,'stop-color':color,'stop-opacity':opacity},glow);
  });
  makeNightSky(defs);
  const pivot=svgNode('g',{transform:'translate(380 331)'});
  camera=svgNode('g',{class:'map-camera'},pivot);
 }
 const g=camera;g.replaceChildren();
 const labelSpecs:Array<{x:number;y:number;theta:number;item:Entry;color:string;picked:boolean}> = [];
 svgNode('circle',{r:118,fill:'url(#halo)','pointer-events':'none'},g);
 const scaffold=svgNode('g',{class:'constellation-scaffold','aria-hidden':'true','pointer-events':'none'},g);
 const edgeLayer=svgNode('g',{class:'atlas-edges','pointer-events':'none'},g);
 const wireCast=svgNode('g',{class:'atlas-link-cast','pointer-events':'none','aria-hidden':'true'},edgeLayer);
 const clusterLayer=svgNode('g',{class:'constellation-sky'},g);
 const positions=new Map<number,readonly [number,number]>();
 const tier=mapTier(zoom),detailZoom=tier==='names', overview=tier==='overview';
 mapPane.dataset.zoomTier=tier;
 let renderedGroups=0;
 for(const [i,[name]] of groups.entries()){
  const inGroup=grouped.get(name)||[];
  if(!inGroup.length)continue;
  renderedGroups++;
  const {x,y,color}=skyPoint(i),count=fullGroups.get(name)?.length??inGroup.length;
  const related=inGroup.some(row=>priority.has(row.id));
  const dim=focused?!related:!!category.value&&category.value!==name&&!related;
  const area=svgNode('g',{class:'constellation'+(dim?' is-dim':'')+(category.value===name?' is-active':''),
   'data-count':count,'data-name':name,transform:'translate('+x+' '+y+')'},clusterLayer);
  area.style.setProperty('--sector',color);
  const scoped=!!search.value.trim()||!!groupFilter;
  const compact=overview&&!scoped;
  const sparse=detailZoom&&!dim;
  const {chosen,remaining}=clusterNodes(inGroup,priority,sparse,compact);
  const glowSize=clampConstellation(count);
  const gas=nebulaShape(i,count);
  const clouds=svgNode('g',{class:'constellation-gas',transform:'rotate('+gas.tilt+')','pointer-events':'none','aria-hidden':'true'},area);
  for(const [j,lobe] of gas.lobes.entries()){
   svgNode('ellipse',{cx:lobe.x,cy:lobe.y,rx:lobe.rx,ry:lobe.ry,fill:'url(#cluster-light-'+i+')',
    class:'constellation-nebula lobe-'+j},clouds);
  }
  const axis=Math.atan2(y,x);
  const sx=62*Math.cos(axis),sy=62*Math.sin(axis),tx=x-10*Math.cos(axis),ty=y-10*Math.sin(axis);
  svgNode('path',{d:'M'+sx+' '+sy+' Q'+(x*.56+y*.09)+' '+(y*.66-x*.07)+' '+tx+' '+ty,
   class:'constellation-trunk'+(dim?' is-dim':''),stroke:color},scaffold);
  const rays=svgNode('g',{'pointer-events':'none'},area),points=svgNode('g',{},area);
  chosen.forEach((item,j)=>{
   const point=starPoint(j,i,sparse),px=x+point.x,py=y+point.y,picked=item.id===selected,isRelated=!!focused&&priority.has(item.id)&&!picked;
   const isTraced=traced.has(item.id);
   positions.set(item.id,[px,py]);
   const line=svgNode('path',{d:'M0 0 L'+shot(point.x)+' '+shot(point.y),
    class:'constellation-wire'+(picked||isRelated||isTraced?' is-hot':'')},rays);
   const faint=!!focused&&!priority.has(item.id);
   const star=svgNode('g',{class:'point constellation-star'+(faint?' record-dim':'')+
    (picked?' picked':'')+(isRelated?' related':'')+(isTraced?' is-traced':''),
    transform:'translate('+shot(point.x)+' '+shot(point.y)+')','data-key':'star-'+item.id},points);
   const pinned=!!item.pinned&&!item.demo;
   star.classList.toggle('is-pinned',pinned);
   star.classList.toggle('lesson-star',!!item.lesson);
   star.classList.toggle('lesson-cancelled',item.lesson==='cancelled');
   const r=picked?6.6:pinned?5.8:isTraced?4.9:isRelated?4.7:2.25+point.shine*1.55;
   svgNode('circle',{r:9,fill:'transparent'},star);
   svgNode('circle',{r:r*3.4,fill:'url(#cluster-light-'+i+')','pointer-events':'none'},star);
   svgNode('circle',{r,class:'star-fill'},star);
   svgNode('circle',{r:r*.39,class:'star-heart'},star);
   if(picked||isTraced)svgNode('circle',{r:r+4,class:'trace-halo'+(animateTrace?' pulse-once':'')},star);
   if(picked)svgNode('path',{d:'M-19 0h6M13 0h6M0 -19v6M0 13v6',class:'selection-ray','pointer-events':'none'},star);
   if(pinned)svgNode('path',{d:'M0 -8L8 0L0 8L-8 0Z',class:'pinned-diamond','pointer-events':'none'},star);
   svgNode('title',{},star).textContent=item.title;
   if(picked||isTraced||isRelated||(sparse&&!dim&&j<5))
    labelSpecs.push({x:px,y:py,theta:Math.atan2(point.y,point.x),item,color,picked});
   active(star,item.title+(pinned?' · закреплено':''),()=>{
    selectRecord(item.id);svg.querySelector<SVGElement>('[data-key="star-'+item.id+'"]')?.focus({preventScroll:true});
   });
   for(const event of ['pointerenter','focus'])star.addEventListener(event,()=>line.classList.add('is-hover'));
   for(const event of ['pointerleave','blur'])star.addEventListener(event,()=>line.classList.remove('is-hover'));
  });
  if(remaining.length&&!compact){
   const bySource=buckets(remaining,3);
   bySource.forEach((bucket,j)=>{
    const a=axis+j*1.4-.7,dist=glowSize+9,bx=Math.cos(a)*dist,by=Math.sin(a)*dist;
    const node=svgNode('g',{class:'atlas-cluster constellation-more',transform:'translate('+shot(bx)+' '+shot(by)+')','data-records':bucket.items.length},points);
    svgNode('circle',{r:12,class:'cluster-disc'},node);
    svgNode('text',{x:0,y:3,'text-anchor':'middle',class:'cluster-count'},node).textContent='+'+bucket.items.length;
    const title=bucket.label+' · ещё '+bucket.items.length;
    svgNode('title',{},node).textContent=title;
    active(node,title,()=>{
     category.value=name;setFocusGroup(name);groupFilter=bucket.key==='more'||sparse?null:{key:bucket.key,label:bucket.label};
     selected=null;
     if(sparse&&fullMap)setFullMap(false);
     render();
     const heading=el('detail').querySelector('h3');
     if(sparse&&heading&&!fullMap){heading.tabIndex=-1;heading.focus();}
     else svg.querySelector<SVGElement>('[data-sector="'+name+'"]')?.focus({preventScroll:true});
    });
   });
  }
  const cluster=svgNode('g',{class:'constellation-anchor','data-sector':name},area);
  svgNode('circle',{r:13,fill:'transparent'},cluster);
  svgNode('circle',{r:11,class:'anchor-orbit'},cluster);
  svgNode('circle',{r:4.7,class:'anchor-star'},cluster);
  svgNode('text',{x:0,y:-(glowSize*.42+17),'text-anchor':'middle',class:'constellation-caption'},cluster).textContent=name;
  if(compact){
   svgNode('circle',{r:16+Math.min(12,Math.log2(count+1)),class:'overview-orbit','pointer-events':'none'},cluster);
   svgNode('text',{x:0,y:36,'text-anchor':'middle',class:'overview-count','pointer-events':'none'},cluster).textContent=String(count);
  }
  active(cluster,'Созвездие '+name+' · '+count,()=>{
   focus(name);svg.querySelector<SVGElement>('[data-sector="'+name+'"]')?.focus({preventScroll:true});
  });
 }
 // Existing record links are present as a fine mesh; focus restores directed contrast.
 const mesh=svgNode('g',{class:'constellation-mesh','aria-hidden':'true','pointer-events':'none'},scaffold);
 let meshCount=0;
 if(detailZoom&&!focused){
  for(const [id,point] of positions){
   for(const edge of edgesById.get(id)||[]){
    if(edge.source_id!==id||meshCount>=170)continue;
    const target=positions.get(edge.target_id);if(!target)continue;
    const dx=target[0]-point[0],dy=target[1]-point[1],distance=Math.hypot(dx,dy);
    if(distance<14)continue;
    ++meshCount;
    svgNode('line',{x1:point[0]+dx*4/distance,y1:point[1]+dy*4/distance,
     x2:target[0]-dx*7/distance,y2:target[1]-dy*7/distance,class:'constellation-known-wire',
     'marker-end':'url(#relationArrow)'},mesh);
   }
  }
 }

 if(trace?.kind==='chat'&&trace.ids.length){
  const timing=cloudChoreography(traceStarted,trace.ids.length);
  const searchLayer=svgNode('g',{class:'brain-memory-layer','pointer-events':'none','aria-hidden':'true'},g);
  const readings:BeamRoute[]=[];
  const waves:ReturnType<typeof makeWave>[]=[];
  trace.ids.forEach((id,i)=>{
   const pos=positions.get(id);if(!pos)return;
   const [x,y]=pos;
   const len=Math.hypot(x,y)||1,radial=52/len;
   const d='M'+x*radial+' '+y*radial+' Q'+(x*.72-y*.125)+' '+(y*.72+x*.125)+' '+x+' '+y;
   const start=timing.startBranch(i);
   svgNode('path',{d,class:'branch-backlight','pointer-events':'none'},searchLayer);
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
   const d='M'+(start[0]+ux*len)+' '+(start[1]+uy*len)+' Q'+cx+' '+cy+' '+(end[0]-ux*len)+' '+(end[1]-uy*len);
   svgNode('path',{d,class:'atlas-link-halo'+(isNew?' is-new':'')},wireCast);
   const line=svgNode('path',{d,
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
   const w=Math.min(151,[...shown].length*(picked?6.1:5.4)+7),preferRight=Math.cos(theta)>=0;
   const gap=picked?15:8;
   const right=preferRight?x+gap+w<363:x-gap-w< -361;
   const left=right?x+gap:x-gap-w;
   const baseline=[-8,11,-20,25].map(n=>y+n).find(n=>!bounds.some(b=>
    (b.x-5)<left+w&&b.x+b.w+5>left&&Math.abs(b.y-n)<15));
   if(baseline===undefined)return;
   bounds.push({x:left,y:baseline,w});
   if(picked){
    const tag=svgNode('g',{class:'map-selected-label'},labels);
    tag.style.setProperty('--pin',color);
    svgNode('path',{d:'M'+(x+(right?9:-9))+' '+(y-2)+' L'+(right?left:left+w)+' '+(baseline-4),class:'map-label-leader'},tag);
    svgNode('rect',{x:left-5,y:baseline-13,width:w+10,height:20,rx:4,class:'map-label-plaque'},tag);
    svgNode('text',{x:left+2,y:baseline+1,class:'record-title picked'},tag).textContent=shown;
   }else svgNode('text',{x:right?x+gap:x-gap,y:baseline,'text-anchor':right?'start':'end',
    fill:color,class:'record-title'},labels).textContent=shown;
  });
 }
 chatRoutes=svgNode('g',{class:'brain-route-layer','pointer-events':'none','aria-hidden':'true'},g);paintChatRoutes();
 const core=svgNode('g',{class:'core'},g);
 svgNode('circle',{r:65,class:'core-aura'},core);
 svgNode('circle',{r:53,fill:'transparent','pointer-events':'all'},core);
 svgNode('circle',{r:39,fill:'none',stroke:'#f9e3ae','stroke-opacity':'.24','stroke-dasharray':'1 6'},core);
 svgNode('path',{d:'M-42 0h16 M26 0h16 M0 -41v15 M-15 -15l-6 -6 M15 -15l6 -6 M-15 15l-6 6 M15 15l6 6',
  class:'core-diffraction','pointer-events':'none'},core);
 svgNode('path',{d:'M0 -28 Q3 -3 28 0 Q3 3 0 28 Q-3 3 -28 0 Q-3 -3 0 -28Z',class:'constellation-core-light'},core);
 svgNode('circle',{r:5.8,fill:'#fffbe8'},core);
 const work=svgNode('g',{class:'core-work','aria-hidden':'true','pointer-events':'none'},core);
 svgNode('circle',{r:42,class:'core-track'},work);
 svgNode('circle',{r:42,class:'core-sweep'},work);
 svgNode('circle',{r:30,class:'core-ripple'},work);
 svgNode('circle',{r:30,class:'core-ripple core-ripple-delay'},work);
 svgNode('text',{x:0,y:37,'text-anchor':'middle',class:'core-label'},core).textContent=coreCaption[cloudPhase];
 active(core,'Ядро: общий вид',()=>{reset();svg.querySelector<SVGElement>('.core')?.focus({preventScroll:true})});
 flightPoint=flightTo===null?null:positions.get(flightTo)??null;
 updateCamera();
 el('counts').textContent=renderedGroups+' групп · '+list.length+' / '+sourceRows.length+' записей';
 el('mode').textContent=focused?'ФОКУС · СВЯЗИ: '+neighbors.length:
  tier==='overview'?'СОЗВЕЗДИЯ':(tier==='stars'?'ЗВЁЗДЫ':'НАЗВАНИЯ И СВЯЗИ')+' · '+Math.round(zoom*100)+'%';
}
function render(){
 draw();renderDirectory(byCategory(shownEntries()),byCategory(visible()));renderTrace(shownEntries());renderMapDetail();const detail=el('detail');detail.replaceChildren();detail.hidden=false;
 const entry=selectedEntry();
 if(entry){
  html('div',(entry.demo?'ПРИМЕР • ':'')+entry.category.toUpperCase(),detail).className='eyebrow';
  html('h3',entry.title,detail);addPinControl(entry,detail);showRecordText(entry,detail);renderRelations(entry,detail);
  const back=html('button','Назад к списку',detail);back.type='button';back.onclick=()=>{if(trace?.kind!=='chat'){groupFilter=null;category.value=entry.category;setFocusGroup(entry.category)}selected=null;render()};return;
 }
 if(category.value||search.value.trim()){
  const list=visible();html('h3',groupFilter?.label||category.value||'Результаты поиска',detail);
  if(groupFilter?.key==='lessons')renderDrafts(detail);
  if(!list.length)html('p',groupFilter?.key==='lessons'?'Уроков пока нет. Они появятся, когда в разговоре встретится явное правило или предпочтение.':'Записей не найдено.',detail);
  const result=html('div','',detail);result.className='results';
  let shown=0;
  const next=()=>{
   for(const x of list.slice(shown,shown+60)){
    const b=html('button',x.title+(x.lesson==='cancelled'?' · отменён':''),result);b.type='button';b.onclick=()=>selectRecord(x.id);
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
 if(mapTier(zoom)==='overview'){panX=0;panY=0;flightTo=null;flightPoint=null;focusGroup=null}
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
function addCopyReply(message:HTMLElement,body:string){
 const copy=html('button','',message);copy.type='button';copy.className='copy-reply';
 copy.title='Скопировать ответ';copy.setAttribute('aria-label',copy.title);
 const glyph=svgNode('svg',{viewBox:'0 0 20 20',width:15,height:15,'aria-hidden':'true'},copy);
 svgNode('rect',{x:7,y:6,width:9,height:11,rx:2},glyph);
 svgNode('path',{d:'M11 3H6a2 2 0 0 0-2 2v8'},glyph);
 copy.onclick=async()=>{
  try{
   if(!navigator.clipboard)throw Error();
   await navigator.clipboard.writeText(body);
   copy.classList.add('is-copied');
   copy.title='Ответ скопирован';copy.setAttribute('aria-label',copy.title);
   notice(copy.title);
   window.setTimeout(()=>{
    copy.classList.remove('is-copied');copy.title='Скопировать ответ';copy.setAttribute('aria-label',copy.title);
   },1600);
  }catch{notice('Не удалось скопировать. Выделите текст ответа вручную.')}
 };
}
function showMemoryEvidence(match:MemoryHit,parent:HTMLElement){
 const methods=match.kinds.map(kind=>({exact:'точно',form:'форма слова',typo:'похожее написание'}[kind]));
 html('small',match.fields.join(' · ')+' · '+methods.join(', ')+': '+match.words.join(', '),parent);
 if(match.excerpt)html('p',match.excerpt,parent).className='memory-excerpt';
}
function showChatMatches(m:Message,parent:HTMLElement,autoOpen:boolean){
 if(!m.memory_matches?.length)return;
 const list=html('details','',parent);list.className='chat-matches';list.open=autoOpen;
 const evidence=trace?.kind==='chat'&&trace.resultMessageId===m.id?trace.hits:[];
 html('summary','Совпадения в памяти · '+m.memory_matches.length,list);
 html('p',m.role==='assistant'?'Найдено по вашему сообщению. Эти записи не передавались модели.':'Найдено в локальной памяти.',list);
 const items=html('ul','',list);
 for(const item of m.memory_matches){
  const row=html('li','',items);
  const control=html('button',item.title,row);control.type='button';
  const lesson=entries.find(x=>x.id===item.id)?.lesson;
  html('small',item.import_path?(item.import_source||'Файл')+' / '+item.import_path:lesson?'Урок Тэнсайры'+(lesson==='cancelled'?' · отменён':''):item.category+' · локальная запись',row);
  const match=evidence.find(hit=>hit.id===item.id);
  if(item.lesson_takeaway&&lesson!=='cancelled')
   html('p',item.lesson_takeaway,row).className='lesson-recalled';
  else if(match)showMemoryEvidence(match,row);
  control.onclick=()=>{
   selectRecord(item.id);
   const detail=el('detail'),heading=detail.querySelector('h3');
   if(heading&&!detail.hidden){heading.tabIndex=-1;heading.focus();}
  };
 }
}
function renderChat(expandMemoryFor?:number){
 const box=chatBox;
 const oldTop=box.scrollTop,follow=chatFollowing;
 const opened=new Set(Array.from(box.querySelectorAll('article:has(details[open])')).map(row=>row.id));
 box.replaceChildren();
 if(!messages.length){
  const empty=html('div','',box);empty.className='chat-welcome';
  html('span','✦',empty).setAttribute('aria-hidden','true');
  html('p',activeModel?'С чего начнём?':'Спросите свою память.',empty).className='welcome-title';
  html('p',activeModel?'Можно задать вопрос или продолжить разговор.':'Тэнсайра найдёт записи на этом ПК и покажет, где совпадение. Без облачной модели.',empty).className='welcome-copy';
 }
 messages.forEach(m=>{
  const assistant=m.role==='assistant';
  const {message,text}=addChatParagraph(box,assistant,m.model);
  message.id='message-'+m.id;
  if(assistant){paintChatProse(m.body,text);addCopyReply(message,m.body);}
  else text.textContent=m.body;
  showChatMatches(m,message,expandMemoryFor===m.id||opened.has(message.id));
  const lesson=m.lesson_event;
  if(lesson?.state==='learned'||lesson?.state==='pending'){
   const learned=html('button',lesson.state==='learned'?'✦ Запомнила урок':'✦ Черновик урока',message);
   learned.type='button';learned.className='chat-lesson-event';
   learned.onclick=()=>{
    if(lesson.entry_id!==null&&entries.some(row=>row.id===lesson.entry_id))selectRecord(lesson.entry_id);
    else openJournal();
    const header=el('detail').querySelector('h3');
    if(header){header.tabIndex=-1;header.focus();}
   };
  }
 });
 box.scrollTop=follow?box.scrollHeight:oldTop;
 syncChatPosition();
}
function syncChatPosition(){
 // An atlas-only view temporarily hides the conversation.
 if(!chatBox.clientHeight)return;
 chatFollowing=chatBox.scrollHeight-chatBox.scrollTop-chatBox.clientHeight<50;
 latest.hidden=chatFollowing;
}
function followChat(force=false){
 if(force||chatFollowing)chatBox.scrollTop=chatBox.scrollHeight;
 syncChatPosition();
}
chatBox.addEventListener('scroll',syncChatPosition,{passive:true});
latest.onclick=()=>{
 chatBox.focus({preventScroll:true});followChat(true);
};
function sizeComposer(){
 if(!chatField.getClientRects().length)return;
 const follow=chatFollowing;
 chatField.style.height='auto';
 const height=chatField.scrollHeight;
 chatField.style.height=height+'px';
 chatField.style.overflowY=height>chatField.clientHeight+1?'auto':'hidden';
 if(follow)followChat(true);else syncChatPosition();
}
function clearChatDraft(){
 chatField.value='';
 try{sessionStorage.removeItem(CHAT_DRAFT)}catch{/* optional */}
 sizeComposer();
}
try{chatField.value=(sessionStorage.getItem(CHAT_DRAFT)||'').slice(0,chatField.maxLength)}catch{/* optional */}
const isMac=/Mac|iPad|iPhone/.test(navigator.platform);
el('chatKeys').textContent=isMac?'⌘ + Enter':'Ctrl + Enter';
chatField.addEventListener('input',()=>{
 try{
  if(chatField.value)sessionStorage.setItem(CHAT_DRAFT,chatField.value);
  else sessionStorage.removeItem(CHAT_DRAFT);
 }catch{/* optional */}
 sizeComposer();updateChatControls();
});
chatField.addEventListener('keydown',e=>{
 if(e.key!=='Enter'||!(e.ctrlKey||e.metaKey)||e.isComposing||e.repeat)return;
 e.preventDefault();
 if(!chatField.readOnly&&!chatSubmit.disabled)chatForm.requestSubmit(chatSubmit);
});
window.addEventListener('resize',sizeComposer,{passive:true});
if(typeof ResizeObserver!=='undefined')new ResizeObserver(()=>{
 if(chatFollowing)followChat(true);else syncChatPosition();
}).observe(chatBox);
requestAnimationFrame(sizeComposer);
category.add(new Option('Все разделы',''));for(const [name] of groups){
 category.add(new Option(name,name));el<HTMLSelectElement>('entryCategory').add(new Option(name,name));el<HTMLSelectElement>('importCategory').add(new Option(name,name));
}
search.oninput=()=>{selected=null;flightTo=null;flightPoint=null;render()};
category.onchange=()=>{selected=null;groupFilter=null;setFocusGroup(category.value||null);render()};
el('in').onclick=()=>zoomBy(mapTier(zoom)==='overview'?1.34-zoom:mapTier(zoom)==='stars'?1.72-zoom:.25);
el('out').onclick=()=>zoomBy(zoom>1.8?-.25:mapTier(zoom)==='names'?1.34-zoom:1-zoom);el('reset').onclick=reset;
svg.addEventListener('wheel',e=>{if(!e.ctrlKey&&!e.metaKey&&!fullMap)return;e.preventDefault();zoomBy(e.deltaY<0?.12:-.12)},{passive:false});
el('new').onclick=()=>{el<HTMLSelectElement>('entryCategory').value=category.value||groups[0][0];dialog.showModal()};
el('closeDialog').onclick=()=>dialog.close();
form.onsubmit=async e=>{
 e.preventDefault();const button=form.querySelector<HTMLButtonElement>('[type=submit]')!;button.disabled=true;
 try{
  const {trace:delta,...item}=await api<Entry & {trace:Delta}>('/api/entries',Object.fromEntries(new FormData(form)));
  entries=[...entries,item];dialog.close();form.reset();search.value='';groupFilter=null;category.value=item.category;setFocusGroup(delta.added_count?null:item.category);selected=item.id;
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
 const lesson=isLessonCommand(chatField.value);
 const busy=!!cloudController||localSending;
 chatSubmit.textContent=cloudController?'Стоп':lesson?'В дневник':activeModel?'Отправить':'Сохранить';
 chatSubmit.dataset.state=cloudController?'stop':activeModel?'send':'save';
 const empty=!chatField.value.trim();
 chatSubmit.dataset.empty=String(empty&&!cloudController);
 chatSubmit.disabled=localSending||!initialHistoryReady||!memoryReady||settingsBusy||(!cloudController&&empty);
 chatField.readOnly=busy;
 chatField.placeholder=activeModel?'Напишите Тэнсайре…':'Задайте вопрос памяти или запишите мысль…';
 openSettings.disabled=busy;
 const mode=el('chatMode');mode.textContent=activeModel?shortModel(activeModel):'Локальная память';
 mode.title=activeModel;mode.dataset.mode=activeModel?'cloud':'local';
 chatNote.textContent=lesson?'Урок останется на этом ПК':activeModel?'Cloud.ru · платный запрос · до 1 200 токенов':'Только на этом ПК';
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
 const box=chatBox;
 let preview:HTMLElement|undefined,waiting:HTMLElement|undefined;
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
    rememberMessage(event.message);clearChatDraft();renderChat();learnedFromMessage(event.message.lesson_event);
    waiting=html('p','Тэнсайра готовит ответ',box);waiting.className='chat-waiting';
    followChat();
    current.historyCount=event.history_count;chatProgress(current,'waiting');
   }
   else if(event.type==='delta'){
    const wasFollowing=chatFollowing;
    if(!preview){
     waiting?.remove();waiting=undefined;
     setCloudPhase('streaming');chatProgress(current,'replying');
     const draft=addChatParagraph(box,true,model);
     draft.message.classList.add('is-writing');preview=draft.text;
    }
    preview.append(document.createTextNode(event.text));
    if(wasFollowing)followChat(true);else syncChatPosition();
   }else if(event.type==='done'){
    current.resultMessageId=event.message.id;rememberMessage(event.message);renderChat();completed=true;setCloudPhase('done');chatProgress(current,'answered');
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
  waiting?.remove();syncChatPosition();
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
 followChat(true);
 const command=isLessonCommand(body);
 const model=command?'':activeModel, current=beginChatTrace(body,model,command);
 if(model){await cloudReply(body,model,current);return}
 localSending=true;updateChatControls();
 try{
  const message=await api<Message>('/api/messages',{body,memory_ids:current.ids});
  current.resultMessageId=message.id;rememberMessage(message);clearChatDraft();renderChat(message.id);chatProgress(current,'saved-local');
  learnedFromMessage(message.lesson_event);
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
