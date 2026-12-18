import {eventTitle, roleGroupKey} from './board.js';

const time = v => /^\d\d:\d\d/.test(v) ? v.slice(0,5) : '';
const minutes = t => Number(t.slice(0,2))*60 + Number(t.slice(3));
const name = p => [p?.first_name,p?.last_name].filter(Boolean).join(' ');
const person = l => name((l.assignment_technical || l.assignment_creative)?.employee) ||
  l.assignment_contractor?.contractor?.name || '';
const isRestream = x => x?.service?.name?.trim().toLowerCase() === 'ретрансляция';

export function restreams(events, technical, creative) {
  const map = new Map();
  function add(item, event, source) {
    const id = Number(item.id);
    if (!isRestream(item) || !Number.isSafeInteger(id) || id <= 0) return;
    const entry = map.get(id) || {id};
    entry[source] = item;
    if (event) entry.event = event;
    map.set(id,entry);
  }
  for (const e of events) for (const x of e.event_services || []) add(x,e,'base');
  for (const x of creative) add(x,x.event,'creative');
  for (const x of technical) add(x,x.event,'tech');
  return [...map.values()].filter(r=>r.event?.date).map(({id,event:e,base,tech,creative})=>{
    const item = tech || creative || base;
    const s = tech?.service_re_broadcast || creative?.service_re_broadcast || base?.service_re_broadcast || {};
    const start = time(s.start), eventTime = time(e.start_time);
    const diff = start && eventTime ? (minutes(eventTime)-minutes(start)+1440)%1440 : null;
    const vr = (tech?.event_service_lines || []).filter(l=>roleGroupKey(l.line?.name)==='vr');
    const comm = (creative?.event_service_lines || []).filter(l=>/комментатор/i.test(l.line?.name))
      .sort((a,b)=>a.line_serial_number-b.line_serial_number).map(person);
    const spec = String(s.tech_specification_link || '').trim();
    const auto = {
      1:s.recieving_studio || s.receiving_studio, 3:e.date,
      4:diff===0?'встык':diff && diff<720?'за '+diff+' мин':'',
      5:start, 6:eventTime, 7:time(s.end), 8:e.league?.short_name || e.league?.full_name,
      10:e.home_team?.name || eventTitle(e), 11:e.away_team?.name, 13:spec==='-'?'':spec,
      14:name(item.manager || base?.manager), 15:vr.length?'да':tech?'нет':'',
      16:vr.map(person).filter(Boolean).join(', '), 19:comm[0], 20:comm[1],
      62:e.league?.full_name, 63:String(id)
    };
    return {id,eventId:e.id,auto, cancelled:/^отмен/i.test(item.service_status || '')};
  }).sort((a,b)=>[3,6,8].reduce((d,k)=>d || (a.auto[k]||'').localeCompare(b.auto[k]||''),0)||a.id-b.id);
}

export function validEdit(p) {
  return Number.isSafeInteger(p?.id) && p.id>0 && Number.isInteger(p.col) && p.col>=1 && p.col<63 &&
    ![3,5,16].includes(p.col) &&
    (p.col!==4 || ['', ...[5,10,15,20,30,35,45,60].map(n=>'за '+n+' мин')].includes(p.value)) &&
    (![15,18].includes(p.col) || ['','да','нет'].includes(p.value)) &&
    (p.col!==6 || !p.value || /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(p.value)) && [p.value,p.previous].every(v=>typeof v==='string' && v.length<=1500);
}

// В старых выгрузках в последней колонке ID мероприятия, в новых — ID услуги.
const team = s => String(s || '').toLowerCase().replace(/ё/g,'е').replace(/[^а-яa-z0-9]/g,'');
export function attachStudioVr(rows,matches) {
  const links = new Map(rows.map(r=>[r.id,[]]));
  for(const m of matches) {
    if(m.status==='отмена')continue;
    const day = rows.filter(r=>r.auto[3]===m.date);
    const sameTeams = r => team(m.t1) && team(m.t1)===team(r.auto[10]) && team(m.t2)===team(r.auto[11]);
    const sameTime = r => Boolean((m.evStart && m.evStart===r.auto[6]) || (m.start && m.start===r.auto[5]));
    let candidates, priority;
    if(m.bmsId) {
      candidates=day.filter(r=>r.id===Number(m.bmsId));
      priority=3;
    } else if(m.eventId) {
      candidates=day.filter(r=>r.id===Number(m.eventId) || Number(r.eventId)===Number(m.eventId));
      priority=2;
    } else {
      candidates=day.filter(r=>sameTeams(r) && sameTime(r));
      priority=1;
    }
    for(const test of [sameTeams,sameTime,r=>m.studio && r.auto[1]===m.studio]) {
      if(candidates.length<=1) break;
      const exact=candidates.filter(test);
      if(exact.length) candidates=exact;
    }
    if(candidates.length===1) links.get(candidates[0].id).push({priority,vr:String(m.vr||'').trim()});
  }
  return rows.map(row=>{
    const found=links.get(row.id);
    const best=Math.max(...found.map(x=>x.priority));
    const names=[...new Set(found.filter(x=>x.priority===best).map(x=>x.vr))];
    const vr=names.length===1 && !/^restream$/i.test(names[0]) ? names[0] : '';
    return {...row,auto:{...row.auto,16:vr}};
  });
}
