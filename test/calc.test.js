import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRow, buildRows, clock, filterRows, parsePrices, sortRows, splitMoney, splitPinned, withPrices } from '../calc.js';

const data = {
  items: { 1: [500, 1], 2: [0, 0], 3: [null, 77] },
  vendor: { 90: 100 },
  cooldownHours: { 7: 48 },
  skill: { 5: 280 },
  seconds: { 5: 12 },
};
const entry = (over = {}) => ({
  recipe: { spellId: 5, name: 'Thing', profession: 'Alchemy' },
  result: { id: 1, name: 'Thing', quality: 'COMMON', qtyMin: 1, qtyMax: 1, url: '#' },
  resultPrice: 1000, resultSalesPerDay: 12.5, resultListed: 40,
  reagents: [{ id: 50, name: 'Herb', qty: 2, price: 200 }],
  ...over,
});

test('auction profit takes the cut, margin is profit over cost', () => {
  const r = buildRow(entry(), data, 0.05);
  assert.equal(r.cost, 400);
  assert.equal(r.profit, 550);
  assert.equal(r.margin, 137.5);
  assert.equal(r.sellTo, 'ah');
  assert.equal(r.market, 12500);
});

test('skill and units listed carry over, and stay unknown when missing', () => {
  const r = buildRow(entry(), data, 0.05);
  assert.deepEqual([r.skill, r.listed], [280, 40]);
  const none = buildRow(entry({ recipe: { spellId: 6, name: 'Thing', profession: 'Alchemy', skillRequired: 9 }, resultListed: undefined }), data, 0.05);
  assert.deepEqual([none.skill, none.listed], [null, null]);
});

test('craft time reads as minutes and seconds', () => {
  assert.equal(buildRow(entry(), data, 0.05).seconds, 12);
  assert.deepEqual([2, 5.125, 12, 12.5, 45, 60, 90].map(clock), ['0:02', '0:05', '0:12', '0:12.5', '0:45', '1:00', '1:30']);
});

test('the vendor wins when it pays more than the auction house', () => {
  const r = buildRow(entry({ resultPrice: 510 }), data, 0.05); // 484.5 after the cut < 500
  assert.equal(r.sellTo, 'vendor');
  assert.equal(r.profit, 100);
});

test('an item with no auction price still gets a vendor profit', () => {
  const r = buildRow(entry({ resultPrice: null, resultSalesPerDay: 0 }), data, 0.05);
  assert.equal(r.profit, 100);
  assert.equal(r.sold, null);
  assert.equal(r.market, null);
});

test('vendor reagents are bought at the cheaper source', () => {
  const at = (price) => buildRow(entry({ reagents: [{ id: 90, name: 'Vial', qty: 3, price }] }), data, 0).cost;
  assert.equal(at(445), 300);
  assert.equal(at(null), 300);
  assert.equal(at(40), 120);
});

test('an unpriced reagent leaves cost and profit unknown', () => {
  const r = buildRow(entry({ reagents: [{ id: 50, qty: 1, price: null }] }), data, 0.05);
  assert.deepEqual([r.cost, r.profit, r.margin, r.sellTo], [null, null, null, null]);
});

test('multi-item crafts use the average yield', () => {
  const r = buildRow(entry({ result: { ...entry().result, qtyMin: 2, qtyMax: 4 } }), data, 0);
  assert.equal(r.profit, 2600);
});

test('other professions and valueless items are dropped', () => {
  const mining = entry({ recipe: { spellId: 1, name: 'x', profession: 'Mining' } });
  const nothing = entry({ resultPrice: null, result: { ...entry().result, id: 2 } });
  assert.equal(buildRows([mining, nothing, entry()], data, 0.05).length, 1);
});

test('hotfixed items: unknown vendor price, name from the recipe', () => {
  const r = buildRow(entry({ result: { ...entry().result, id: 3, name: 'Item 3' } }), data, 0.05);
  assert.equal(r.name, 'Thing');
  assert.equal(r.vendorUnknown, true);
  assert.equal(r.profit, 550);
  assert.equal(buildRow(entry({ result: { ...entry().result, id: 2 } }), data, 0).vendorUnknown, false);
});

