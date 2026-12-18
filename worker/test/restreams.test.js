import test from 'node:test';
import assert from 'node:assert/strict';
import {restreams,validEdit} from '../src/restreams.js';
import {hasSection,parseUserAccess} from '../src/auth.js';
const service = {name:'Ретрансляция'};
const e = {id:20,date:'2026-12-19',start_time:'00:05:00',event_services:[{id:31,service},{id:32,service},{id:33,service:{name:'Студия'}}]};
test('Ретрансляции без назначений и две услуги на одно мероприятие',()=>{
  assert.deepEqual(restreams([e],[],[]).map(r=>r.id),[31,32]);
});
test('Эфир через полночь, ВР и комментатор соединяются по ID услуги',()=>{
  const x={event:e,id:31,service};
  const t={...x,service_re_broadcast:{start:'23:55:00',end:'02:10:00',recieving_studio:'А'},
    event_service_lines:[{line:{name:'📡 Выпускающий режиссер'},assignment_technical:{employee:{first_name:'Иван'}}}]};
  const c={...x,event_service_lines:[{line:{name:'Комментатор'},assignment_creative:{employee:{first_name:'Антон'}}}]};
  const rows=restreams([e],[t],[c]);
  assert.equal(rows.length,2);
  assert.deepEqual([1,4,5,6,7,15,16,19,63].map(k=>rows[0].auto[k]),['А','за 10 мин','23:55','00:05','02:10','да','Иван','Антон','31']);
});
test('Права на рестримы и запрет подмены ID и даты',()=>{
  const a=parseUserAccess({role:'scoped',permissions:{restreams:'viewer'}});
  assert.ok(hasSection(a,'restreams'));assert.ok(!hasSection(a,'restreams','editor'));
  for(const col of [0,2,3,62,63,64,'__proto__']) assert.equal(validEdit({id:42,col,previous:'',value:'01'}),[2,62].includes(col));
});

import {attachStudioVr} from '../src/restreams.js';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
const value=runInNewContext(readFileSync(new URL('../../docs/restreams.js',import.meta.url),'utf8')+'\nrestreamValue',{window:{}});

test('Дата, все варианты формата и пересчёт после изменения времени события',()=>{
  const auto={3:'2026-02-08',4:'за 15 мин',5:'09:45',6:'10:00'};
  assert.equal(value(auto,{},3),'08.02.2026');
  for(const [n,t] of [[5,'09:55'],[10,'09:50'],[15,'09:45'],[20,'09:40'],[30,'09:30'],[35,'09:25'],[45,'09:15'],[60,'09:00']]){
    assert.equal(value(auto,{4:'за '+n+' мин',5:'12:00'},5),t);
  }
  assert.equal(value(auto,{6:'00:05'},5),'23:50');
  assert.equal(value({}, {4:'за 10 мин'},5),'');
});
test('СТУДИИ: услуга, старый ID мероприятия, ручная привязка, конфликт, отсутствие ВР',()=>{
  const rows=restreams([e],[],[]);
  const m={date:e.date,eventId:31,vr:'Анна'};
  const get=ms=>attachStudioVr(rows,ms).map(r=>r.auto[16]);
  assert.deepEqual(get([m]),['Анна','']);
  assert.deepEqual(get([m,{...m,bmsId:31,vr:'Иван'}]),['Иван','']);
  assert.deepEqual(get([m,{...m,vr:'Иван'}]),['','']);
  assert.deepEqual(get([{...m,eventId:20}]),['','']);
  assert.deepEqual(get([{...m,vr:'Restream'}]),['','']);
  assert.equal(attachStudioVr(rows.slice(0,1),[{...m,eventId:20}])[0].auto[16],'Анна');
});
test('Списки, защита вычисляемых столбцов и проверка времени',()=>{
  const ok=(col,value)=>validEdit({id:42,col,previous:'',value});
  for(const col of [15,18]){
    assert.ok(ok(col,'да') && ok(col,'нет') && ok(col,''));
    assert.ok(!ok(col,'может быть'));
  }
  assert.ok(ok(4,'за 35 мин') && !ok(4,'за 25 мин'));
  assert.ok(!ok(5,'11:00') && !ok(16,'Имя') && !ok(6,'24:10'));
});
