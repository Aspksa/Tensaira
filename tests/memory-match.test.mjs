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
 assert.deepEqual(result.hits,[{id:1,fields:['название']},{id:2,fields:['путь файла']}]);
 assert.deepEqual(matchChatMemory('Привет, как дела?',rows),{count:0,hits:[]});
 assert.deepEqual(matchChatMemory('что, как, для?',rows),{count:0,hits:[]});
});

test('меры подсветки не подменяют полный счётчик совпадений',()=>{
 const result=matchChatMemory('Бюджет',Array.from({length:28},(_,id)=>row(id,'Бюджет','Строка')));
 assert.equal(result.count,28);
 assert.equal(result.hits.length,8);
});