const none = { profession: '', search: '', minProfit: null, maxCost: null, minMargin: null, maxMargin: null, minSold: null, minListed: null, maxSkill: null, hideCooldowns: false, showUnpriced: false };
test('filters: minimums are inclusive, unknowns hide', () => {
  const r = buildRow(entry(), data, 0.05);
  const n = (f) => filterRows([r], { ...none, ...f }).length;
  assert.equal(n({ minProfit: 550 }), 1);
  assert.equal(n({ minProfit: 551 }), 0);
  assert.equal(n({ maxCost: 400 }), 1);
  assert.equal(n({ maxCost: 399 }), 0);
  assert.equal(filterRows([{ ...r, cost: null }], { ...none, maxCost: 400 }).length, 0);
  assert.equal(n({ minMargin: 137.5 }), 1);
  assert.equal(n({ minMargin: 138 }), 0);
  assert.equal(n({ maxMargin: 137.5 }), 1);
  assert.equal(n({ maxMargin: 137 }), 0);
  assert.equal(filterRows([{ ...r, margin: null }], { ...none, maxMargin: 500 }).length, 0);
  assert.equal(n({ minSold: 13 }), 0);
  assert.equal(n({ minListed: 40 }), 1);
  assert.equal(n({ minListed: 41 }), 0);
  assert.equal(n({ maxSkill: 280 }), 1);
  assert.equal(n({ maxSkill: 279 }), 0);
  assert.equal(filterRows([{ ...r, skill: null }], { ...none, maxSkill: 300 }).length, 0);
  assert.equal(filterRows([{ ...r, listed: null }], { ...none, minListed: 0 }).length, 0);
  assert.equal(n({ profession: 'Tailoring' }), 0);
  assert.equal(n({ search: ' thi' }), 1);
  assert.equal(filterRows([{ ...r, profit: null }], none).length, 0);
  assert.equal(filterRows([{ ...r, profit: null }], { ...none, showUnpriced: true }).length, 1);
});

test('sorting keeps unknowns last in both directions', () => {
  const rows = [{ name: 'a', v: null }, { name: 'b', v: 1 }, { name: 'c', v: 3 }];
  assert.deepEqual(sortRows(rows, 'v', 'asc').map((r) => r.name), ['b', 'c', 'a']);
  assert.deepEqual(sortRows(rows, 'v', 'desc').map((r) => r.name), ['c', 'b', 'a']);
});

test('money splits into gold, silver and copper', () => {
  assert.deepEqual(splitMoney(-123456), { neg: true, g: 12, s: 34, c: 56 });
  assert.deepEqual(splitMoney(99.6), { neg: false, g: 0, s: 1, c: 0 });
});

test('pinned rows ignore every filter except the profession, and are not listed twice', () => {
  const row = (key, profession, profit) => ({ key, name: key, recipeName: key, profession, profit, cost: 1, margin: 1, sold: 1, listed: 1, skill: 1, cooldownHours: 24 });
  const rows = [row('a', 'Alchemy', null), row('b', 'Cooking', 5), row('c', 'Alchemy', 900)];
  const f = { profession: '', search: 'c', minProfit: 100, maxCost: null, minMargin: null, maxMargin: null, minSold: null, minListed: null, maxSkill: null, hideCooldowns: false, showUnpriced: false };
  const keys = (over, pins) => { const s = splitPinned(rows, { ...f, ...over }, new Set(pins)); return [s.pinned, s.rest].map((x) => x.map((r) => r.key).join('')); };
  assert.deepEqual(keys({}, []), ['', 'c']);
  assert.deepEqual(keys({}, ['a', 'b']), ['ab', 'c']);
  assert.deepEqual(keys({ hideCooldowns: true }, ['a', 'c']), ['ac', '']);
  assert.deepEqual(keys({ profession: 'Alchemy' }, ['a', 'b']), ['a', 'c']);
  assert.deepEqual(keys({ profession: 'Tailoring' }, ['a', 'b']), ['', '']);
});

