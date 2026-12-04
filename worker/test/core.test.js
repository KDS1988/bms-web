import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBoard, buildRow, isTargetItem, withEventServices } from '../src/board.js';
import { BmsClient, assignEmployee, updateAssignment, AlreadyExistsError } from '../src/bms.js';
import { findMissingRates, fixRates } from '../src/rates.js';
import { buildStaff, buildCandidates, buildCandidatesFromList, dateRange } from '../src/staff.js';
import { signSession, verifySession, roleFor, hasRole, verifyGoogleIdToken, b64urlEncode } from '../src/auth.js';

const emp = (id, last, first, lineId, cat) => ({
  id, last_name: last, first_name: first, middle_name: '', phone_number: '+7',
  user_job_titles: [], user_line_categories: [{ line: { id: lineId }, category: cat }],
});

const item = (over = {}) => ({
  id: 100,
  service: { name: 'Прямая трансляция' },
  service_status: 'ok',
  additional_services: [],
  event: {
    id: 1, date: '2026-10-20', start_time: '18:00:00', end_time: '21:00:00',
    league: { short_name: 'КХЛ' }, home_team: { name: 'А' }, away_team: { name: 'Б' },
    event_description: '', additional_info: '', sport_type: {},
  },
  event_service_lines: [
    { id: 11, line: { id: 1, name: 'Выпускающий режиссер' }, status: 'x',
      assignment_technical: { id: 5, status: 'appointed', employee: emp(7, 'Иванов', 'Иван', 1, 'A'), expense_assignment_technical: { id: 1 }, logistics: null }, assignment_contractor: null },
    { id: 12, line: { id: 2, name: 'Оператор' }, status: 'x', assignment_technical: null, assignment_contractor: null },
  ],
  ...over,
});

test('фильтр доски: прямые трансляции, студии и ФХМ кроме E и F', () => {
  assert.equal(isTargetItem(item()), true);
  assert.equal(isTargetItem(item({ service: { name: 'Студия' }, service_category: 'E' })), true);
  assert.equal(isTargetItem(item({ service: { name: 'Запись' } })), false);
  const fhm = item(); fhm.event.league.short_name = 'ФХМ';
  for (const service_category of ['A', 'B', 'C', 'D', 'X', null]) {
    assert.equal(isTargetItem({ ...fhm, service_category }), true);
  }
  assert.equal(isTargetItem({ ...fhm, service_category: 'E' }), false);
  assert.equal(isTargetItem({ ...fhm, service: { name: 'Студия' }, service_category: ' f ' }), false);
  assert.equal(isTargetItem(item({ project: { name: 'ФХМ_26' }, service: { name: 'Студия' }, service_category: 'C' })), true);
  assert.equal(isTargetItem(item({ project: { name: 'ФХМ_26' }, service: { name: 'Ретрансляция' }, service_category: 'C' })), false);
  const fullName = item({ service_category: 'F' });
  fullName.event.league = { full_name: 'Федерация хоккея Москвы' };
  assert.equal(isTargetItem(fullName), false);
  const hltr = item(); hltr.event.league.short_name = 'ХЛТР';
  assert.equal(isTargetItem(hltr), true);
});

test('доска добавляет услуги из списка мероприятий и сохраняет технические назначения', () => {
  const assigned = item();
  const events = [{
    ...assigned.event,
    event_services: [
      { id: 100, service: { name: 'Прямая трансляция' } },
      { id: 101, service: { name: 'Студия' } },
      { id: 102, service: { name: 'Запись' } },
    ],
  }, {
    ...assigned.event, id: 2,
    league: { short_name: 'ФХМ' },
    event_services: [
      { id: 103, service: { name: 'Прямая трансляция' }, service_category: 'D' },
      { id: 104, service: { name: 'Студия' }, service_category: 'F' },
    ],
  }, { id: 3, event_services: {} }];
  const items = withEventServices([assigned], events);
  const rows = buildBoard(items).days.flatMap(day => day.rows);
  assert.deepEqual(rows.map(row => row.eventServiceId), [100, 101, 103]);
  assert.equal(rows[0].slots.vr[0].employee.name, 'Иванов Иван');
  assert.equal(rows[1].service, 'Студия');
  assert.equal(rows[1].eventId, assigned.event.id);
  assert.equal(rows[1].stats.total, 0);
  assert.ok(buildBoard(items, { all: true }).days.flatMap(day => day.rows).some(row => row.eventServiceId === 104));
});

