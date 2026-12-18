/**
 * Клиент BMS поверх fetch. Токен достаём через getToken(force) — на практике это
 * Durable Object (см. session.js), который сериализует обновление refresh-токена.
 * Все запросы к BMS ходят только отсюда.
 */

export const BMS_HOSTS = [
  { api: 'https://bms-api.vsporte.ru/api/v1/bms', origin: 'https://bms.vsporte.ru' },
];
let hostIdx = 0;
const ACCEPT = 'application/json, text/plain, */*';

/** fetch к BMS по относительному пути; при сетевом сбое или 52x/530 пробует другой домен. */
export async function bmsFetch(fetchImpl, path, init = {}) {
  const f = fetchImpl || ((...a) => globalThis.fetch(...a));
  let lastErr, lastResp;
  for (let i = 0; i < BMS_HOSTS.length; i++) {
    const idx = (hostIdx + i) % BMS_HOSTS.length;
    const h = BMS_HOSTS[idx];
    try {
      const resp = await f(`${h.api}/${path}`, {
        ...init, headers: { accept: ACCEPT, origin: h.origin, referer: h.origin + '/', ...(init.headers || {}) },
      });
      if (resp.status >= 520 && resp.status <= 530 && i < BMS_HOSTS.length - 1) { lastResp = resp; continue; }
      hostIdx = idx;
      return resp;
    } catch (e) { lastErr = e; }
  }
  if (lastResp) return lastResp;
  throw lastErr;
}

// ВР: допуслуги из справочника (БК — графика бродкастер, рек — врезка рекламы) и фикс. логистика
export const VR_LINE_NAME = 'Выпускающий режиссер';
export const VR_ADDITIONAL_CATALOG_IDS = [8, 10];
export const VR_LOGISTICS = '📡 - Работает удаленно/не на площадке';

export class BmsError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = 'BmsError';
    this.status = status;
    this.body = body;
  }
}
export class AlreadyExistsError extends BmsError {}

const sleep = ms => new Promise(r => setTimeout(r, ms));

export class BmsClient {
  /** @param getToken async (force:boolean) => accessToken */
  constructor(getToken, fetchImpl) {
    // токен берём у Durable Object один раз на весь запрос (каждый такой вызов — отдельный subrequest,
    // а у Worker их лимит на один вызов); повторно — только после 401
    let cachedP = null;
    this.getToken = force => {
      if (force || !cachedP) cachedP = Promise.resolve(getToken(force)).catch(e => { cachedP = null; throw e; });
      return cachedP;
    };
    // fetch нельзя вызывать как метод объекта (Illegal invocation в Workers) — оборачиваем
    this.fetch = (...args) => (fetchImpl || globalThis.fetch)(...args);
  }

  async #request(method, path, { params, body, raw, signal } = {}) {
    const qs = params
      ? '?' + Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
      : '';
    const rel = `${path}${qs}`;
    let force = false;
    let lastErr;

