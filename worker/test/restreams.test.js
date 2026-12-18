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