test('доска ФХМ отличает услугу «Студия» от «Видеомонтажа» с таким же названием мероприятия', () => {
  const event = { id: 2, date: '2026-12-05', league: { short_name: 'ФХМ' }, additional_info: 'Студия ФХМ' };
  const editing = { service: { name: 'Видеомонтаж' }, service_category: 'D' };
  const items = withEventServices([{ id: 100, event, ...editing }], [{
    ...event, event_services: [
      { id: 100, ...editing },
      { id: 101, ...editing },
      { id: 102, service: { name: 'Студия' }, service_category: 'D' },
    ],
  }]);
  assert.deepEqual(items.map(row => row.id), [100, 102]);
  assert.deepEqual(buildBoard(items).days.flatMap(day => day.rows).map(row => [row.eventServiceId, row.service, row.title]),
    [[102, 'Студия', 'Студия ФХМ']]);
});

test('buildBoard: строка, слоты и статистика', () => {
  const board = buildBoard([item(), item({ service: { name: 'Запись' }, id: 101 })]);
  const rows = board.days.flatMap(d => d.rows);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.ok(row.stats.total >= 2);
  assert.equal(row.stats.filled, 1);
  assert.equal(row.stats.accepted, 1);
  assert.equal(row.stats.noRate, 0);
});

test('buildRow: назначение без ставки отмечается', () => {
  const it = item();
  it.event_service_lines[0].assignment_technical.expense_assignment_technical = null;
  assert.equal(buildRow(it).stats.noRate, 1);
});

const fakeFetch = routes => async (url, opts) => {
  const key = `${opts.method} ${new URL(url).pathname.replace('/api/v1/bms/', '')}`;
  const r = routes[key];
  if (!r) return new Response('nf', { status: 404 });
  const res = typeof r === 'function' ? r(opts) : r;
  return new Response(res.body === undefined ? '' : (typeof res.body === 'string' ? res.body : JSON.stringify(res.body)), { status: res.status || 200 });
};

test('БМС: прерванная загрузка доски не повторяет запрос', async () => {
  const controller = new AbortController();
  let calls = 0;
  const client = new BmsClient(async () => 'token', async (url, { signal }) => {
    calls++;
    controller.abort(new DOMException('БМС не отвечает', 'TimeoutError'));
    signal.throwIfAborted();
  });
  await assert.rejects(client.get('projects/event/list', {}, controller.signal), { name: 'TimeoutError' });
  assert.equal(calls, 1);
});

test('assignEmployee: два шага, для ВР — логистика и допуслуги', async () => {
  const calls = [];
  const f = fakeFetch({
    'GET projects/event_service_additional_service/100': { body: [{ id: 91, additional_service_id: 8 }, { id: 92, additional_service_id: 10 }, { id: 93, additional_service_id: 3 }] },
    'POST projects/assignment/technical': o => { calls.push(JSON.parse(o.body)); return { body: { id: 555 } }; },
    'POST accounting/expense/assignment/technical': o => { calls.push(JSON.parse(o.body)); return { body: {} }; },
  });
  const c = new BmsClient(async () => 't', f);
  const res = await assignEmployee(c, { eventServiceId: 100, lineId: 11, employeeId: 7, isVr: true });
  assert.equal(res.rate, 'ok');
  assert.deepEqual(calls[0].event_service_additional_service_list, [91, 92]);
  assert.match(calls[0].logistics, /удаленно/);
  assert.equal(calls[1].assignment_technical_id, 555);
  assert.equal(calls[1].line_manual_rate, null);
});

test('assignEmployee: провал ставки не глотается', async () => {
  const f = fakeFetch({
    'POST projects/assignment/technical': { body: { id: 1 } },
    'POST accounting/expense/assignment/technical': { status: 422, body: 'bad' },
  });
  const res = await assignEmployee(new BmsClient(async () => 't', f), { eventServiceId: 1, lineId: 1, employeeId: 1, isVr: false });
  assert.equal(res.rate, 'failed');
  assert.ok(res.rateError);
});

