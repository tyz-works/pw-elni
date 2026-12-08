import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { assignEventId, identityOf } from './event-seq.mjs';
import * as ajpw from '../adapters/ajpw.mjs';
import * as noah from '../adapters/noah.mjs';
import * as ddt from '../adapters/ddt.mjs';
import * as stardom from '../adapters/stardom.mjs';

// 実スナップショット（一括収集で「同日複数興行」で落ちた組）をそのまま fixture にした。
const fx = (n) => readFileSync(new URL(`../__fixtures__/seq/${n}`, import.meta.url), 'utf8');
const venueIndex = new Map([['新木場1string', 'tokyo-shinkiba-1st-ring']]);

// run.mjs と同じ手順を 1 日分だけ再現する: 1 件ずつ決め、決まったものを claimed に積む。
function runDay(adapter, items, existing = []) {
  const claimed = [];
  const out = [];
  for (const { file, id, url, kind = 'result' } of items) {
    const { event } = adapter.parse(fx(file), { id, url, kind });
    const identity = identityOf(event, { url, kind, venueIndex });
    const r = assignEventId({ rawEvent: event, identity, existing, claimed });
    if (r.action === 'assign') claimed.push({ ...identity, eventId: r.eventId });
    out.push(r);
  }
  return out;
}

test('昼夜興行（ajpw・開始時刻が違う）は -0 と -1 に分かれる', () => {
  const [a, b] = runDay(ajpw, [
    { file: 'ajpw-m12361.txt', id: 'm12361', url: 'https://www.all-japan.co.jp/match/12361/' },
    { file: 'ajpw-m12362.txt', id: 'm12362', url: 'https://www.all-japan.co.jp/match/12362/' },
  ]);
  assert.deepEqual([a.action, a.eventId], ['assign', 'ajpw-20260815-0']);
  assert.deepEqual([b.action, b.eventId], ['assign', 'ajpw-20260815-1']);
});

test('既存の -0 は付け替えない。夜の興行が後から来ても -1 になる', () => {
  const existingDay = {
    eventId: 'ajpw-20260815-0', name: '「熱闘！サマーアクションウォーズ2026」', bellTime: '12:00',
    venueSlug: 'tokyo-shinkiba-1st-ring', sources: [{ url: 'https://www.all-japan.co.jp/match/12361/' }],
    matches: [{ result: { winnerSideIndex: 0 } }],
  };
  // 夜だけを処理しても、昼の ID（-0）を奪わない
  const [night] = runDay(ajpw, [
    { file: 'ajpw-m12362.txt', id: 'm12362', url: 'https://www.all-japan.co.jp/match/12362/' },
  ], [existingDay]);
  assert.equal(night.eventId, 'ajpw-20260815-1');
  // 昼をもう一度処理すると、出典 URL が同じなので既存の -0 に戻る
  const [day] = runDay(ajpw, [
    { file: 'ajpw-m12361.txt', id: 'm12361', url: 'https://www.all-japan.co.jp/match/12361/' },
  ], [existingDay]);
  assert.equal(day.eventId, 'ajpw-20260815-0');
});

test('再実行しても同じ ID（冪等）: 既存の -0 / -1 がどの順で来ても入れ替わらない', () => {
  const base = { name: 'x', venueSlug: 'tokyo-shinkiba-1st-ring', matches: [] };
  const existing = [
    { ...base, eventId: 'ajpw-20260815-0', bellTime: '12:00', sources: [{ url: 'https://www.all-japan.co.jp/match/12361/' }] },
    { ...base, eventId: 'ajpw-20260815-1', bellTime: '18:00', sources: [{ url: 'https://www.all-japan.co.jp/match/12362/' }] },
  ];
  const rs = runDay(ajpw, [
    { file: 'ajpw-m12362.txt', id: 'm12362', url: 'https://www.all-japan.co.jp/match/12362/' },
    { file: 'ajpw-m12361.txt', id: 'm12361', url: 'https://www.all-japan.co.jp/match/12361/' },
  ], existing);
  assert.deepEqual(rs.map((r) => r.eventId), ['ajpw-20260815-1', 'ajpw-20260815-0']);
});

test('同日・同会場で大会名が違う結果ページ 2 件（ddt）は別興行', () => {
  const [a, b] = runDay(ddt, [
    { file: 'ddt-6964368c.txt', id: '6964368c628db600024d6fcd', url: 'https://www.ddtpro.jp/results/6964368c628db600024d6fcd' },
    { file: 'ddt-69643a91.txt', id: '69643a91dfaa0e000248cb70', url: 'https://www.ddtpro.jp/results/69643a91dfaa0e000248cb70' },
  ]);
  assert.equal(a.eventId, 'ddt-20260112-0');
  assert.equal(b.eventId, 'ddt-20260112-1');
});

test('昼夜（noah・時刻と大会名が違う）は別興行', () => {
  const [a, b] = runDay(noah, [
    { file: 'noah-772.txt', id: '772', url: 'https://www.noah.co.jp/schedule/772/' },
    { file: 'noah-773.txt', id: '773', url: 'https://www.noah.co.jp/schedule/773/' },
  ]);
  assert.deepEqual([a.eventId, b.eventId], ['noah-20260214-0', 'noah-20260214-1']);
});

