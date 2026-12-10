import { assignEmployee, fetchAssignments, postExpense, updateAssignment } from './bms.js';
import { isMountingName, roleGroupKey } from './board.js';

const LABEL = 'Монтаж/Демонтаж';
// В каждой паре первая сумма относится к продюсеру или режиссёру, вторая к оператору.
const RATES = { B: [2000, 4000], C: [2000, 2000], D: [1000, 1000] };
const DIRECTING = new Set(['prod', 'dir', 'replay', 'gfx']);
const FINANCE_FIELDS = ['line_manual_rate', 'bonus', 'bonus_comment', 'penalty', 'penalty_comment', 'comment'];

export class AssignmentSaveError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function categoryOf(service) {
  const category = String(service?.service_category || '').trim().toUpperCase();
  return ({ В: 'B', С: 'C', Д: 'D' })[category] || category;
}

function financeFor(expense, amount) {
  const finance = Object.fromEntries(FINANCE_FIELDS.filter(key => expense?.[key] != null).map(key => [key, expense[key]]));
  if (amount === undefined) return finance;
  const comment = String(expense?.bonus_comment || '').trim();
  const suffix = /(?:^|\n)Монтаж\/Демонтаж — (\d+) ₽$/u.exec(comment);
  const applied = isMountingName(comment) || suffix;
  if (!amount && !applied) return finance;
  const total = Number(expense?.bonus) || 0;
  const manual = applied ? total - (suffix ? Number(suffix[1]) : total) : total;
  const manualComment = suffix ? comment.slice(0, suffix.index) : applied ? '' : comment;
  const component = manual || manualComment ? `${LABEL} — ${amount} ₽` : LABEL;
  return { ...finance, bonus: manual + amount || null,
    bonus_comment: [manualComment, amount ? component : ''].filter(Boolean).join('\n') || null };
}

const bonusChanged = (expense, finance) => !expense || Number(expense.bonus || 0) !== Number(finance.bonus || 0) ||
  (expense.bonus_comment || '') !== (finance.bonus_comment || '');

function assignmentOf(line, links) {
  const assignment = line.assignment_technical || line.assignment;
  const employeeId = assignment?.employee_id || assignment?.employee?.id;
  const additionalIds = (assignment?.event_service_additional_service_list || []).map(extra =>
    Number(extra?.additional_service_id ?? extra?.additional_service?.id ?? links.get(Number(extra?.id ?? extra))))
    .filter(id => Number.isSafeInteger(id) && id > 0);
  const role = String(line.line?.name || '').replace(/ё/gi, 'е');
  return { lineId: line.id, employeeId, assignment, additionalIds,
    group: /^Оператор(?:\s|$)/i.test(role) ? 'cam' : roleGroupKey(role), expense: assignment?.expense_assignment_technical };
}

function splitBonus(rates, participants) {
  if (!participants.length) return new Map();
  if (participants.length === 1) return new Map([[participants[0].lineId, rates[0] + rates[1]]]);
  const operator = participants.find(person => person.group === 'cam');
  const director = participants.find(person => DIRECTING.has(person.group));
  if (participants.length !== 2 || !operator || !director || operator.employeeId === director.employeeId) {
    throw new AssignmentSaveError(400, 'Для деления премии за монтаж выберите одного оператора и одного продюсера или режиссёра.');
  }
  return new Map([[director.lineId, rates[0]], [operator.lineId, rates[1]]]);
}

async function serviceForDay(client, date, eventServiceId) {
  const rows = await fetchAssignments(client, date, date, AbortSignal.timeout(12_000));
  const service = rows.find(row => row?.id === eventServiceId);
  if (!service) throw new AssignmentSaveError(409, 'Услуга не найдена в таблице назначений БМС на выбранную дату.');
  return service;
}

const writeMountingExpense = (client, eventServiceId, person, finance) => postExpense(client, {
  eventServiceId, lineId: person.lineId, assignmentId: person.assignment.id, employeeId: person.employeeId,
  logistics: person.assignment.logistics, additionalServiceIds: person.additionalIds,
  expenseId: person.expense?.id, rateSnapshot: person.expense, finance,
});

async function confirmMountingExpense(client, { date, eventServiceId }, links, lineId, assignmentId, finance) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const service = await serviceForDay(client, date, eventServiceId);
    const line = service.event_service_lines?.find(row => row.id === lineId);
    const actual = line && assignmentOf(line, links);
    if (actual?.assignment?.id !== assignmentId) throw new Error('Назначение изменилось при проверке премии в БМС.');
    if (!bonusChanged(actual.expense, finance)) return;
    if (attempt || !actual.expense?.id) break;
    // При создании ставки используем её сохранённый ID для повторной записи премии.
    await writeMountingExpense(client, eventServiceId, actual, finance);
  }
  throw new Error('БМС не подтвердила сумму премии после сохранения.');
}