test('дубликат -> AlreadyExistsError', async () => {
  const f = fakeFetch({ 'POST projects/assignment/technical': { status: 400, body: '{"detail":"Assignment technical with such data already exists"}' } });
  await assert.rejects(
    assignEmployee(new BmsClient(async () => 't', f), { eventServiceId: 1, lineId: 1, employeeId: 1, isVr: false }),
    e => e instanceof AlreadyExistsError);
});

test('401 -> один раз обновляем токен и повторяем', async () => {
  let n = 0; const forced = [];
  const f = async () => (++n === 1 ? new Response('', { status: 401 }) : new Response('{"ok":1}', { status: 200 }));
  const c = new BmsClient(async force => { forced.push(force); return 't'; }, f);
  assert.deepEqual(await c.get('x'), { ok: 1 });
  assert.deepEqual(forced, [false, true]);
});

test('ставки: поиск и доначисление', async () => {
  const it = item();
  it.event_service_lines[0].assignment_technical.expense_assignment_technical = null;
  const missing = findMissingRates([it]);
  assert.equal(missing.length, 1);
  const f = fakeFetch({ 'POST accounting/expense/assignment/technical': { body: {} } });
  const res = await fixRates(new BmsClient(async () => 't', f), missing);
  assert.equal(res.fixed.length, 1);
  assert.equal(res.failed.length, 0);
});

test('график: статусы дней и кандидаты (свободные сверху)', () => {
  const entries = [
    { employee: emp(1, 'Бабич', 'А', 1, 'A'), days: [{ date: '2026-10-20', is_dayoff: true, assignments: [] }] },
    { employee: emp(2, 'Воронов', 'Б', 1, 'B'), days: [{ date: '2026-10-20', assignments: [{ event_service: { event: { date: '2026-10-20', start_time: '10:00:00', league: { short_name: 'КХЛ' }, home_team: { name: 'А' }, away_team: { name: 'Б' } } } }] }] },
    { employee: emp(3, 'Яковлев', 'В', 1, 'C'), days: [] },
  ];
  const c = buildCandidates(entries, '2026-10-20', 1);
  assert.deepEqual(c.map(x => x.state), ['free', 'busy', 'off']);
  assert.equal(c[0].category, 'C');
  const st = buildStaff([{ line: { id: 1, name: 'ВР' }, entries }], dateRange('2026-10-20', '2026-10-21'));
  assert.equal(st.employees.length, 3);
  assert.equal(st.employees[0].days['2026-10-20'].state, 'off');
});

test('сессия и роли', async () => {
  const tok = await signSession({ email: 'a@b.ru' }, 'secret');
  assert.equal((await verifySession(tok, 'secret')).email, 'a@b.ru');
  assert.equal(await verifySession(tok, 'other'), null);
  const old = await signSession({ email: 'a@b.ru' }, 'secret', 10, Date.now() - 60_000);
  assert.equal(await verifySession(old, 'secret'), null);
  const env = { ADMIN_EMAILS: 'Boss@x.ru', EDITOR_EMAILS: '@vsporte.ru', VIEWER_EMAILS: 'v@y.ru' };
  assert.equal(roleFor('boss@x.ru', env), 'admin');
  assert.equal(roleFor('any@vsporte.ru', env), 'editor');
  assert.equal(roleFor('v@y.ru', env), 'viewer');
  assert.equal(roleFor('z@z.ru', env), null);
  assert.ok(hasRole('admin', 'editor') && !hasRole('viewer', 'editor'));
});

test('Google ID-токен: подпись, aud, срок', async () => {
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', kp.publicKey)), kid: 'k1' };
  const enc = new TextEncoder();
  const mk = async (claims, key = kp.privateKey) => {
    const h = b64urlEncode(enc.encode(JSON.stringify({ alg: 'RS256', kid: 'k1' })));
    const p = b64urlEncode(enc.encode(JSON.stringify(claims)));
    const s = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc.encode(`${h}.${p}`));
    return `${h}.${p}.${b64urlEncode(new Uint8Array(s))}`;
  };
  const base = { iss: 'https://accounts.google.com', aud: 'cid', exp: Math.floor(Date.now() / 1000) + 600, email: 'A@B.ru', email_verified: true, name: 'A' };
  const opts = { clientId: 'cid', fetchJwks: async () => ({ keys: [jwk] }) };
  assert.equal((await verifyGoogleIdToken(await mk(base), opts)).email, 'a@b.ru');
  await assert.rejects(verifyGoogleIdToken(await mk({ ...base, aud: 'x' }), opts), /bad_audience/);
  await assert.rejects(verifyGoogleIdToken(await mk({ ...base, exp: 1 }), opts), /expired/);
  await assert.rejects(verifyGoogleIdToken(await mk({ ...base, email_verified: false }), opts), /email_not_verified/);
  const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  await assert.rejects(verifyGoogleIdToken(await mk(base, other.privateKey), opts), /bad_signature/);
});