test('決める材料が無い（同会場・大会名も時刻も取れない）ときは書かずに理由を返す（stardom）', () => {
  const [a, b] = runDay(stardom, [
    { file: 'stardom-event.txt', id: '20260124_takadanobaba_event', url: 'https://wwr-stardom.com/event/20260124_takadanobaba_event/' },
    { file: 'stardom-match.txt', id: '20260124_takadanobaba_match', url: 'https://wwr-stardom.com/event/20260124_takadanobaba_match/' },
  ]);
  assert.equal(a.eventId, 'stardom-20260124-0');
  assert.equal(b.action, 'ambiguous');
  assert.match(b.message, /stardom-20260124-0/);
});

test('同じ興行の結果ページが 2 つ（同会場・同名・同時刻）は別 ID に分けず重複として返す', () => {
  const same = { file: 'ajpw-m12361.txt' };
  const [a, b] = runDay(ajpw, [
    { ...same, id: 'm12361', url: 'https://www.all-japan.co.jp/match/12361/' },
    { ...same, id: 'm99999', url: 'https://www.all-japan.co.jp/match/99999/' },
  ]);
  assert.equal(a.eventId, 'ajpw-20260815-0');
  assert.deepEqual([b.action, b.eventId], ['duplicate', 'ajpw-20260815-0']);
});

test('同日 1 件だけなら従来どおり -0（大会名の表記が変わっても同じ興行とみなす）', () => {
  const existing = [{
    eventId: 'ajpw-20260815-0', name: '仮の名前', bellTime: null, venueSlug: null, venueName: null,
    sources: [], matches: [],   // 結果の無い（開催前の）既存
  }];
  const [a] = runDay(ajpw, [{ file: 'ajpw-m12361.txt', id: 'm12361', url: 'https://www.all-japan.co.jp/match/12361/' }], existing);
  assert.equal(a.eventId, 'ajpw-20260815-0');
});

test('開催当日に結果が先に載ったとき、同じ興行のスケジュールは捨てる', () => {
  const { event: result } = noah.parse(fx('noah-772.txt'), { id: '772', url: 'https://www.noah.co.jp/schedule/772/', kind: 'result' });
  const claimedId = identityOf(result, { url: 'https://www.noah.co.jp/schedule/772/', kind: 'result', venueIndex });
  const sched = { ...result, bellTime: null, doorsOpen: null };
  const identity = identityOf(sched, { url: 'https://www.noah.co.jp/schedule/772-s/', kind: 'schedule', venueIndex });
  const r = assignEventId({ rawEvent: sched, identity, existing: [], claimed: [{ ...claimedId, eventId: 'noah-20260214-0' }] });
  assert.equal(r.action, 'skip');
});

test('日付が取れていない興行は決められない', () => {
  const identity = identityOf({ name: 'x', date: null, venueName: null }, { url: 'u', kind: 'result', venueIndex });
  const r = assignEventId({ rawEvent: { promotionSlug: 'ajpw', date: null }, identity, existing: [], claimed: [] });
  assert.equal(r.action, 'ambiguous');
});

test('別の日に取り込んだ興行は候補にならない（claimed は全日付分が渡される）', () => {
  const other = { name: 'x', bellTime: null, venueKeys: [], urls: [], final: true, eventId: 'ajpw-20260101-5' };
  const identity = identityOf({ name: 'y', venueName: null }, { url: 'u', kind: 'result', venueIndex });
  const r = assignEventId({ rawEvent: { promotionSlug: 'ajpw', date: '2026-08-15' }, identity, existing: [], claimed: [other] });
  assert.deepEqual([r.action, r.eventId], ['assign', 'ajpw-20260815-0']);
});

// --- 同日に別会場の興行があるとき（一括収集の 20261114: cmll と matsuyama） ---
const CMLL = { file: 'stardom-cmll.txt', id: '20261114_cmll', url: 'https://wwr-stardom.com/event/20261114_cmll/' };
const MATSUYAMA = { file: 'stardom-matsuyama.txt', id: '20261114_matsuyama', url: 'https://wwr-stardom.com/event/20261114_matsuyama/' };
// 松山の既存（結果なし・出典なし）。大会名・時刻・出典が無く、会場だけが手掛かり。
const existingMatsuyama = {
  eventId: 'stardom-20261114-0', name: null, bellTime: null,
  venueSlug: null, venueName: '愛媛・アイテムえひめ 小展示場（松山市）', sources: [], matches: [],
};

// 会場が違えば別の興行。大会名も時刻も取れなくても、会場だけで別 ID に分かれる。
test('会場が違えば別の興行（大会名・時刻が無くても -0 / -1 に分かれる）', () => {
  const [a, b] = runDay(stardom, [CMLL, MATSUYAMA]);
  assert.deepEqual([a.action, a.eventId], ['assign', 'stardom-20261114-0']);
  assert.deepEqual([b.action, b.eventId], ['assign', 'stardom-20261114-1']);
});

// 同じ日の組は、どちらの順で処理しても同じ ID になる（処理順で結果が変わらない）。
test('既存の松山（-0）と別会場の cmll: どちらを先に処理しても松山は -0・cmll は -1', () => {
  for (const order of [[MATSUYAMA, CMLL], [CMLL, MATSUYAMA]]) {
    const rs = runDay(stardom, order, [existingMatsuyama]);
    const byId = Object.fromEntries(order.map((o, i) => [o.id, rs[i]]));
    assert.deepEqual(
      [byId[MATSUYAMA.id].action, byId[MATSUYAMA.id].eventId],
      ['assign', 'stardom-20261114-0'],
      `順序 ${order.map((o) => o.id)}`,
    );
    assert.deepEqual([byId[CMLL.id].action, byId[CMLL.id].eventId], ['assign', 'stardom-20261114-1']);
  }
});