const LIST = 'AHL1|forever/pvp/alliance/us|1798455455|3\n1:1200:900:7:300:350:10:400:25:1000:1100\n50:799:574:7619:849:1482:100:2598:113550::574\n51:10:8:330:12:12:1:44:2915::\n';

test('the price list fills in the prices it leaves empty', () => {
  const { asOf, items } = parsePrices(LIST);
  assert.equal(asOf, 1798455455000);
  assert.deepEqual(items.get(1), { price: 1100, buy: 1000, listed: 7, sold: 2.5, usual: 300 });
  assert.deepEqual([items.get(50).price, items.get(50).buy], [574, 574]);
  assert.deepEqual([items.get(51).price, items.get(51).buy], [10, 10]);
  assert.equal(parsePrices('AHL2|x|1798455455|1\n1:1:1:1:1:1:1:1:1:1:1'), null);
  assert.equal(parsePrices('<html>'), null);
});

test('list prices replace the feed prices, unless the list is missing', () => {
  const feed = { pricesAsOf: '2026-12-28T10:22:58.000Z', recipes: [entry({ reagents: [{ id: 50, name: 'Herb', qty: 2, price: 11505 }, { id: 99, name: 'Rare', qty: 1, price: 5 }] })] };
  const now = withPrices(feed, parsePrices(LIST));
  const r = buildRow(now.recipes[0], data, 0.05);
  assert.deepEqual([r.cost, r.ah, r.listed, r.sold], [574 * 2 + 5, 1100, 7, 2.5]);
  assert.equal(Date.parse(now.pricesAsOf), 1798455455000);
  assert.equal(withPrices(feed, null), feed);
});

test('a newer crafting feed keeps its own prices, and unusual ones are still marked', () => {
  const pricesAsOf = '2026-12-29T00:00:00.000Z';
  const feed = { pricesAsOf, recipes: [entry({ reagents: [{ id: 50, name: 'Herb', qty: 1, price: 11505 }] })] };
  const now = withPrices(feed, parsePrices(LIST));
  const r = buildRow(now.recipes[0], data, 0.05);
  assert.equal(now.pricesAsOf, pricesAsOf);
  assert.deepEqual([r.cost, r.ah, r.listed, r.sold], [11505, 1000, 40, 12.5]);
  assert.deepEqual([r.costSuspect, r.ahSuspect, r.reagents[0].usual], [true, true, 849]);
});

test('prices over 3 times the usual are marked, but not when a vendor is cheaper', () => {
  const make = (price, usual, id = 50) => buildRow(entry({ resultPrice: price, resultUsual: usual, reagents: [{ id, name: 'Herb', qty: 1, price, usual }] }), data, 0.05);
  const marks = (r) => [r.ahSuspect, r.costSuspect];
  assert.deepEqual(marks(make(301, 100)), [true, true]);
  assert.deepEqual(marks(make(300, 100)), [false, false]);
  assert.deepEqual(marks(make(301, undefined)), [false, false]);
  assert.deepEqual(marks(make(301, 100, 90)), [true, false]);
});

test('manual prices replace the auction and vendor prices, and are never marked unusual', () => {
  const e = entry({ resultPrice: 1000, resultUsual: 100, reagents: [{ id: 50, name: 'Herb', qty: 2, price: 200, usual: 10 }, { id: 90, name: 'Vial', qty: 1 }, { id: 60, name: 'Rare', qty: 1, price: null }] });
  assert.equal(buildRow(e, data, 0).cost, null);
  const r = buildRow(e, data, 0, { 1: 5000, 50: 300, 60: 0, 90: 150 });
  assert.deepEqual([r.cost, r.ah, r.profit], [750, 5000, 4250]);
  assert.deepEqual(r.reagents.map((x) => x.from), ['manual', 'manual', 'manual']);
  assert.deepEqual([r.ahManual, r.costManual, r.ahSuspect, r.costSuspect], [true, true, false, false]);
  const other = buildRow(e, data, 0, { 777: 1 });
  assert.deepEqual([other.ah, other.ahManual, other.costManual, other.ahSuspect], [1000, false, false, true]);
});