test('телефон приводится к виду 79268777745', async () => {
  const src = await import('node:fs').then(m => m.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8'));
  const fn = new Function(src.match(/export function normalizePhone[\s\S]*?\n}\n/)[0].replace('export ', '') + '; return normalizePhone;')();
  assert.equal(fn('8 926 877-77-45'), '79268777745');
  assert.equal(fn('+7 (926) 877-77-45'), '79268777745');
  assert.equal(fn('9268777745'), '79268777745');
});

test('доска: режим «все услуги» и id назначения в слоте', () => {
  const other = item({ id: 102, service: { name: 'Запись' } });
  assert.equal(buildBoard([item(), other]).total, 1);
  assert.equal(buildBoard([item(), other], { all: true }).total, 2);
  const slot = buildBoard([item()]).days[0].rows[0].slots.vr[0];
  assert.equal(slot.assignmentId, 5);
});

test('BmsClient.delete отправляет DELETE', async () => {
  let m;
  const f = async (u, o) => { m = o.method; return new Response(null, { status: 204 }); };
  await new BmsClient(async () => 't', f).delete('projects/assignment/technical/5');
  assert.equal(m, 'DELETE');
});

test('доп.услуги: выбранные + для ВР автоматические, в назначение уходят link-id', async () => {
  const calls = [];
  const f = fakeFetch({
    'GET projects/event_service_additional_service/100': { body: [{ id: 71, additional_service_id: 5 }, { id: 72, additional_service_id: 8 }, { id: 73, additional_service_id: 9 }] },
    'POST projects/assignment/technical': o => { calls.push(JSON.parse(o.body)); return { body: { id: 9 } }; },
    'POST accounting/expense/assignment/technical': { body: {} },
  });
  const c = new BmsClient(async () => 't', f);
  const r1 = await assignEmployee(c, { eventServiceId: 100, lineId: 1, employeeId: 1, isVr: false, additionalIds: [5] });
  assert.deepEqual(calls[0].event_service_additional_service_list, [71]);
  assert.equal(r1.additionalApplied, 1);
  const r2 = await assignEmployee(c, { eventServiceId: 100, lineId: 1, employeeId: 1, isVr: true, additionalIds: [5] });
  assert.deepEqual(calls[1].event_service_additional_service_list.sort(), [71, 72]);   // 8 есть, 10 у этой услуги нет
  assert.equal(r2.additionalRequested, 3);
  const r3 = await assignEmployee(c, { eventServiceId: 100, lineId: 1, employeeId: 1, isVr: false, additionalIds: [] });
  assert.deepEqual(calls[2].event_service_additional_service_list, []);
});

test('доска: у мероприятия список доступных доп.услуг с id справочника', () => {
  const it = item({ additional_services: [{ id: 3, additional_service: { id: 11, short_name: 'МОБ', name: 'Мобильная бригада' } }] });
  const row = buildBoard([it]).days[0].rows[0];
  assert.deepEqual(row.additionalServices, [{ id: 11, short: 'МОБ', name: 'Мобильная бригада' }]);
});

