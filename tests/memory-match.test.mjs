import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchChatMemory} from '../src/memory-match.ts';

const row=(id,title,body,extra={})=>({id,title,body,demo:false,category:'Память',...extra});

test('чат находит записи по словам, объясняет поля и не показывает примеры',()=>{
 const rows=[
  row(1,'Ёлочный проект','Инструкция по ремонту'),
  row(2,'Другое','Смета ремонта', {import_path:'Папка/ПРОЕКТ.md'}),
  row(3,'Ёлочный проект','Ремонту',{demo:true}),
  row(4,'Другое','Никакой связи'),
 ];
 const result=matchChatMemory('Пожалуйста, расскажи про елочный проект и ремонт',rows);
 assert.equal(result.count,2);
 assert.deepEqual(result.hits.map(({id,fields})=>({id,fields})),[
  {id:1,fields:['название','текст']},{id:2,fields:['текст','путь файла']},
 ]);
 assert.ok(result.hits.every(hit=>hit.kinds.includes('form')));
 assert.match(result.hits[0].excerpt,/ремонту/);
 assert.deepEqual(matchChatMemory('Привет, как дела?',rows),{count:0,hits:[]});
 assert.deepEqual(matchChatMemory('что, как, для?',rows),{count:0,hits:[]});
});

test('меры подсветки не подменяют полный счётчик совпадений',()=>{
 const result=matchChatMemory('Бюджет',Array.from({length:28},(_,id)=>row(id,'Бюджет','Строка')));
 assert.equal(result.count,28);
 assert.equal(result.hits.length,8);
});

test('несколько разных понятий важнее одного, но точная форма побеждает при равном охвате',()=>{
 const rows=[
  row(1,'Машины','Расход топлива записан здесь'),
  row(2,'Машина','фотография'),
  row(3,'Топливо','сведения'),
 ];
 const both=matchChatMemory('Расскажи о машине и топливе',rows);
 assert.equal(both.hits[0].id,1);
 assert.ok(both.hits[0].kinds.includes('form'));
 assert.equal(matchChatMemory('Машина',rows).hits[0].id,2);
 assert.equal(matchChatMemory('машина машине топливо',rows).hits[0].id,1);
});

test('без точного слова допускается только однозначная опечатка, но не догадка по цифрам',()=>{
 const rows=[row(1,'Путевой лист','Топливо'),row(2,'Смета 2026','номер')];
 assert.equal(matchChatMemory('топилво',rows).hits[0].id,1);
 assert.deepEqual(matchChatMemory('топилво',rows).hits[0].kinds,['typo']);
 assert.equal(matchChatMemory('2025',rows).count,0);
 assert.equal(matchChatMemory('топилво',[...rows,row(3,'Топилво','Слово как написано')]).count,1);
 const ambiguous=[row(3,'station',''),row(4,'statior','')];
 assert.equal(matchChatMemory('statiox',ambiguous).count,0);
});

test('фрагмент берётся рядом с совпадением глубоко в файле и не превышает лимит',()=>{
 const body='Начало текста. '.repeat(4000)+'В конце файла есть метка «технический регламент».';
 const rows=[row(1,'Отчёт',body)];
 const hit=matchChatMemory('регламента',rows).hits[0];
 assert.match(hit.excerpt,/технический регламент/);
 assert.ok(hit.excerpt.length<=162);
 assert.equal(matchChatMemory('регламента',[row(1,'Отчёт','Заменённый текст')]).count,0);
});

test('локальный корпус переиспользуется для 5000 записей, новый снимок получает свою индексацию',()=>{
 const rows=Array.from({length:5000},(_,i)=>row(i,'Журнал '+i,i%3?'Ежедневные работы':'План на завтра'));
 assert.equal(matchChatMemory('ежедневные',rows).count,3333);
 assert.equal(matchChatMemory('журнал',rows).count,5000);
 assert.equal(matchChatMemory('владивосток',rows).count,0);
 assert.equal(matchChatMemory('владивосток',[...rows,row(5000,'Владивосток','Планы')]).count,1);
});

test('отменённый урок не вспоминается, а восстановленный участвует в поиске',()=>{
 const cancelled=row(10,'Путевой лист','Сверять топливо',{lesson:'cancelled'});
 const rows=[cancelled];
 assert.equal(matchChatMemory('топливо',rows).count,0);
 assert.equal(matchChatMemory('топливо',[{...cancelled,lesson:'active'}]).hits[0].id,10);
});
