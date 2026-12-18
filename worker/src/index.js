/**
 * Cloudflare Worker: единственная точка, которая ходит в BMS.
 * Фронтенд (GitHub Pages) получает только готовые данные и не видит токенов BMS.
 */
import { BmsClient, fetchAssignments, fetchEvents, VR_LINE_NAME } from './bms.js';
import { buildBoard, isBoardService, roleGroupKey, withEventServices } from './board.js';
import { restreams, validEdit, attachStudioVr } from './restreams.js';
import { sanitizePlan } from './plans.js';
import { parseSourceRow, sanitizePatch, isVisibleStudioMatch, buildVrStats, autoLabel, VR_LABELS } from './studios.js';
import { buildStaff, buildCandidates, buildCandidatesFromList, dateRange } from './staff.js';
import { findMissingRates, fixRates } from './rates.js';
import { matchFhmBmsIds, parseFhmCrewEdit, withCalendarAddresses } from './fhm.js';
import { verifyGoogleIdToken, signSession, verifySession, roleFor, hasSection, parseUserAccess } from './auth.js';
import { LOGIN_REQUIRED } from './session.js';

export { BmsSession } from './session.js';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MAX_RANGE_DAYS = 31;
const GOOGLE_JWKS = 'https://www.googleapis.com/oauth2/v3/certs';

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

function corsHeaders(req, env) {
  const origin = req.headers.get('origin') || '';
  const allowed = String(env.ALLOWED_ORIGIN || '').split(',').map(s => s.trim()).filter(Boolean);
  const ok = allowed.includes(origin);
  return {
    'access-control-allow-origin': ok ? origin : (allowed[0] || ''),
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

const json = (data, status, cors) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...cors } });

function checkRange(from, to) {
  if (!ISO.test(from || '') || !ISO.test(to || '')) throw new HttpError(400, 'Нужны даты from и to в формате ГГГГ-ММ-ДД');
  const start = new Date(from), end = new Date(to);
  if (isNaN(start) || isNaN(end) || start.toISOString().slice(0, 10) !== from || end.toISOString().slice(0, 10) !== to) {
    throw new HttpError(400, 'Некорректная дата');
  }
  if (from > to) throw new HttpError(400, 'Дата «с» позже даты «по»');
  if ((end - start) / 86400000 >= MAX_RANGE_DAYS) throw new HttpError(400, `Период не больше ${MAX_RANGE_DAYS} дней`);
}

async function body(req) {
  try { return await req.json(); } catch { throw new HttpError(400, 'Некорректный JSON'); }
}

let jwksCache = { at: 0, data: null };
async function fetchJwks() {
  if (jwksCache.data && Date.now() - jwksCache.at < 3600_000) return jwksCache.data;
  const r = await fetch(GOOGLE_JWKS);
  if (!r.ok) throw new Error('jwks_unavailable');
  jwksCache = { at: Date.now(), data: await r.json() };
  return jwksCache.data;
}

function sessionStub(env) {
  return env.BMS_SESSION.get(env.BMS_SESSION.idFromName('main'));
}

function makeClient(env) {
  const stub = sessionStub(env);
  return new BmsClient(force => stub.getAccessToken(force));
}

/** BMS ждёт только цифры (11–12): «8 926 877-77-45» -> 79268777745. */
export function normalizePhone(v) {
  let d = String(v || '').replace(/\D/g, '');
  if (d.length === 11 && d[0] === '8') d = '7' + d.slice(1);
  if (d.length === 10) d = '7' + d;
  return d;
}

// короткий кэш на стороне Worker: несколько человек не бомбят BMS одинаковыми запросами
const cache = new Map();
function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.p;
  const p = fn().catch(e => { cache.delete(key); throw e; });
  cache.set(key, { at: Date.now(), p });
  return p;
}
const clearCache = () => cache.clear();
const loadEvents = (client, from, to) => cached(`bms-events|${from}|${to}`, 60_000,
  () => fetchEvents(client, from, to, AbortSignal.timeout(8_000)));

async function effectiveAccess(email, env) {
  const fixed = roleFor(email, env);
  return fixed ? { role: fixed } : sessionStub(env).userAccess(email);
}

const asList = d => (Array.isArray(d) ? d : (d && (d.items || d.results)) || []);

async function loadLines(client) {
  return asList(await client.get('admin/catalog/line/list', { page: 1, size: 100 }));
}

async function loadSchedule(client, lines, from, to) {
  const entriesByLine = await Promise.all(lines.map(async line => ({
    line: { id: line.id, name: line.name },
    entries: asList(await client.get('admin/employee/schedule', {
      date_from: from, date_to: to, 'line_id__in': line.id,
    })),
  })));
  return entriesByLine;
}