test('изменение допов у назначенного: PUT назначения + ставка с additional_service_ids', async () => {
  const calls = [];
  const f = fakeFetch({
    'GET projects/event_service_additional_service/478': { body: [{ id: 673, additional_service_id: 1 }, { id: 676, additional_service_id: 4 }] },
    'PUT projects/assignment/technical/123': o => { calls.push(['assign', JSON.parse(o.body)]); return { body: { id: 123 } }; },
    'POST accounting/expense/assignment/technical': o => { calls.push(['expPost', JSON.parse(o.body)]); return { body: {} }; },
    'POST accounting/expense/assignment/technical/pre_calculate_rate': { body: { line_rate: { id: 72 }, logistics_rate: null, additional_service_rate_list: [{ id: 40 }] } },
    'PUT accounting/expense/assignment/technical/55': o => { calls.push(['expPut', JSON.parse(o.body)]); return { body: {} }; },
  });
  const c = new BmsClient(async () => 't', f);
  const r = await updateAssignment(c, { assignmentId: 123, eventServiceId: 478, lineId: 2388, employeeId: 375, additionalIds: [1] });
  assert.deepEqual(calls[0][1].event_service_additional_service_list, [673]);
  assert.equal(calls[1][0], 'expPost');
  assert.deepEqual(calls[1][1].additional_service_ids, [1]);
  assert.equal(r.rate, 'ok');
  await updateAssignment(c, { assignmentId: 123, eventServiceId: 478, lineId: 2388, employeeId: 375, additionalIds: [4], expenseId: 55 });
  assert.equal(calls[3][0], 'expPut');
  assert.deepEqual(calls[3][1].additional_service_rate_list, [40]);
  assert.equal(calls[3][1].line_rate_id, 72);
});

test('BMS: ходим только на bms-api.vsporte.ru', async () => {
  const urls = [];
  const c = new BmsClient(async () => 't', async url => { urls.push(url); return new Response('{"ok":1}', { status: 200 }); });
  await c.get('x');
  assert.ok(urls[0].startsWith('https://bms-api.vsporte.ru/api/v1/bms/'));
});

test('доска: допуслуги, уже стоящие у назначения в BMS, видны у юнита (link-id -> id справочника)', () => {
  const it = item({ additional_services: [{ id: 673, additional_service: { id: 1, short_name: 'ФЛЕШ' } }, { id: 676, additional_service: { id: 4, short_name: 'ОП' } }] });
  it.event_service_lines[0].assignment_technical.event_service_additional_service_list = [676];
  const slot = buildBoard([it]).days[0].rows[0].slots.vr[0];
  assert.deepEqual(slot.additionalIds, [4]);
  assert.equal(slot.expenseId, 1);
});

test('доска: допы назначения приходят объектами link-записей (как отдаёт BMS)', () => {
  const it = item({ additional_services: [{ id: 19388, additional_service: { id: 8, short_name: 'БК' } }] });
  it.event_service_lines[0].assignment_technical.event_service_additional_service_list = [{ id: 19388, additional_service_id: 8, additional_service: { id: 8, short_name: 'БК' } }];
  assert.deepEqual(buildBoard([it]).days[0].rows[0].slots.vr[0].additionalIds, [8]);
});

test('кандидаты из employee_list: свободные, занятые, «не может»', () => {
  const mk = (id, last, over) => ({ id, last_name: last, first_name: 'И', middle_name: '', user_line_categories: [{ line: { id: 7 }, category: '***' }], is_dayoff: false, is_assigned: false, ...over });
  const c = buildCandidatesFromList([mk(1, 'Яшин', { is_dayoff: true }), mk(2, 'Бабич', { is_assigned: true }), mk(3, 'Воронов', {})], 7);
  assert.deepEqual(c.map(x => x.state), ['free', 'busy', 'off']);
  assert.equal(c[0].category, '***');
});

test('мероприятие-черновик: проверка полей и поиск строки BMS по ID', async () => {
  const { sanitizePlan, findBmsRow } = await import('../src/plans.js');
  assert.ok(sanitizePlan({ title: '', date: '2026-11-01', slots: [] }).error);
  assert.ok(sanitizePlan({ title: 'А — Б', date: '2026-11-01', slots: [] }).error);
  const ok = sanitizePlan({ title: 'А — Б', date: '2026-11-01', start: '18:30', bmsId: '77', slots: [{ sid: 1, roleId: 5, roleName: 'Режиссер' }, { sid: 1, roleId: 6 }, { sid: 2, roleId: -1 }] });
  assert.equal(ok.plan.slots.length, 1);
  assert.equal(ok.plan.bmsId, 77);
  const rows = [{ eventServiceId: 10, eventId: 77, service: 'Студия' }, { eventServiceId: 11, eventId: 77, service: 'Прямая трансляция' }];
  assert.equal(findBmsRow({ bmsId: 77, service: 'Прямая трансляция' }, rows).eventServiceId, 11);
  assert.equal(findBmsRow({ bmsId: 10, service: 'Прямая трансляция' }, rows).eventServiceId, 10);
  assert.equal(findBmsRow({ bmsId: null }, rows), null);
});

