import { assignEmployee, postExpense, updateAssignment } from './bms.js';
import { roleGroupKey } from './board.js';

const LABEL = 'Монтаж/Демонтаж';
const MOUNTING_NAME = /^монтаж\s*(?:[/\\–—-]|и)\s*демонтаж$/iu;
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
  const applied = MOUNTING_NAME.test(comment) || suffix;
  if (!amount && !applied) return finance;
  const total = Number(expense?.bonus) || 0;
  const manual = applied ? total - (suffix ? Number(suffix[1]) : total) : total;
  const manualComment = suffix ? comment.slice(0, suffix.index) : applied ? '' : comment;
  const component = manual || manualComment ? `${LABEL} — ${amount} ₽` : LABEL;
  return { ...finance, bonus: manual + amount || null,
    bonus_comment: [manualComment, amount ? component : ''].filter(Boolean).join('\n') || null };
}

function assignmentOf(line, links) {
  const assignment = line.assignment_technical || line.assignment;
  const employeeId = assignment?.employee_id || assignment?.employee?.id;
  const additionalIds = (assignment?.event_service_additional_service_list || []).map(extra =>
    extra?.additional_service_id ?? extra?.additional_service?.id ?? links.get(extra?.id ?? extra)).filter(Number.isInteger);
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

export async function saveBoardAssignment(client, input) {
  const { eventServiceId, lineId, employeeId, additionalIds = [], updateId, replaceId } = input;
  if (!updateId && !replaceId && !additionalIds.length) return assignEmployee(client, input);

  const service = await client.get(`projects/event_service/${eventServiceId}`);
  const extras = service?.additional_services || [];
  const catalogId = extra => Number(extra.additional_service_id ?? extra.additional_service?.id);
  const links = new Map(extras.map(extra => [extra.id, catalogId(extra)]));
  const mountingExtras = extras.filter(extra => [extra.additional_service?.name, extra.additional_service?.short_name]
    .some(name => MOUNTING_NAME.test(String(name || '').trim())));
  const mounting = new Set(mountingExtras.map(catalogId));
  const includesMounting = ids => ids.some(id => mounting.has(Number(id)));
  const selected = includesMounting(additionalIds);
  if (!updateId && !replaceId && !selected) return assignEmployee(client, input);

  const rawLines = await client.get(`projects/event_service_line/technical/${eventServiceId}`);
  if (!Array.isArray(rawLines)) throw new AssignmentSaveError(502, 'БМС не вернула список назначений услуги.');
  const lines = rawLines.map(line => assignmentOf(line, links));
  const target = lines.find(line => line.lineId === lineId);
  if (!target || (updateId && (target.assignment?.id !== updateId || target.employeeId !== employeeId)) ||
      (replaceId && target.assignment?.id !== replaceId)) {
    throw new AssignmentSaveError(409, 'Состав в БМС изменился. Обновите доску и проверьте назначение.');
  }
  const rates = RATES[categoryOf(service)];
  const rebalance = rates && (selected || includesMounting(target.additionalIds) || input.mountingRetry);
  const peers = rebalance ? lines.filter(line => line.lineId !== lineId && line.employeeId &&
    line.assignment.status !== 'declined' && includesMounting(line.additionalIds)) : [];
  const participants = selected && (!updateId || target.assignment.status !== 'declined') ? [...peers, { ...target, employeeId }] : peers;
  const bonuses = rebalance ? splitBonus(rates, participants) : new Map();
  const amount = rebalance ? bonuses.get(lineId) || 0 : undefined;
  const finance = financeFor(updateId ? target.expense : null, amount);
  const changes = peers.map(peer => ({ peer, finance: financeFor(peer.expense, bonuses.get(peer.lineId)) }))
    .filter(({ peer, finance }) => !peer.expense || Number(peer.expense.bonus || 0) !== Number(finance.bonus || 0) ||
      (peer.expense.bonus_comment || '') !== (finance.bonus_comment || ''));
  const decreases = ({ peer, finance }) => Number(finance.bonus || 0) < Number(peer.expense?.bonus || 0);
  const writePeer = ({ peer, finance }) => postExpense(client, { eventServiceId, lineId: peer.lineId, assignmentId: peer.assignment.id,
    employeeId: peer.employeeId, logistics: peer.assignment.logistics, additionalServiceIds: peer.additionalIds,
    expenseId: peer.expense?.id, finance });
  const beforeExpense = async () => {
    for (const change of changes.filter(decreases)) await writePeer(change);
  };
  const mountingLinkId = mountingExtras.find(extra => additionalIds.some(id => Number(id) === catalogId(extra)))?.id;
  const options = { ...input, finance, beforeExpense, mountingLinkId };

  if (replaceId) {
    try { await client.delete(`projects/assignment/technical/${replaceId}`); }
    catch (error) { throw new AssignmentSaveError(409, 'Не удалось снять прежнего исполнителя в БМС: ' + String(error.message).slice(0, 200)); }
  }
  let result;
  try {
    result = updateId ? await updateAssignment(client, { ...options, assignmentId: updateId,
      logistics: target.assignment.logistics, current: target.assignment, expenseId: target.expense?.id }) :
      await assignEmployee(client, options);
  } catch (error) {
    if (replaceId && error.name !== 'AlreadyExistsError') {
      throw new AssignmentSaveError(502, 'Прежний исполнитель снят, но нового назначить не удалось: ' + String(error.message).slice(0, 200));
    }
    throw error;
  }
  if (!rebalance) return result;
  const failures = [];
  if (result.rate === 'ok') for (const change of changes.filter(change => !decreases(change))) {
    try { await writePeer(change); }
    catch (error) { failures.push(String(error.message || error)); }
  }
  return { ...result, mountingBonus: amount, mountingPending: result.rate === 'failed' || failures.length > 0,
    ...(failures.length ? { mountingError: failures[0] } : {}) };
}
