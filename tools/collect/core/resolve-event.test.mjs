import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildIndex } from './aliases.mjs';
import { buildVenueIndex } from './venues.mjs';
import { resolveEvent, canWrite } from './resolve-event.mjs';

const wrestlers = buildIndex([
  { slug: 'a-san', name: '甲野 一', aliases: [] },
  { slug: 'b-san', name: '乙野 二', aliases: ['Otsuno Ni'] },
]).index;
const venues = buildVenueIndex([{ slug: 'tokyo-hall', name: '東京ホール', aliases: [] }]);
const moves = new Map();

const raw = (over = {}) => ({
  eventId: 'ddt-20261208-0',
  promotionSlug: 'ddt',
  name: 'テスト大会',
  series: null,
  date: '2026-12-08',
  doorsOpen: null,
  bellTime: null,
  venueName: '東京ホール',
  attendance: null,
  confirmed: true,
  officialUrl: null,
  sources: [],
  matches: [],
  ...over,
});
const match = (order, ...sides) => ({
  order, matchType: null, titleName: null, timeLimitMinutes: null, result: null, notes: null,
  sides: sides.map((names) => ({ names, teamName: null })),
});
const run = (r) => resolveEvent(r, wrestlers, moves, venues, 'ddt', 'https://example.test/x');

test('未登録の選手がいる試合を落とさず、登録済みと掲載順のまま混ぜて置く', () => {
  const { event, unresolved } = run(raw({
    matches: [match(1, ['甲野 一', '謎の来日選手', '乙野 二'], ['別の未登録'])],
  }));
  assert.equal(event.matches.length, 1);
  assert.deepEqual(event.matches[0].sides[0].wrestlerIds, ['a-san', { name: '謎の来日選手' }, 'b-san']);
  assert.deepEqual(event.matches[0].sides[1].wrestlerIds, [{ name: '別の未登録' }]);
  assert.deepEqual(unresolved.map((u) => u.name), ['謎の来日選手', '別の未登録']);
});

test('登録済みの別表記は slug に解決する（名前にしない）', () => {
  const { event, unresolved } = run(raw({ matches: [match(1, ['Otsuno Ni'], ['甲野 一'])] }));
  assert.deepEqual(event.matches[0].sides.map((s) => s.wrestlerIds), [['b-san'], ['a-san']]);
  assert.equal(unresolved.length, 0);
});

test('名前の前後の空白は落とし、空の名前は置かない', () => {
  const { event } = run(raw({ matches: [match(1, ['  謎の選手 ', '   '], ['甲野 一'])] }));
  assert.deepEqual(event.matches[0].sides[0].wrestlerIds, [{ name: '謎の選手' }]);
});

test('名前が全部空の陣営がある試合は書かず、unresolved に上げる', () => {
  const { event, unresolved } = run(raw({ matches: [match(1, ['  '], ['甲野 一']), match(2, ['甲野 一'], ['乙野 二'])] }));
  assert.deepEqual(event.matches.map((m) => m.order), [2]);
  assert.equal(unresolved.length, 1);
});

test('未登録の会場は名前のまま置く（venueSlug は null）。会場は作らない', () => {
  const { event, unresolved } = run(raw({ venueName: '未登録アリーナ' }));
  assert.equal(event.venueSlug, null);
  assert.equal(event.venueName, '未登録アリーナ');
  assert.deepEqual(unresolved.map((u) => u.name), ['会場: 未登録アリーナ']);
});

test('他団体参戦の印は、ある興行にだけ externalEvent: true として置く', () => {
  assert.equal(run(raw({ externalEvent: true })).event.externalEvent, true);
  assert.equal('externalEvent' in run(raw()).event, false);
});

test('登録済みの会場は slug で、venueName のキーは付けない', () => {
  const { event } = run(raw());
  assert.equal(event.venueSlug, 'tokyo-hall');
  assert.equal('venueName' in event, false);
});

test('会場の名前すら取れない興行は venueSlug も venueName も無い（呼び出し側が書かない）', () => {
  const { event } = run(raw({ venueName: null }));
  assert.equal(event.venueSlug, null);
  assert.equal(event.venueName, undefined);
});

test('他団体参戦で会場が取れなければ、会場不明のまま書ける（unresolved にも出さない）', () => {
  const { event, unresolved } = run(raw({ venueName: null, externalEvent: true }));
  assert.equal(event.venueSlug, null);
  assert.equal('venueName' in event, false);
  assert.equal(event.externalEvent, true);
  assert.deepEqual(unresolved, []);
  assert.equal(canWrite(event), true);
});

test('canWrite: 通常の興行は会場の名前すら無ければ書かない。他団体参戦は書く', () => {
  assert.equal(canWrite({ venueSlug: null }), false);
  assert.equal(canWrite({ venueSlug: null, venueName: '未登録アリーナ' }), true);
  assert.equal(canWrite({ venueSlug: 'tokyo-hall' }), true);
  assert.equal(canWrite({ venueSlug: null, externalEvent: true }), true);
});

test('他団体参戦でも、会場の表記が取れたときは今までどおり名前で置く', () => {
  const { event, unresolved } = run(raw({ venueName: '未登録アリーナ', externalEvent: true }));
  assert.equal(event.venueName, '未登録アリーナ');
  assert.deepEqual(unresolved.map((u) => u.name), ['会場: 未登録アリーナ']);
});

test('未登録の名前が両陣営に表記ゆれで入っても重複として上げる', () => {
  const { duplicateNames } = run(raw({ matches: [match(1, ['謎 選手', '謎選手'], ['甲野 一'])] }));
  assert.equal(duplicateNames.length, 1);
});

// 先頭の陣営の人数だけで種類を決めると、1 対 3 のハンディキャップ戦が singles になり
// 検証（singles は 2 陣営 × 各 1 名）に落ちて興行ごと書けなくなる。
test('1 対 3 のハンディキャップ戦は singles にしない', () => {
  const { event } = run(raw({ matches: [match(1, ['甲野 一'], ['乙野 二', '丙', '丁'])] }));
  assert.equal(event.matches[0].matchType, 'multi-man');
});

test('1 対 1 は singles のまま', () => {
  const { event } = run(raw({ matches: [match(1, ['甲野 一'], ['乙野 二'])] }));
  assert.equal(event.matches[0].matchType, 'singles');
});