test('доска: город, вид спорта, информация и отмена', () => {
  const it = item({ service_status: 'Отменена' });
  Object.assign(it.event, { city: 'Казань', sport_type: { name: 'Хоккей' }, additional_info: 'Плей-офф', event_description: 'Матч 3' });
  const r = buildBoard([it]).days[0].rows[0];
  assert.equal(r.city, 'Казань');
  assert.equal(r.sport, 'Хоккей');
  assert.equal(r.info, 'Плей-офф · Матч 3');
  assert.equal(r.cancelled, true);
  // без команд название берётся из информации — повторять её не нужно
  const it2 = item(); Object.assign(it2.event, { home_team: null, away_team: null, additional_info: 'Съемка ролика' });
  const r2 = buildBoard([it2], { all: true }).days[0].rows[0];
  assert.equal(r2.title, 'Съемка ролика'); assert.equal(r2.info, '');
});

test('доска: not_appointed (ещё не отправлено в BMS) — не отказ', () => {
  const it = item(); it.event_service_lines[0].assignment_technical.status = 'not_appointed';
  const r = buildBoard([it]).days[0].rows[0];
  assert.equal(r.slots.vr[0].status, 'not_appointed');
  assert.equal(r.stats.declined, 0);
});

test('доска: слот, закрытый подрядчиком, считается принятым (не жёлтым)', () => {
  const it = item();
  it.event_service_lines[1].assignment_contractor = { contractor: { name: 'ИП Берестнев Е.Г.' } };
  const r = buildBoard([it]).days[0].rows[0];
  const s = r.slots.other.concat(r.slots.cam).find(x => x.employee && x.employee.name.startsWith('ИП'));
  assert.equal(s.status, 'appointed');
});

test('BMS: отправка назначения — тело простым текстом, как делает сам BMS', async () => {
  const calls = [];
  const c = new BmsClient(async () => 't', async (url, init) => { calls.push([url, init]); return new Response('{"message":"ok"}', { status: 200 }); });
  const r = await c.postRaw('notifications/assignments/technical/43182/notify', 43182);
  assert.equal(r.message, 'ok');
  assert.ok(calls[0][0].endsWith('/notifications/assignments/technical/43182/notify'));
  assert.equal(calls[0][1].method, 'POST');
  assert.equal(calls[0][1].body, '43182');
  assert.equal(calls[0][1].headers['content-type'], 'application/x-www-form-urlencoded');
});

import { parseSourceRow, sanitizePatch, isVisibleStudioMatch, mergeDay, matchKey, repairStudiosNovember28 } from '../src/studios.js';
test('студии: разбор строки источника и слияние с сохранением правок', () => {
  const m = parseSourceRow({ studio: 'Калужская', pc: '01', date: '2026-03-01', start: '2:55', evStart: '3:00', end: '4:30', project: 'Рестрим КП Беларусь', t1: 'WTA', t2: '', vr: 'Кармен Клещевич', comm1: '', comm2: '' });
  assert.equal(m.start, '02:55'); assert.equal(m.vr, 'Кармен Клещевич');
  assert.equal(parseSourceRow({ date: '', start: '1:00', end: '2:00' }), null);
  const k = matchKey(m);
  let day = mergeDay([], [m]);
  assert.equal(day.length, 1);
  day[0].ov = { vr: true }; day[0].vr = 'Другой';
  const again = mergeDay(day, [{ ...m, vr: 'Кармен Клещевич', pc: '05' }]);
  assert.equal(again[0].vr, 'Другой'); assert.equal(again[0].pc, '05'); assert.equal(again[0].id, day[0].id);
  assert.ok(k);
  assert.equal(mergeDay(again, []).length, 1);          // правленый остаётся
  assert.equal(mergeDay(mergeDay([], [m]), []).length, 0); // нетронутый уходит
  assert.ok(sanitizePatch({ start: '25' }).error);
  assert.equal(sanitizePatch({ pc: ' 03 ' }).patch.pc, '03');
});