export async function saveBoardAssignment(client, input) {
  const { eventServiceId, lineId, employeeId, updateId, replaceId, mountingRecalculate, date } = input;
  let additionalIds = input.additionalIds || [];
  if (mountingRecalculate && !updateId) throw new AssignmentSaveError(400, 'Для пересчёта нужно сохранённое назначение.');
  if (!updateId && !replaceId && !additionalIds.length) return assignEmployee(client, input);

  const service = date ? await serviceForDay(client, date, eventServiceId) : await client.get(`projects/event_service/${eventServiceId}`);
  const extras = service?.additional_services || [];
  const catalogId = extra => Number(extra.additional_service_id ?? extra.additional_service?.id);
  const links = new Map(extras.map(extra => [Number(extra.id), catalogId(extra)]));
  const mountingExtras = extras.filter(extra => [extra.additional_service?.name, extra.additional_service?.short_name]
    .some(isMountingName));
  const mounting = new Set(mountingExtras.map(catalogId));
  const includesMounting = ids => ids.some(id => mounting.has(Number(id)));
  if (!updateId && !replaceId && !includesMounting(additionalIds)) return assignEmployee(client, input);

  const rawLines = date ? service.event_service_lines : await client.get(`projects/event_service_line/technical/${eventServiceId}`);
  if (!Array.isArray(rawLines)) throw new AssignmentSaveError(502, 'БМС не вернула список назначений услуги.');
  const lines = rawLines.map(line => assignmentOf(line, links));
  const target = lines.find(line => line.lineId === lineId);
  if (!target || (updateId && (target.assignment?.id !== updateId || target.employeeId !== employeeId)) ||
      (replaceId && target.assignment?.id !== replaceId)) {
    throw new AssignmentSaveError(409, 'Состав в БМС изменился. Обновите доску и проверьте назначение.');
  }
  const rates = RATES[categoryOf(service)];
  if (mountingRecalculate) {
    additionalIds = target.additionalIds;
    if (!rates || !includesMounting(additionalIds) || target.assignment.status === 'declined') {
      throw new AssignmentSaveError(409, 'Для пересчёта нужно действующее назначение с «Монтаж/Демонтаж» в категории B, C или D.');
    }
  }
  const selected = includesMounting(additionalIds);
  const rebalance = rates && (selected || includesMounting(target.additionalIds) || input.mountingRetry);
  const peers = rebalance ? lines.filter(line => line.lineId !== lineId && line.employeeId &&
    line.assignment.status !== 'declined' && includesMounting(line.additionalIds)) : [];
  const participants = selected && (!updateId || target.assignment.status !== 'declined') ? [...peers, { ...target, employeeId }] : peers;
  const bonuses = rebalance ? splitBonus(rates, participants) : new Map();
  const amount = rebalance ? bonuses.get(lineId) || 0 : undefined;
  const finance = financeFor(updateId ? target.expense : null, amount);
  const changes = peers.map(peer => ({ peer, finance: financeFor(peer.expense, bonuses.get(peer.lineId)) }))
    .filter(({ peer, finance }) => bonusChanged(peer.expense, finance));
  const decreases = ({ peer, finance }) => Number(finance.bonus || 0) < Number(peer.expense?.bonus || 0);
  const writeExpense = async ({ peer, finance }) => {
    await writeMountingExpense(client, eventServiceId, peer, finance);
    if (date) await confirmMountingExpense(client, input, links, peer.lineId, peer.assignment.id, finance);
  };
  const beforeExpense = async () => {
    for (const change of changes.filter(decreases)) await writeExpense(change);
  };
  const mountingLinkId = mountingExtras.find(extra => additionalIds.some(id => Number(id) === catalogId(extra)))?.id;
  const options = { ...input, additionalIds, finance, beforeExpense, mountingLinkId };

  if (replaceId) {
    try { await client.delete(`projects/assignment/technical/${replaceId}`); }
    catch (error) { throw new AssignmentSaveError(409, 'Не удалось снять прежнего исполнителя в БМС: ' + String(error.message).slice(0, 200)); }
  }
  let result;
  try {
    if (mountingRecalculate) {
      try {
        await beforeExpense();
        if (bonusChanged(target.expense, finance)) await writeExpense({ peer: target, finance });
        result = { assignmentId: updateId, rate: 'ok' };
      } catch (error) { result = { assignmentId: updateId, rate: 'failed', rateError: String(error.message || error) }; }
    } else {
      result = updateId ? await updateAssignment(client, { ...options, assignmentId: updateId,
        logistics: target.assignment.logistics, current: target.assignment, expenseId: target.expense?.id }) :
        await assignEmployee(client, options);
    }
  } catch (error) {
    if (replaceId && error.name !== 'AlreadyExistsError') {
      throw new AssignmentSaveError(502, 'Прежний исполнитель снят, но нового назначить не удалось: ' + String(error.message).slice(0, 200));
    }
    throw error;
  }
  if (!rebalance) return result;
  const failures = [];
  if (result.rate === 'ok') {
    try {
      if (date && !mountingRecalculate) await confirmMountingExpense(client, input, links, lineId, result.assignmentId, finance);
      for (const change of changes.filter(change => !decreases(change))) await writeExpense(change);
    }
    catch (error) { failures.push(String(error.message || error)); }
  }
  return { ...result, mountingBonus: amount, mountingPending: result.rate === 'failed' || failures.length > 0,
    ...(failures.length ? { mountingError: failures[0] } : {}) };
}
