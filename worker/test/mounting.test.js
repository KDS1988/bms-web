import assert from 'node:assert/strict';
import test from 'node:test';
import { saveBoardAssignment } from '../src/mounting.js';

const SERVICE_ID = 578;
const ADDITIONAL_ID = 12;
const LINK_ID = 861;
const ASSIGNMENT = 'projects/assignment/technical';
const EXPENSE = 'accounting/expense/assignment/technical';

function fixture(category, extraName = 'Монтаж / Демонтаж') {
  const extra = { id: LINK_ID, additional_service_id: ADDITIONAL_ID, additional_service: { name: extraName } };
  const team = ['Режиссёр многокамерного эфира', 'Видеооператор', 'Видеооператор'].map((name, i) =>
    ({ id: i + 1, line: { name }, assignment: null }));
  const writes = [], assignmentWrites = [];
  const failExpense = new Set();
  const saveRate = data => {
    if (failExpense.has(data.event_service_line_id)) throw new Error('Временная ошибка БМС');
    const assignment = team[data.event_service_line_id - 1].assignment;
    assert.equal(data.assignment_technical_id, assignment.id);
    assignment.expense_assignment_technical = { ...data, id: assignment.id + 100 };
    writes.push([data.event_service_line_id, data.bonus]);
    return assignment.expense_assignment_technical;
  };
  const assign = (id, data) => {
    assignmentWrites.push(id);
    const line = team[data.event_service_line_id - 1];
    line.assignment = { ...line.assignment, ...data, id, status: 'not_appointed' };
    return line.assignment;
  };
  const client = {
    async get(path) {
      if (path === `projects/event_service/${SERVICE_ID}`) return { service_category: category, additional_services: [extra] };
      if (path === `projects/event_service_line/technical/${SERVICE_ID}`) return structuredClone(team);
      if (path === `projects/event_service_additional_service/${SERVICE_ID}`) return [extra];
      assert.fail('Unexpected GET ' + path);
    },
    async post(path, data) {
      if (path === ASSIGNMENT) return assign(10 + data.event_service_line_id, data);
      if (path === EXPENSE) return saveRate(data);
      if (path === `${EXPENSE}/pre_calculate_rate`) return { line_rate: { id: 21 }, additional_service_rate_list: [{ id: 42 }] };
      assert.fail('Unexpected POST ' + path);
    },
    async put(path, data) {
      if (path.startsWith(ASSIGNMENT + '/')) return assign(Number(path.split('/').at(-1)), data);
      if (path.startsWith(EXPENSE + '/')) return saveRate(data);
      assert.fail('Unexpected PUT ' + path);
    },
  };
  return { team, writes, assignmentWrites, failExpense,
    expense: lineId => team[lineId - 1].assignment.expense_assignment_technical,
    save: (lineId, options) => saveBoardAssignment(client, { eventServiceId: SERVICE_ID, lineId, employeeId: 40 + lineId,
      additionalIds: [ADDITIONAL_ID], ...options }) };
}

for (const [category, total, director, operator] of [['В', 6000, 2000, 4000], ['C', 4000, 2000, 2000], ['Д', 2000, 1000, 1000]]) {
  test(`категория ${category}: полная премия одному, пересчёт пары, снятие допуслуги`, async () => {
    const bms = fixture(category);
    const first = await bms.save(1);
    assert.equal(first.mountingBonus, total);
    assert.equal(bms.expense(1).bonus_comment, 'Монтаж/Демонтаж');
    assert.deepEqual(bms.team[0].assignment.event_service_additional_service_list, [LINK_ID]);
    await bms.save(2);
    assert.equal(bms.expense(1).bonus, director);
    assert.equal(bms.expense(2).bonus, operator);
    assert.deepEqual(bms.writes, [[1, total], [1, director], [2, operator]]);
    await bms.save(2, { updateId: 12, additionalIds: [] });
    assert.equal(bms.expense(1).bonus, total);
    assert.equal(bms.expense(2).bonus, null);
    assert.equal(bms.expense(2).bonus_comment, null);
  });
}

test('пересчёт сохраняет ручную премию, штраф и ручной тариф', async () => {
  const bms = fixture('B');
  await bms.save(1, { additionalIds: [] });
  Object.assign(bms.expense(1), { bonus: 700, bonus_comment: 'Смена', penalty: 100, penalty_comment: 'Опоздание', line_manual_rate: 4000 });
  await bms.save(1, { updateId: 11 });
  assert.equal(bms.expense(1).bonus, 6700);
  await bms.save(2);
  assert.equal(bms.expense(1).bonus, 2700);
  assert.equal(bms.expense(1).bonus_comment, 'Смена\nМонтаж/Демонтаж — 2000 ₽');
  assert.equal(bms.expense(1).penalty, 100);
  assert.equal(bms.expense(1).penalty_comment, 'Опоздание');
  assert.equal(bms.expense(1).line_manual_rate, 4000);
  await bms.save(1, { updateId: 11, additionalIds: [] });
  assert.equal(bms.expense(1).bonus, 700);
  assert.equal(bms.expense(1).bonus_comment, 'Смена');
  assert.equal(bms.expense(2).bonus, 6000);
});

test('ошибка уменьшения первой премии откладывает вторую до повтора', async () => {
  const bms = fixture('B');
  await bms.save(1);
  bms.failExpense.add(1);
  assert.equal((await bms.save(2)).mountingPending, true);
  assert.equal(bms.expense(1).bonus, 6000);
  assert.equal(bms.expense(2), undefined);
  bms.failExpense.clear();
  assert.equal((await bms.save(2, { updateId: 12, mountingRetry: true })).mountingPending, false);
  assert.deepEqual(bms.writes, [[1, 6000], [1, 2000], [2, 4000]]);
});

test('при отсутствии заданного деления ставка не меняется', async () => {
  const bms = fixture('D');
  await bms.save(2);
  await assert.rejects(bms.save(3), /одного оператора/);
  assert.equal(bms.team[2].assignment, null);
  assert.equal(bms.expense(2).bonus, 2000);
  const otherCategory = fixture('A');
  await otherCategory.save(1);
  assert.equal(otherCategory.expense(1).bonus, null);
});

test('Монтаж/Демонтаж (фикс.) даёт одному 4000 ₽ в категории C, в том числе в старом назначении', async () => {
  const bms = fixture('С', 'Монтаж/Демонтаж (фикс.)');
  assert.equal((await bms.save(1)).mountingBonus, 4000);
  assert.equal(bms.expense(1).bonus, 4000);
  const assignment = bms.team[0].assignment;
  assignment.status = 'appointed';
  assignment.event_service_additional_service_list = [{ id: String(LINK_ID) }];
  Object.assign(bms.expense(1), { bonus: null, bonus_comment: null, line_manual_rate: 7000 });

  const options = { updateId: 11, mountingRecalculate: true, additionalIds: [] };
  const result = await bms.save(1, options);
  assert.equal(result.mountingBonus, 4000);
  assert.equal(result.mountingPending, false);
  assert.equal(bms.expense(1).bonus, 4000);
  assert.equal(bms.expense(1).bonus_comment, 'Монтаж/Демонтаж');
  assert.equal(bms.expense(1).line_manual_rate, 7000);
  assert.equal(assignment.status, 'appointed');
  assert.deepEqual(bms.assignmentWrites, [11]);
  await bms.save(1, options);
  assert.deepEqual(bms.writes, [[1, 4000], [1, 4000]]);
});