test('студии: заготовки без старта события исключаются из импорта и выдачи', () => {
  const base = { date: '2026-12-06', project: 'НСФЛ', start: '23:50', end: '02:00', eid: 17544 };
  assert.equal(parseSourceRow({ ...base, evStart: '' }), null);
  assert.equal(parseSourceRow({ ...base, project: 'Лига PARI', start: '23:45', end: '' }), null);
  assert.equal(parseSourceRow({ ...base, evStart: '24:00' }), null);
  const confirmed = parseSourceRow({ ...base, evStart: '0:00' });
  assert.equal(confirmed.evStart, '00:00');
  assert.equal(confirmed.start, '23:50');
  assert.equal(confirmed.end, '02:00');
  assert.equal(parseSourceRow({ ...base, evStart: '11:00', start: '', end: '' }).end, '13:00');
  const old = mergeDay([], [{ ...confirmed, evStart: '' }])[0];
  const [retained] = mergeDay([{ ...old, ov: { pc: true } }], []);
  assert.ok(!isVisibleStudioMatch(retained));
  assert.ok(isVisibleStudioMatch({ ...old, manual: true }));
  assert.ok(isVisibleStudioMatch({ ...old, evStart: undefined })); // старый формат без отдельного поля
  assert.deepEqual(mergeDay([retained], [confirmed]).filter(isVisibleStudioMatch).map(m => m.eventId), [17544]);
});

test('студии 28 ноября: ВР из источника заполняет только пустые назначения', () => {
  const date = '2026-11-28';
  const khl = [17136, 17137, 17138, 17139].map(eid => parseSourceRow({
    date, studio: 'Коломенская_ПАК', project: 'КХЛ_ПАК', start: '16:45', evStart: '17:00', end: '19:30',
    t1: `Команда ${eid}`, eid, vr: 'Дмитрий Морозов',
  }));
  const existing = mergeDay([], khl).map(m => {
    if (m.eventId === 17136) return { ...m, vr: 'Иван Иванов', ov: { vr: true } };
    return { ...m, vr: '', ov: { vr: true, pc: true } };
  });
  assert.equal(repairStudiosNovember28(existing, khl.slice(1)), null);
  const merged = mergeDay(repairStudiosNovember28(existing, khl), khl);
  assert.equal(merged.find(m => m.eventId === 17136).vr, 'Иван Иванов');
  for (const m of merged.filter(m => m.eventId >= 17137 && m.eventId <= 17139)) {
    assert.equal(m.vr, 'Дмитрий Морозов');
    assert.deepEqual(m.ov, { pc: true });
  }
});

import { buildVrStats, autoLabel } from '../src/studios.js';
test('ВР: статистика и автометки', () => {
  const rows = [];
  for (let i = 0; i < 30; i++) rows.push([`2026-0${1 + (i % 6)}-1${i % 9}`, 'Калужская', i % 3 ? 'КХЛ_ПАК' : 'НСФЛ', 'Иван Иванов', 'выполнено']);
  rows.push(['2026-02-01', 'К', 'НСФЛ', 'Новый Человек', 'выполнено'], ['2026-02-01', 'К', 'НСФЛ', 'Иван  Иванов', 'отмена']);
  const st = buildVrStats(rows);
  assert.equal(st['Иван Иванов'].n, 30); assert.equal(st['Иван Иванов'].proj['КХЛ_ПАК'], 20);
  assert.equal(autoLabel(st['Иван Иванов'], '2026-10-22'), 'опытный');
  assert.equal(autoLabel(st['Новый Человек'], '2026-10-22'), 'новичок');
  assert.equal(autoLabel({ n: 40, bad: 6, first: '2025-09-01', last: '2026-10-01' }, '2026-10-22'), 'нестабильный');
});

test('студии: ID мероприятия BMS из последнего столбца', () => {
  const base = { studio: 'К', pc: '1', date: '2026-10-30', start: '17:45', evStart: '18:00', end: '20:30', project: 'КХЛ_ПАК', t1: 'Лада', t2: '' };
  assert.equal(parseSourceRow({ ...base, eid: '15901' }).eventId, 15901);
  assert.equal(parseSourceRow({ ...base, eid: '-' }).eventId, null);
  assert.equal(parseSourceRow({ ...base }).eventId, null);
});