async function gzip(str) {
  return new Uint8Array(await new Response(new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
}
async function gunzip(u8) {
  return new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

// Снимок месяца: один запрос в BMS на всех, остальные получают готовое из хранилища.
const inflightBoard = new Map();
const boardKey = (from, to, all) => `board-v3|${from}|${to}|${all}`;
function buildFresh(env, client, key, from, to, all) {
  if (inflightBoard.has(key)) return inflightBoard.get(key);
  const p = (async () => {
    const t0 = Date.now();
    const stats = {};
    let eventsError = '';
    const [assignments, events] = await Promise.all([
      fetchAssignments(client, from, to, AbortSignal.timeout(16_000), stats),
      loadEvents(client, from, to).catch(error => {
        eventsError = String(error.message || error).slice(0, 200);
        console.error('board events', eventsError);
        return [];
      }),
    ]);
    const items = withEventServices(assignments, events);
    const board = buildBoard(items, { all });
    const dates = items.map(i => i.event?.date).filter(Boolean).sort();
    board.meta = {
      items: items.length, fetchMs: Date.now() - t0,
      bmsTotal: stats.bmsTotal ?? null, lastDate: dates[dates.length - 1] || null,
      ...(eventsError ? { eventsError } : {}),
    };
    if (stats.bmsTotal != null && assignments.length < stats.bmsTotal) console.error('board incomplete', from, to, assignments.length, stats.bmsTotal);
    board.generatedAt = Date.now();
    try { await sessionStub(env).snapPut(key, board.generatedAt, await gzip(JSON.stringify(board))); }
    catch (error) { console.error('board snapshot', String(error.message || error)); }
    return board;
  })().finally(() => inflightBoard.delete(key));
  inflightBoard.set(key, p);
  return p;
}

async function readBoardSnapshot(env, key, from, to, all) {
  try {
    const stub = sessionStub(env);
    let snap = await stub.snapGet(key);
    const legacy = !snap.data;
    if (legacy) snap = await stub.snapGet(`board-v2|${from}|${to}|${all}`);
    if (!snap.data) return null;
    const board = JSON.parse(await gunzip(snap.data));
    if (legacy && !all) {
      // Старый снимок уже исключает категории ФХМ E/F. Применяем актуальный фильтр типов услуг.
      board.days = board.days.map(day => ({ ...day, rows: day.rows.filter(row => isBoardService(row.service)) }))
        .filter(day => day.rows.length);
      const rows = board.days.flatMap(day => day.rows);
      board.total = rows.length;
      board.leagues = [...new Set(rows.map(row => row.league).filter(Boolean))].sort();
    }
    return { ...board, stale: legacy || snap.at < snap.lw || Date.now() - snap.at > 20_000 };
  } catch (error) {
    console.error('board snapshot read', String(error.message || error));
    return null;
  }
}

function studioBoardView({ days, stale, generatedAt }) {
  return {
    stale, generatedAt,
    days: days.map(({ date, rows }) => ({
      date,
      rows: rows.map(({ eventId, eventServiceId, date, start, title, league, service, slots }) => ({
        eventId, eventServiceId, date, start, title, league, service,
        slots: { vr: slots.vr.map(({ roleName, lineId, roleId, assignmentId, status, employee }) => ({
          roleName, lineId, roleId, assignmentId, status, employee: employee ? { name: employee.name } : null,
        })) },
      })),
    })),
  };
}

function checkFhmMonth(from, to) {
  checkRange(from, to);
  const [year, month] = from.split('-').map(Number);
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  if (!from.endsWith('-01') || to !== end) throw new HttpError(400, 'Выберите один календарный месяц');
}

function fhmUnavailable(result) {
  if (result.retryAt) {
    throw new HttpError(503, result.error || 'Обновление календаря ФХМ отложено.', {
      code: 'fhm_retry', retryAt: result.retryAt,
    });
  }
  if (result.busy) throw new HttpError(503, 'Календарь ФХМ сейчас обновляется. Повторите через несколько секунд.');
  throw new HttpError(503, 'Календарь ФХМ ещё не подключён. Ключ сохраняется в разделе «Админ» → «ДХ: календарь ФХМ».', {
    code: 'fhm_not_configured',
  });
}

async function route(req, env, url, ctx) {
  const path = url.pathname;

  // ---- вход
  if (path === '/api/auth/google' && req.method === 'POST') {
    const { credential, remember } = await body(req);
    let who;
    try {
      who = await verifyGoogleIdToken(credential, { clientId: env.GOOGLE_CLIENT_ID, fetchJwks });
    } catch (e) {
      throw new HttpError(401, 'Не удалось подтвердить вход через Google');
    }
    const access = await effectiveAccess(who.email, env);
    if (!access) {
      await sessionStub(env).requestAccess(who.email, who.name);
      throw new HttpError(403, `Запрос на доступ для ${who.email} отправлен администратору. Как только его одобрят, войдите снова.`, { code: 'pending' });
    }
    if (remember === true) {
      const ttl = 30 * 24 * 3600;
      const sid = crypto.randomUUID();
      const token = await signSession({ ...who, sid }, env.SESSION_SECRET, ttl);
      await sessionStub(env).rememberDevice(who.email, sid, Date.now() + ttl * 1000);
      return { token, user: { ...who, ...access } };
    }
    const token = await signSession(who, env.SESSION_SECRET);
    return { token, user: { ...who, ...access } };
  }

  // ---- всё остальное — только с сессией
  const auth = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const user = await verifySession(auth, env.SESSION_SECRET);
  if (!user) throw new HttpError(401, 'Сессия истекла — войдите заново');
  if (path === '/api/auth/logout' && req.method === 'POST') {
    if (user.sid) await sessionStub(env).forgetDevice(user.email, user.sid);
    return { ok: true };
  }
  if (user.sid && !(await sessionStub(env).deviceActive(user.email, user.sid))) {
    throw new HttpError(401, 'Сессия завершена');
  }
  const access = await effectiveAccess(user.email, env);
  if (!access) throw new HttpError(403, 'Доступ отозван', { code: 'access_revoked' });
  const deny = () => { throw new HttpError(403, 'Недостаточно прав', { code: 'access_denied' }); };
  const admin = () => { if (access.role !== 'admin') deny(); };
  const need = (section, level) => { if (!hasSection(access, section, level)) deny(); };

  if (path === '/api/me') return { user: { email: user.email, name: user.name, ...access } };

  // ---- администрирование сессии BMS
  if (path.startsWith('/api/admin/users')) {
    admin();
    const stub = sessionStub(env);
    if (path === '/api/admin/users' && req.method === 'GET') {
      const l = await stub.usersList();
      const fixed = ['ADMIN_EMAILS', 'EDITOR_EMAILS', 'VIEWER_EMAILS'].flatMap(k => String(env[k] || '').split(',').map(x => x.trim()).filter(Boolean));
      return { owners: [...new Set(fixed)], users: l.users, requests: l.requests };
    }
    if (req.method === 'POST') {
      const data = await body(req);
      const email = data?.email;
      const e = String(email || '').trim().toLowerCase();
      if (e.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw new HttpError(400, 'Некорректный email');
      if (roleFor(e, env)) throw new HttpError(400, 'Доступ этого пользователя задан в настройках сервера');
      if (path === '/api/admin/users/access') {
        const grant = parseUserAccess(data);
        if (!grant) throw new HttpError(400, 'Выберите хотя бы один раздел или права администратора');
        await stub.userSetAccess(e, grant, user.email);
        console.log(JSON.stringify({ evt: 'userAccess', by: user.email, email: e, ...grant }));
      } else if (path === '/api/admin/users/reject') await stub.userReject(e);
      else if (path === '/api/admin/users/remove') { await stub.userRemove(e); console.log(JSON.stringify({ evt: 'userRemove', by: user.email, email: e })); }
      else throw new HttpError(404, 'Не найдено');
      return { ok: true };
    }
  }

  if (path === '/api/admin/bms/status') { admin(); return sessionStub(env).status(); }
  if (path === '/api/admin/bms/otp' && req.method === 'POST') {
    admin();
    const { phone } = await body(req);
    return sessionStub(env).requestOtp(normalizePhone(phone));
  }
  if (path === '/api/admin/bms/login' && req.method === 'POST') {
    admin();
    const { phone, code } = await body(req);
    return sessionStub(env).login(normalizePhone(phone), String(code || '').trim(), user.email);
  }

  if (path === '/api/admin/fhm' && ['GET', 'POST'].includes(req.method)) {
    admin();
    const stub = sessionStub(env);
    if (req.method === 'GET') return { configured: !!(await stub.fhmConfig()) };
    const data = await body(req);
    const key = typeof data?.key === 'string' ? data.key.trim() : '';
    if (key.length > 256 || !/^[\w-]+\.[\w-]+$/.test(key)) throw new HttpError(400, 'Введите ключ ФХМ в формате prefix.secret');
    const result = await stub.fhmConnect(key);
    if (result.configured) return { configured: true };
    if (result.invalid) throw new HttpError(400, result.error);
    fhmUnavailable(result);
  }

  if (['/api/fhm/calendar', '/api/fhm/schedule'].includes(path) && req.method === 'GET') {
    const schedule = path === '/api/fhm/schedule';
    need(schedule ? 'fhm-schedule' : 'fhm-calendar');
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    checkFhmMonth(from, to);
    const stub = sessionStub(env);
    const [result, crews] = await Promise.all([
      stub.fhmCalendar(from, to, true),
      schedule || hasSection(access, 'fhm-schedule') ? stub.fhmCrews(dateRange(from, to)) : {},
    ]);
    if (!result.calendar) fhmUnavailable(result);
    const calendar = await cached(`fhm-addresses|${from}|${result.updatedAt}`, 60_000,
      () => withCalendarAddresses(result.calendar, venues => stub.fhmVenueAddresses(venues)));
    const timing = { updatedAt: result.updatedAt, stale: !!result.stale, retryAt: result.retryAt || null };
    if (schedule && !hasSection(access, 'fhm-calendar')) {
      const matches = calendar.matches.map(({ id, date, time, duration, year, venue, venueId, location, status, copy }) =>
        ({ id, date, time, duration, year, venue, venueId, location, status, copy }));
      return { matches, crews, ...timing };
    }
    return { ...calendar, crews, ...timing };
  }

  if (path === '/api/fhm/bms-ids' && req.method === 'GET') {
    need('fhm-calendar');
    const from = url.searchParams.get('from'), to = url.searchParams.get('to');
    checkFhmMonth(from, to);
    try {
      const result = await sessionStub(env).fhmCalendar(from, to, false);
      if (!result.calendar) return { ids: {}, available: false };
      const events = await loadEvents(makeClient(env), from, to);
      return { ids: matchFhmBmsIds(result.calendar.matches, events), available: true };
    } catch {
      return { ids: {}, available: false };
    }
  }

  if (path === '/api/fhm/crew' && req.method === 'POST') {
    need('fhm-schedule', 'editor');
    const edit = parseFhmCrewEdit(await body(req));
    if (!edit) throw new HttpError(400, 'Некорректные данные бригады');
    checkRange(edit.date, edit.date);
    await sessionStub(env).fhmCrewSet(edit);
    return { value: edit.value };
  }

  const client = makeClient(env);
  const from = url.searchParams.get('from');
  const to = url.searchParams.get('to');

  if (path === '/api/restreams' && req.method === 'POST') {
    need('restreams','editor');
    const edit = await body(req);
    if (!validEdit(edit)) throw new HttpError(400,'Проверьте значение. Время события вводите в формате ЧЧ:ММ');
    if (!await sessionStub(env).restreamEdit(edit)) throw new HttpError(409,'Ячейку изменил другой сотрудник. Обновите таблицу.');
    return {ok:true};
  }
  if (path === '/api/restreams' && req.method === 'GET') {
    need('restreams');
    checkRange(from,to);
    const data = await cached('rs|'+from+'|'+to, 45000, async ()=>{
      const signal = AbortSignal.timeout(24000);
      const results = await Promise.allSettled([
        loadEvents(client,from,to),
        fetchAssignments(client,from,to,signal),
        fetchAssignments(client,from,to,signal,null,'creative')
      ]);
      if (results.every(r=>r.status==='rejected')) throw results[1].reason;
      const missing = ['мероприятия','технические назначения','творческие назначения']
        .filter((_,i)=>results[i].status==='rejected');
      return {rows:restreams(...results.map(r=>r.value || [])), missing};
    });
    const stub = sessionStub(env);
    const [edits, studios] = await Promise.all([
      stub.restreamValues(data.rows.map(r=>r.id)),
      stub.studiosGet(from,to).catch(()=>null)
    ]);
    const rows = attachStudioVr(data.rows,(studios?.matches || []).filter(isVisibleStudioMatch));
    for (const edit of Object.values(edits)) {
      delete edit[5];
      delete edit[16];
    }
    if (!hasSection(access,'restreams','editor')) {
      for (const row of Object.values(edits)) for(const col of Object.keys(row))
        if (+col>=21 && +col<=61) delete row[col];
    }
    return {rows, edits, missing:studios ? data.missing : [...data.missing,'СТУДИИ']};
  }

  if (path === '/api/board' || path === '/api/studios/board') {
    const studioBoard = path === '/api/studios/board';
    need(studioBoard ? 'studios' : 'board'); checkRange(from, to);
    const all = studioBoard || url.searchParams.get('all') === '1';
    const project = data => studioBoard ? studioBoardView(data) : data;
    const key = boardKey(from, to, all);
    const snapshot = await readBoardSnapshot(env, key, from, to, all);
    const update = () => buildFresh(env, client, key, from, to, all);
    if (snapshot && url.searchParams.get('fresh') !== '1') {
      if (snapshot.stale) ctx.waitUntil(update().catch(e => console.error('refresh', String(e))));
      return project(snapshot);
    }
    try { return project({ ...(await update()), stale: false }); }
    catch (error) {
      const timedOut = error.name === 'TimeoutError';
      const message = timedOut ? 'БМС не успела обновить доску' : String(error.message || error).slice(0, 200);
      if (snapshot) return project({ ...snapshot, stale: true, refreshError: message });
      if (timedOut) throw new HttpError(504, message);
      throw error;
    }
  }

  if (path === '/api/order') {
    if (req.method === 'POST') {
      need('board', 'editor');
      const b = await body(req);
      if (!ISO.test(b.date || '') || !Array.isArray(b.ids)) throw new HttpError(400, 'Нужны date и ids');
      const clean = arr => arr.map(Number).filter(n => Number.isInteger(n) && n !== 0).slice(0, 300);
      // раскладка колонками [[id…],[id…]] (или старый плоский список)
      const ids = b.ids.length && Array.isArray(b.ids[0])
        ? b.ids.slice(0, 40).map(c => clean(Array.isArray(c) ? c : [])).filter(c => c.length)
        : clean(b.ids);
      await sessionStub(env).orderSet(b.date, ids);
      return { ok: true };
    }
    need('board'); checkRange(from, to);
    return { orders: await sessionStub(env).orderGet(from, to) };
  }

  if (path === '/api/staff') {
    need('board'); checkRange(from, to);
    return cached(`staff|${from}|${to}`, 300_000, async () => {
      const lines = await loadLines(client);
      return buildStaff(await loadSchedule(client, lines, from, to), dateRange(from, to));
    });
  }

  if (path === '/api/employees') {
    need('board');
    const date = url.searchParams.get('date');
    const lineId = Number(url.searchParams.get('lineId'));
    if (!ISO.test(date || '') || !lineId) throw new HttpError(400, 'Нужны date и lineId');
    return cached(`cand|${date}|${lineId}`, 60_000, async () => {
      const list = asList(await client.get('users/user/employee_list', { line_id: lineId, date }));
      return { candidates: buildCandidatesFromList(list, lineId), fetchedAt: new Date().toISOString() };
    });
  }

  // ---- справочник ролей (для состава мероприятия-черновика)
  if (path === '/api/lines') {
    need('board');
    return cached('lines', 3_600_000, async () => ({
      lines: (await loadLines(client)).map(l => ({ id: l.id, name: l.name, group: roleGroupKey(l.name) })),
    }));
  }

  if (path === '/api/warehouse/service' && req.method === 'GET') {
    need('board', 'editor');
    const id = Number(url.searchParams.get('id'));
    if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, 'Нужен ID услуги БМС');
    const service = await cached(`warehouse-service|${id}`, 20_000,
      () => client.get(`projects/event_service/${id}`, undefined, AbortSignal.timeout(8_000)));
    const spec = service?.service_live_broadcast || service?.service_studio || service?.service_video_shoot_with_output;
    const counts = [spec?.dynamic_cameras, spec?.static_cameras]
      .filter(n => n !== null && n !== undefined && n !== '').map(Number)
      .filter(n => Number.isSafeInteger(n) && n >= 0);
    return { project: service?.project?.name || '', cameras: counts.length ? counts.reduce((sum, n) => sum + n, 0) : null };
  }

  // ---- мероприятия-черновики
  if (path === '/api/plans' && req.method === 'GET') {
    need('board'); checkRange(from, to);
    const st = sessionStub(env);
    const [plans, trips] = await Promise.all([st.plansGet(from, to), st.tripsGet(from, to)]);
    return { plans, trips };
  }
  if (path === '/api/trips' && req.method === 'POST') {
    need('board', 'editor');
    const b = await body(req);
    if (!/^[ep]\d{1,12}$/.test(String(b.key || '')) || !ISO.test(b.date || '')) throw new HttpError(400, 'Некорректные данные');
    await sessionStub(env).tripSet(String(b.key), b.date, b.on === true, user.name || user.email);
    return { ok: true };
  }
  if (path === '/api/plans' && req.method === 'POST') {
    need('board', 'editor');
    const b = await body(req);
    const r = sanitizePlan(b);
    if (r.error) throw new HttpError(400, r.error);
    const id = Number(b.id) > 0 ? Number(b.id) : null;
    const plan = await sessionStub(env).planSave(id, r.plan, user.name || user.email);
    if (!plan) throw new HttpError(404, 'Такого мероприятия-черновика уже нет');
    return { plan };
  }
  if (path === '/api/plans/delete' && req.method === 'POST') {
    need('board', 'editor');
    const b = await body(req);
    if (!(Number(b.id) > 0)) throw new HttpError(400, 'Нужен id');
    await sessionStub(env).planDelete(Number(b.id));
    return { ok: true };
  }

  // ---- СТУДИИ
  if (path === '/api/studios' && req.method === 'GET') {
    need('studios'); checkRange(from, to);
    const r = await sessionStub(env).studiosGet(from, to);
    return { ...r, matches: r.matches.filter(isVisibleStudioMatch) };
  }
  if (path === '/api/studios/source') {
    admin();
    const st = sessionStub(env);
    if (req.method === 'POST') {
      const b = await body(req);
      const u = String(b.url || '').trim(), k = String(b.key || '').trim();
      if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) throw new HttpError(400, 'Нужна ссылка веб-приложения Apps Script (…/exec)');
      if (!k) throw new HttpError(400, 'Нужен ключ');
      await st.studiosSrcSet({ url: u, key: k });
      return { ok: true };
    }
    const src = await st.studiosSrcGet();
    return { configured: !!src, url: src ? src.url : '' };
  }
  if (path === '/api/studios/sync' && req.method === 'POST') {
    need('studios', 'editor');
    return syncStudios(env, user.name || user.email);
  }
  if (path === '/api/studios' && req.method === 'POST') {
    need('studios', 'editor');
    const b = await body(req);
    const r = sanitizePatch(b, !b.id);
    if (r.error) throw new HttpError(400, r.error);
    const m = await sessionStub(env).studiosSave(b.id ? String(b.id) : null, r.patch, user.name || user.email);
    if (!m) throw new HttpError(404, 'Такого матча уже нет');
    return { match: m };
  }
  if (path === '/api/studios/delete' && req.method === 'POST') {
    need('studios', 'editor');
    const b = await body(req);
    if (!(await sessionStub(env).studiosDelete(String(b.id || '')))) throw new HttpError(404, 'Такого матча уже нет');
    return { ok: true };
  }

  if (path === '/api/studios/vr' && req.method === 'GET') {
    need('studios');
    const { stats, at, manual } = await sessionStub(env).vrGet();
    const today = new Date().toISOString().slice(0, 10);
    const vrs = Object.entries(stats).map(([name, e]) => {
      const auto = autoLabel(e, today), man = manual[name] ? manual[name].label : '';
      return { name, n: e.n, bad: e.bad, first: e.first, last: e.last, proj: e.proj, auto, manual: man, label: man || auto };
    }).sort((a, b) => b.n - a.n);
    // ВР, у которых есть только ручная метка (в истории нет)
    for (const [name, m] of Object.entries(manual)) if (!stats[name]) vrs.push({ name, n: 0, bad: 0, first: today, last: today, proj: {}, auto: 'новичок', manual: m.label, label: m.label });
    return { vrs, at };
  }
  if (path === '/api/studios/vr/label' && req.method === 'POST') {
    admin();
    const b = await body(req);
    const name = String(b.name || '').replace(/\s+/g, ' ').trim().slice(0, 80), label = String(b.label || '');
    if (!name || !VR_LABELS.includes(label)) throw new HttpError(400, 'Некорректные данные');
    await sessionStub(env).vrLabelSet(name, label, user.name || user.email);
    return { ok: true };
  }
  if (path === '/api/studios/history/sync' && req.method === 'POST') {
    need('studios', 'editor');
    return syncVrHistory(env);
  }

  // ---- общий черновик
  if (path === '/api/draft' && req.method === 'GET') {
    need('board');
    const since = url.searchParams.get('since');
    return sessionStub(env).drafts(since === null ? null : Number(since));
  }
  if (path === '/api/draft' && req.method === 'POST') {
    need('board', 'editor');
    const b = await body(req);
    const n = k => Number(b[k]);
    if (![n('lineId'), n('employeeId')].every(x => Number.isInteger(x) && x > 0) || !Number.isInteger(n('eventServiceId')) || n('eventServiceId') === 0) throw new HttpError(400, 'Некорректные идентификаторы');
    const key = `${n('eventServiceId')}:${n('lineId')}`;
    const str = (v, max) => String(v == null ? '' : v).slice(0, max);
    await sessionStub(env).draftSet(key, {
      eventServiceId: n('eventServiceId'), lineId: n('lineId'), roleId: Number(b.roleId) || null,
      roleName: str(b.roleName, 80), date: str(b.date, 10), title: str(b.title, 160),
      employeeId: n('employeeId'), employeeName: str(b.employeeName, 120), state: str(b.state, 8),
      replaceAssignmentId: Number(b.replaceAssignmentId) > 0 ? Number(b.replaceAssignmentId) : null,
      prevName: str(b.prevName, 120),
      updateAssignmentId: Number(b.updateAssignmentId) > 0 ? Number(b.updateAssignmentId) : null,
      mountingRetry: b.mountingRetry === true,
      expenseId: Number(b.expenseId) > 0 ? Number(b.expenseId) : null,
      logistics: str(b.logistics, 200) || null,
      additionalIds: (Array.isArray(b.additionalIds) ? b.additionalIds : []).map(Number).filter(Number.isInteger).slice(0, 20),
      additionalNames: (Array.isArray(b.additionalNames) ? b.additionalNames : []).map(x => str(x, 40)).slice(0, 20),
      by: user.name || user.email, at: new Date().toISOString(),
    });
    return { ok: true };
  }
  if (path === '/api/draft/delete' && req.method === 'POST') {
    need('board', 'editor');
    const { keys, all } = await body(req);
    await sessionStub(env).draftDelete(all === true ? '*' : (Array.isArray(keys) ? keys.map(String).slice(0, 500) : []));
    return { ok: true };
  }

  // «Отправить назначение»: BMS уведомляет сотрудника, статус назначения становится «ждёт ответа»
  if (path === '/api/notify' && req.method === 'POST') {
    need('board', 'editor');
    const b = await body(req);
    const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => Number.isInteger(n) && n > 0))].slice(0, 30);
    if (!ids.length) throw new HttpError(400, 'Нет назначений для отправки');
    const sent = [], failed = [];
    for (const id of ids) {
      try { await client.postRaw(`notifications/assignments/technical/${id}/notify`, id); sent.push(id); }
      catch (e) { failed.push({ id, error: String(e.message).slice(0, 200) }); }
    }
    console.log(JSON.stringify({ evt: 'notify', by: user.email, sent, failed: failed.length }));
    if (sent.length) { await sessionStub(env).bumpBoard(); clearCache(); }
    return { sent, failed };
  }

  if ((path === '/api/assign' || path === '/api/assign/mounting/recalculate') && req.method === 'POST') {
    need('board', 'editor');
    const b = await body(req);
    const ids = ['eventServiceId', 'lineId', 'employeeId'].map(k => Number(b[k]));
    if (ids.some(n => !Number.isInteger(n) || n <= 0)) throw new HttpError(400, 'Некорректные идентификаторы');
    const stub = sessionStub(env);
    const key = `${ids[0]}:${ids[1]}`;
    const assignmentId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null;
    const updateId = assignmentId(b.updateAssignmentId);
    const mountingRecalculate = path === '/api/assign/mounting/recalculate';
    if (b.date) checkRange(b.date, b.date);
    const { result, error } = await stub.saveAssignment({
      eventServiceId: ids[0], lineId: ids[1], employeeId: ids[2], updateId,
      date: b.date || null,
      replaceId: updateId || mountingRecalculate ? null : assignmentId(b.replaceAssignmentId),
      isVr: String(b.lineName || '').trim() === VR_LINE_NAME,
      additionalIds: Array.isArray(b.additionalIds) ? b.additionalIds.slice(0, 20) : [],
      mountingRetry: b.mountingRetry === true,
      mountingRecalculate,
    });
    if (error?.name === 'AlreadyExistsError') {
      await stub.draftDelete([key]);
      throw new HttpError(409, 'Такое назначение уже есть в BMS');
    }
    if (error?.status) throw new HttpError(error.status, error.message);
    if (error) throw new Error(error.message);
    if (!mountingRecalculate && result.mountingPending) {
      const { drafts } = await stub.drafts(null);
      if (drafts[key]) await stub.draftSet(key, { ...drafts[key], updateAssignmentId: result.assignmentId,
        replaceAssignmentId: null, mountingRetry: true });
    } else if (!mountingRecalculate) await stub.draftDelete([key]);
    console.log(JSON.stringify({ evt: updateId ? 'updateAssignment' : 'assign', by: user.email, ...b, rate: result.rate }));
    await stub.bumpBoard(); clearCache();
    return result;
  }

  if (path === '/api/rates/missing') {
    need('rates'); checkRange(from, to);
    return { missing: findMissingRates(await fetchAssignments(client, from, to)) };
  }

  if (path === '/api/rates/fix' && req.method === 'POST') {
    need('rates', 'editor');
    const { from: f, to: t } = await body(req);
    checkRange(f, t);
    // список пересчитываем на сервере — не доверяем тому, что пришло из браузера
    const missing = findMissingRates(await fetchAssignments(client, f, t));
    const res = await fixRates(client, missing);
    clearCache(); await sessionStub(env).bumpBoard();
    console.log(JSON.stringify({ evt: 'fixRates', by: user.email, fixed: res.fixed.length, failed: res.failed.length }));
    return res;
  }

  throw new HttpError(404, 'Не найдено');
}