    for (let attempt = 1; attempt <= 3; attempt++) {
      signal?.throwIfAborted();
      let resp;
      try {
        const token = await this.getToken(force);
        resp = await bmsFetch(this.fetch, rel, {
          method, signal,
          headers: {
            authorization: `Bearer ${token}`,
            ...(raw !== undefined ? { 'content-type': 'application/x-www-form-urlencoded' } : body !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          body: raw !== undefined ? String(raw) : body !== undefined ? JSON.stringify(body) : undefined,
        });
      } catch (e) {
        // сетевой сбой — повторяем (только если это не ошибка входа)
        signal?.throwIfAborted();
        if (e instanceof BmsError) throw e;
        lastErr = e;
        await sleep(400 * attempt);
        continue;
      }

      if (resp.status === 401 && !force) { force = true; attempt--; continue; }
      const text = await resp.text();
      if (resp.ok) return text ? JSON.parse(text) : null;

      // 5xx — транзиентные, повторяем только безопасные GET
      if (resp.status >= 500 && method === 'GET' && attempt < 3) {
        lastErr = new BmsError(`BMS ${method} ${path} -> ${resp.status}`, resp.status, text);
        await sleep(400 * attempt);
        continue;
      }
      if (resp.status === 400 && /already exists/i.test(text)) {
        throw new AlreadyExistsError('Такое назначение уже есть в BMS', 400, text);
      }
      throw new BmsError(`BMS ${method} ${path} -> ${resp.status}: ${text.slice(0, 300)}`, resp.status, text);
    }
    throw lastErr || new BmsError(`BMS ${method} ${path}: нет ответа`, 0, '');
  }

  get(path, params, signal) { return this.#request('GET', path, { params, signal }); }
  post(path, body) { return this.#request('POST', path, { body }); }
  put(path, body) { return this.#request('PUT', path, { body }); }
  /** Как делает сам BMS при «Отправить назначение»: тело — id назначения простым текстом. */
  postRaw(path, raw) { return this.#request('POST', path, { raw }); }
  delete(path) { return this.#request('DELETE', path); }
}

const DAY_MS = 86_400_000;
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

/** Период → отрезки по 7 дней. Невалидные даты отдаём одним отрезком как есть. */
export function weekChunks(dateFrom, dateTo) {
  const start = Date.parse(`${dateFrom}T00:00:00Z`), end = Date.parse(`${dateTo}T00:00:00Z`);
  if (!(start <= end)) return [[dateFrom, dateTo]];
  const chunks = [];
  for (let from = start; from <= end; from += 7 * DAY_MS) chunks.push([isoDay(from), isoDay(Math.min(from + 6 * DAY_MS, end))]);
  return chunks;
}

/** Одна неделя: первая страница, остальные — параллельно. Без order_by: BMS-интерфейс тоже его не шлёт. */
async function fetchAssignmentChunk(client, dateFrom, dateTo, signal, stats, kind = "technical") {
  const q = page => ({ page, size: 100, date__gte: dateFrom, date__lte: dateTo });
  const first = await client.get('projects/assignment_table/' + kind, q(1), signal);
  let items = first.items || [];
  const pages = first.pages || 1;
  if (pages > 1) {
    const rest = await Promise.all(
      Array.from({ length: pages - 1 }, (_, i) => client.get('projects/assignment_table/' + kind, q(i + 2), signal))
    );
    for (const p of rest) items = items.concat(p.items || []);
  }
  if (stats) stats.bmsTotal = (stats.bmsTotal || 0) + (typeof first.total === 'number' ? first.total : items.length);
  return items;
}

/**
 * Все назначения за период. Месяц одним запросом на 8+ страниц терял хвост (после 27.12 было пусто),
 * поэтому грузим по неделям (по 3 недели параллельно) и убираем дубли по id.
 * stats (необязательно) получает bmsTotal — сумму total, которую отдал BMS.
 */
export async function fetchAssignments(client, dateFrom, dateTo, signal, stats, kind = "technical") {
  const chunks = weekChunks(dateFrom, dateTo);
  const byId = new Map();
  for (let i = 0; i < chunks.length; i += 3) {
    const part = await Promise.all(chunks.slice(i, i + 3).map(([f, t]) => fetchAssignmentChunk(client, f, t, signal, stats, kind)));
    for (const items of part) for (const item of items) if (item) byId.set(item.id ?? `n${byId.size}`, item);
  }
  return [...byId.values()];
}

export async function fetchEvents(client, from, to, signal) {
  const loadPage = page => client.get('projects/event/list', {
    page, size: 100, date__gte: from, date__lte: to, order_by: 'date,start_time,-id',
  }, signal);
  const first = await loadPage(1);
  const items = [...first.items];
  for (let page = 2; page <= first.pages; page += 5) {
    const count = Math.min(5, first.pages - page + 1);
    const batch = await Promise.all(Array.from({ length: count }, (_, i) => loadPage(page + i)));
    for (const result of batch) items.push(...result.items);
  }
  return items;
}

/** Link-записи доп.услуг: именно их id ждёт назначение, а не id из справочника. */
export async function additionalLinkIds(client, eventServiceId, catalogIds) {
  if (!catalogIds.length) return [];
  const records = await client.get(`projects/event_service_additional_service/${eventServiceId}`);
  if (!Array.isArray(records)) return [];
  return records.filter(r => r && catalogIds.includes(r.additional_service_id)).map(r => r.id);
}
export const vrAdditionalServiceLinkIds = (client, eventServiceId) =>
  additionalLinkIds(client, eventServiceId, VR_ADDITIONAL_CATALOG_IDS);

/** Запись расхода (ставки): без неё назначение остаётся «без денег». line_manual_rate:null — автоматический расчёт. */
export async function postExpense(client, { eventServiceId, lineId, assignmentId, employeeId, logistics, additionalServiceIds = [], expenseId = null, finance = {}, rateSnapshot }) {
  const base = {
    event_service_id: eventServiceId,
    event_service_line_id: lineId,
    assignment_technical_id: assignmentId,
    assignment_creative_id: null,
    assignment_video_id: null,
    assignment_data_sport_id: null,
    employee_id: employeeId,
    line_manual_rate: null,
    logistics: logistics || null,
    bonus: null,
    bonus_comment: null,
    penalty: null,
    penalty_comment: null,
    comment: '',
    ...finance,
  };
  if (!expenseId) {
    // новая ставка: BMS сам считает тариф по id допуслуг справочника
    return client.post('accounting/expense/assignment/technical', { ...base, additional_service_ids: additionalServiceIds, event_service_video_task_list: [] });
  }
  // При изменении допуслуг БМС пересчитывает тарифы. При исправлении премии используем сохранённые тарифы.
  const rates = rateSnapshot || await client.post('accounting/expense/assignment/technical/pre_calculate_rate', {
    additional_service_ids: additionalServiceIds, employee_id: employeeId,
    event_service_id: eventServiceId, event_service_line_id: lineId, logistics: logistics || null,
  });
  return client.put(`accounting/expense/assignment/technical/${expenseId}`, {
    ...base,
    line_rate_id: base.line_manual_rate ? null : rates?.line_rate_id ?? rates?.line_rate?.id ?? null,
    logistics_rate_id: rates?.logistics_rate_id ?? rates?.logistics_rate?.id ?? null,
    additional_service_rate_list: (rates?.additional_service_rate_list || []).map(rate => rate?.id ?? rate),
  });
}

/**
 * Двухшаговое назначение: (1) создаём назначение, (2) создаём запись ставки.
 * Если шаг 2 не удался — НЕ глотаем молча: возвращаем rate:'failed', чтобы
 * интерфейс показал предупреждение, а ставку можно было доначислить кнопкой «Ставки».
 */
export async function assignEmployee(client, { eventServiceId, lineId, employeeId, isVr, additionalIds = [], finance, beforeExpense, mountingLinkId }) {
  let logistics = null;
  const wanted = new Set(additionalIds.map(Number).filter(Number.isInteger));
  if (isVr) {                       // ВР всегда: удалённая логистика + БК и рек
    logistics = VR_LOGISTICS;
    VR_ADDITIONAL_CATALOG_IDS.forEach(i => wanted.add(i));
  }
  const additional = await additionalLinkIds(client, eventServiceId, [...wanted]);
  if (mountingLinkId && !additional.includes(mountingLinkId)) throw new Error('В услуге БМС больше нет «Монтаж/Демонтаж».');

  const assignment = await client.post('projects/assignment/technical', {
    comment: '',
    dismantling: false,
    employee_id: employeeId,
    event_service_additional_service_list: additional,
    event_service_id: eventServiceId,
    event_service_line_id: lineId,
    installation: false,
    logistics,
    event_service_video_task_list: [],
  });

  try {
    if (beforeExpense) await beforeExpense();
    await postExpense(client, { eventServiceId, lineId, assignmentId: assignment.id, employeeId, logistics, additionalServiceIds: [...wanted], finance });
    return { assignmentId: assignment.id, rate: 'ok', additionalServiceIds: additional, additionalRequested: wanted.size, additionalApplied: additional.length };
  } catch (e) {
    return { assignmentId: assignment.id, rate: 'failed', rateError: String(e.message || e), additionalServiceIds: additional, additionalRequested: wanted.size, additionalApplied: additional.length };
  }
}

/**
 * Изменить допуслуги у уже существующего назначения (тот же человек): PUT назначения
 * с новым списком link-id, затем обновление ставки с учётом допуслуг. Так делает сам BMS.
 */
export async function updateAssignment(client, { assignmentId, eventServiceId, lineId, employeeId, additionalIds = [], logistics = null, expenseId = null, finance, current = {}, beforeExpense, mountingLinkId }) {
  const wanted = new Set(additionalIds.map(Number).filter(Number.isInteger));
  const additional = await additionalLinkIds(client, eventServiceId, [...wanted]);
  if (mountingLinkId && !additional.includes(mountingLinkId)) throw new Error('В услуге БМС больше нет «Монтаж/Демонтаж».');
  await client.put(`projects/assignment/technical/${assignmentId}`, {
    comment: current.comment || '',
    dismantling: current.dismantling ?? false,
    employee_id: employeeId,
    event_service_additional_service_list: additional,
    event_service_id: eventServiceId,
    event_service_line_id: lineId,
    installation: current.installation ?? false,
    logistics: logistics || null,
    is_traveling: current.is_traveling ?? false,
    travel_route: current.travel_route ?? null,
    event_service_video_task_list: (current.event_service_video_task_list || []).map(task => task?.id ?? task),
  });
  try {
    if (beforeExpense) await beforeExpense();
    await postExpense(client, { eventServiceId, lineId, assignmentId, employeeId, logistics, additionalServiceIds: [...wanted], expenseId, finance });
    return { assignmentId, rate: 'ok', additionalApplied: additional.length, additionalRequested: wanted.size, updated: true };
  } catch (e) {
    return { assignmentId, rate: 'failed', rateError: String(e.message || e), additionalApplied: additional.length, additionalRequested: wanted.size, updated: true };
  }
}