/** Читает лист-источник через Apps Script и обновляет матчи студий. */
export async function syncStudios(env, by) {
  const st = sessionStub(env);
  const src = await st.studiosSrcGet();
  if (!src) throw new HttpError(400, 'Источник не подключён: Админ → «Студии»');
  const d = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const res = await fetch(`${src.url}?key=${encodeURIComponent(src.key)}&from=${d}`, { redirect: 'follow' });
  if (!res.ok) throw new HttpError(502, 'Источник ответил ' + res.status);
  let data;
  try { data = await res.json(); } catch { throw new HttpError(502, 'Источник вернул не JSON (проверьте доступ веб-приложения)'); }
  if (data.error) throw new HttpError(502, 'Источник: ' + data.error);
  const matches = (data.rows || []).map(parseSourceRow).filter(Boolean);
  const res2 = await st.studiosSyncApply(matches, d, by);
  return { ...res2, skipped: Array.isArray(data.skipped) ? data.skipped.slice(0, 10) : [] };
}

/** Читает историю матчей из таблицы студий (тот же Apps Script, mode=history) и пересчитывает статистику ВР. */
export async function syncVrHistory(env) {
  const st = sessionStub(env);
  const src = await st.studiosSrcGet();
  if (!src) throw new HttpError(400, 'Источник не подключён: Админ → «Студии: источник матчей»');
  const res = await fetch(`${src.url}?key=${encodeURIComponent(src.key)}&mode=history`, { redirect: 'follow' });
  if (!res.ok) throw new HttpError(502, 'Источник ответил ' + res.status);
  let data;
  try { data = await res.json(); } catch { throw new HttpError(502, 'Источник вернул не JSON'); }
  if (data.error) throw new HttpError(502, 'Источник: ' + data.error);
  if (!Array.isArray(data.history)) throw new HttpError(502, 'Скрипт источника устарел: обновите его (в нём нет режима history) и заново разверните');
  const stats = buildVrStats(data.history);
  await st.vrStatsSet(stats);
  return { rows: data.history.length, vrs: Object.keys(stats).length };
}

export default {
  async fetch(req, env, ctx) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(req.url);
    if (url.pathname === '/health') return json({ ok: true }, 200, cors);
    try {
      return json(await route(req, env, url, ctx), 200, cors);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status, cors);
      const msg = String(e && e.message || e);
      if (msg.includes(LOGIN_REQUIRED)) {
        return json({ error: 'Сессия BMS не активна. Администратор должен войти в BMS (раздел «Настройки»).', code: 'bms_login' }, 503, cors);
      }
      console.error(msg);
      return json({ error: 'Ошибка BMS: ' + msg.slice(0, 300) }, 502, cors);
    }
  },

  // раз в 5 минут держим «тёплыми» снимки текущего и следующего месяца — первый заход не ждёт BMS
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {   // история ВР — раз в сутки
      const v = await sessionStub(env).vrGet();
      if (!v.at || Date.now() - Date.parse(v.at) > 20 * 3600 * 1000) await syncVrHistory(env);
    })().catch(e => { if (!/не подключ/.test(String(e.message))) console.error('vrhistory', String(e.message || e)); }));
    ctx.waitUntil(syncStudios(env, 'авто').catch(e => { if (!/не подключ/.test(String(e.message))) console.error('studios', String(e.message || e)); }));
    const client = makeClient(env);
    const now = new Date();
    for (let i = 0; i < 2; i++) {
      const y = now.getUTCFullYear(), m = now.getUTCMonth() + i;
      const d = new Date(Date.UTC(y, m, 1));
      const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
      const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      const from = `${ym}-01`, to = `${ym}-${String(last).padStart(2, '0')}`;
      ctx.waitUntil(buildFresh(env, client, boardKey(from, to, false), from, to, false).catch(e => console.error('cron', String(e))));
    }
  },
};
