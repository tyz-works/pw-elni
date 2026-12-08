import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { allocateNew, identityOf, planDay } from './event-seq.mjs';
import * as ajpw from '../adapters/ajpw.mjs';
import * as noah from '../adapters/noah.mjs';
import * as ddt from '../adapters/ddt.mjs';
import * as stardom from '../adapters/stardom.mjs';

// 実スナップショット（一括収集で「同日複数興行」で落ちた組）をそのまま fixture にした。
const fx = (n) => readFileSync(new URL(`../__fixtures__/seq/${n}`, import.meta.url), 'utf8');
const venueIndex = new Map([['新木場1string', 'tokyo-shinkiba-1st-ring']]);

// run.mjs と同じ手順を 1 日分だけ再現する: 全件を parse → planDay → 書く新規だけ allocateNew。
// unwritable に入れた id は「取りこぼし・検証落ちで書かれない」興行として扱う。
// 返り値は入力の順。書く興行は {action: 'assign', eventId}、書かれない新規は {action: 'unwritten'}。
function runDay(adapter, items, existing = [], { unwritable = [] } = {}) {
  const parsed = items.map(({ file, id, url, kind = 'result', event: given }) => {
    const event = given ?? adapter.parse(fx(file), { id, url, kind }).event;
    return { key: id, event, identity: identityOf(event, { url, kind, venueIndex }) };
  });
  const { promotionSlug, date } = parsed[0].event;
  const plan = planDay({ promotionSlug, date, items: parsed, existing });
  const fresh = parsed.filter((p) => plan.get(p.key).action === 'new' && !unwritable.includes(p.key));
  const ids = allocateNew({ promotionSlug, date, items: fresh, existing });
  return parsed.map((p) => {
    const r = plan.get(p.key);
    if (r.action === 'existing') return { action: 'assign', eventId: r.eventId };
    if (r.action === 'new') return ids.has(p.key) ? { action: 'assign', eventId: ids.get(p.key) } : { action: 'unwritten' };
    return r;
  });
}

// 両方の順で回し、id → 結果 の対応が同じであることを確かめて返す
function bothOrders(adapter, items, existing = [], opts) {
  const run = (order) => Object.fromEntries(order.map((o, i) => [o.id, runDay(adapter, order, existing, opts)[i]]));
  const fwd = run(items);
  const rev = run([...items].reverse());
  assert.deepEqual(rev, fwd, '処理順で結果が変わった');
  return fwd;
}

const AJPW_DAY = { file: 'ajpw-m12361.txt', id: 'm12361', url: 'https://www.all-japan.co.jp/match/12361/' };   // 12:00
const AJPW_NIGHT = { file: 'ajpw-m12362.txt', id: 'm12362', url: 'https://www.all-japan.co.jp/match/12362/' }; // 18:00

test('昼夜興行（ajpw・開始時刻が違う）は昼が -0、夜が -1', () => {
  const r = bothOrders(ajpw, [AJPW_DAY, AJPW_NIGHT]);
  assert.deepEqual(r[AJPW_DAY.id], { action: 'assign', eventId: 'ajpw-20260815-0' });
  assert.deepEqual(r[AJPW_NIGHT.id], { action: 'assign', eventId: 'ajpw-20260815-1' });
});

test('同日の新規 2 興行は、夜を先に処理しても昼が -0（処理順に依存しない）', () => {
  const [night, day] = runDay(ajpw, [AJPW_NIGHT, AJPW_DAY]);
  assert.equal(day.eventId, 'ajpw-20260815-0');
  assert.equal(night.eventId, 'ajpw-20260815-1');
});

test('書かれない興行は seq を取らない（欠番を作らない）', () => {
  // 昼が取りこぼし・検証落ちで書かれないなら、夜が -0。どちらの順でも同じ。
  const r = bothOrders(ajpw, [AJPW_DAY, AJPW_NIGHT], [], { unwritable: [AJPW_DAY.id] });
  assert.deepEqual(r[AJPW_DAY.id], { action: 'unwritten' });
  assert.deepEqual(r[AJPW_NIGHT.id], { action: 'assign', eventId: 'ajpw-20260815-0' });
});

test('既存の -0 は付け替えない。夜の興行が後から来ても -1 になる', () => {
  const existingDay = {
    eventId: 'ajpw-20260815-0', name: '「熱闘！サマーアクションウォーズ2026」', bellTime: '12:00',
    venueSlug: 'tokyo-shinkiba-1st-ring', sources: [{ url: AJPW_DAY.url }],
    matches: [{ result: { winnerSideIndex: 0 } }],
  };
  // 夜だけを処理しても、昼の ID（-0）を奪わない
  const [night] = runDay(ajpw, [AJPW_NIGHT], [existingDay]);
  assert.equal(night.eventId, 'ajpw-20260815-1');
  // 昼をもう一度処理すると、出典 URL が同じなので既存の -0 に戻る
  const [day] = runDay(ajpw, [AJPW_DAY], [existingDay]);
  assert.equal(day.eventId, 'ajpw-20260815-0');
  // 両方来ても同じ
  const r = bothOrders(ajpw, [AJPW_DAY, AJPW_NIGHT], [existingDay]);
  assert.deepEqual([r[AJPW_DAY.id].eventId, r[AJPW_NIGHT.id].eventId], ['ajpw-20260815-0', 'ajpw-20260815-1']);
});

test('既存が夜（-0）だけのとき、昼が後から来ても既存の -0 は夜のまま。昼は -1', () => {
  // 時刻順に振るのは新規どうしだけ。既存の ID は付け替えない。
  const existingNight = {
    eventId: 'ajpw-20260815-0', name: null, bellTime: '18:00', venueSlug: 'tokyo-shinkiba-1st-ring',
    sources: [{ url: AJPW_NIGHT.url }], matches: [],
  };
  const r = bothOrders(ajpw, [AJPW_DAY, AJPW_NIGHT], [existingNight]);
  assert.equal(r[AJPW_NIGHT.id].eventId, 'ajpw-20260815-0');
  assert.equal(r[AJPW_DAY.id].eventId, 'ajpw-20260815-1');
});

test('再実行しても同じ ID（冪等）: 既存の -0 / -1 がどの順で来ても入れ替わらない', () => {
  const base = { name: 'x', venueSlug: 'tokyo-shinkiba-1st-ring', matches: [] };
  const existing = [
    { ...base, eventId: 'ajpw-20260815-0', bellTime: '12:00', sources: [{ url: AJPW_DAY.url }] },
    { ...base, eventId: 'ajpw-20260815-1', bellTime: '18:00', sources: [{ url: AJPW_NIGHT.url }] },
  ];
  const r = bothOrders(ajpw, [AJPW_NIGHT, AJPW_DAY], existing);
  assert.deepEqual([r[AJPW_DAY.id].eventId, r[AJPW_NIGHT.id].eventId], ['ajpw-20260815-0', 'ajpw-20260815-1']);
});

test('同日・同会場で大会名が違う結果ページ 2 件（ddt）は別興行。どちらの順でも同じ ID', () => {
  const A = { file: 'ddt-6964368c.txt', id: '6964368c628db600024d6fcd', url: 'https://www.ddtpro.jp/results/6964368c628db600024d6fcd' };
  const B = { file: 'ddt-69643a91.txt', id: '69643a91dfaa0e000248cb70', url: 'https://www.ddtpro.jp/results/69643a91dfaa0e000248cb70' };
  const r = bothOrders(ddt, [A, B]);
  assert.deepEqual(new Set([r[A.id].eventId, r[B.id].eventId]), new Set(['ddt-20260112-0', 'ddt-20260112-1']));
});

test('昼夜（noah・時刻と大会名が違う）は別興行。早い方が -0', () => {
  const A = { file: 'noah-772.txt', id: '772', url: 'https://www.noah.co.jp/schedule/772/' };
  const B = { file: 'noah-773.txt', id: '773', url: 'https://www.noah.co.jp/schedule/773/' };
  const r = bothOrders(noah, [A, B]);
  const evA = noah.parse(fx(A.file), { ...A, kind: 'result' }).event;
  const evB = noah.parse(fx(B.file), { ...B, kind: 'result' }).event;
  const [early, late] = evA.bellTime < evB.bellTime ? [A, B] : [B, A];
  assert.equal(r[early.id].eventId, 'noah-20260214-0');
  assert.equal(r[late.id].eventId, 'noah-20260214-1');
});

test('決める材料が無い（同会場・大会名も時刻も取れない）2 ページは、両方とも書かずに理由を返す（stardom）', () => {
  // 大会名が取れない（『日程』ラベルのページ）2 ページの再現。今は大会名を取れるので、
  // 名前を落とした形を直接渡す。サイン会のページは試合が無く、結果ページとしては
  // parse が興行にしない（入れない）ことも合わせて確かめる。
  const eventUrl = 'https://wwr-stardom.com/event/20260124_takadanobaba_event/';
  assert.equal(stardom.parse(fx('stardom-event.txt'), { id: 'x', url: eventUrl, kind: 'result' }).event, null);
  const noName = (file, url, kind) => ({ ...stardom.parse(fx(file), { id: 'x', url, kind }).event, name: null });
  const matchUrl = 'https://wwr-stardom.com/event/20260124_takadanobaba_match/';
  const E = { file: 'stardom-event.txt', id: '20260124_takadanobaba_event', url: eventUrl, event: noName('stardom-event.txt', eventUrl, 'schedule') };
  const M = { file: 'stardom-match.txt', id: '20260124_takadanobaba_match', url: matchUrl, event: noName('stardom-match.txt', matchUrl, 'result') };
  // 片側だけが seq を取り、もう片側だけが報告される、にならない（どちらの順でも両方 ambiguous）
  const r = bothOrders(stardom, [E, M]);
  assert.equal(r[E.id].action, 'ambiguous');
  assert.equal(r[M.id].action, 'ambiguous');
  // それぞれの報告に相手のページが出る
  assert.ok(r[E.id].message.includes(M.url), r[E.id].message);
  assert.ok(r[M.id].message.includes(E.url), r[M.id].message);
});

test('同じ興行の結果ページが 2 つ（同会場・同名・同時刻）は別 ID に分けず、片方を重複として返す', () => {
  const dup = { ...AJPW_DAY, id: 'm99999', url: 'https://www.all-japan.co.jp/match/99999/' };
  const r = bothOrders(ajpw, [AJPW_DAY, dup]);
  // 採るのは取得元 URL の順で先の方（順序に依存しない）
  assert.deepEqual(r[AJPW_DAY.id], { action: 'assign', eventId: 'ajpw-20260815-0' });
  assert.deepEqual(r[dup.id], { action: 'duplicate', of: AJPW_DAY.url });
});

test('同日 1 件だけなら従来どおり -0（大会名の表記が変わっても同じ興行とみなす）', () => {
  const existing = [{
    eventId: 'ajpw-20260815-0', name: '仮の名前', bellTime: null, venueSlug: null, venueName: null,
    sources: [], matches: [],   // 結果の無い（開催前の）既存
  }];
  const [a] = runDay(ajpw, [AJPW_DAY], existing);
  assert.equal(a.eventId, 'ajpw-20260815-0');
});

test('結果の無い既存 1 件に、区別できない結果ページが 2 件（昼夜）来たら、どちらがその既存か決めない', () => {
  // 既存は開催前に登録した興行（時刻・会場・出典なし）。昼と夜のどちらとも「区別できない」。
  // 1 件ずつ決めると先に来た方が既存の ID を取る。推測で決めずに両方を上げる。
  const existing = [{
    eventId: 'ajpw-20260815-0', name: '仮の名前', bellTime: null, venueSlug: null, venueName: null,
    sources: [], matches: [],
  }];
  const r = bothOrders(ajpw, [AJPW_DAY, AJPW_NIGHT], existing);
  assert.equal(r[AJPW_DAY.id].action, 'ambiguous');
  assert.equal(r[AJPW_NIGHT.id].action, 'ambiguous');
});

test('既存に出典 URL で当たるページがあれば、区別できないだけのもう 1 ページは新規（既存は埋まっている）', () => {
  const existing = [{
    eventId: 'ajpw-20260815-0', name: null, bellTime: null, venueSlug: null, venueName: null,
    sources: [{ url: AJPW_DAY.url }], matches: [],
  }];
  const r = bothOrders(ajpw, [AJPW_DAY, AJPW_NIGHT], existing);
  assert.equal(r[AJPW_DAY.id].eventId, 'ajpw-20260815-0');
  assert.equal(r[AJPW_NIGHT.id].eventId, 'ajpw-20260815-1');
});

test('開催当日に結果が先に載ったとき、同じ興行のスケジュールは捨てる（どちらの順でも）', () => {
  const RES = { file: 'noah-772.txt', id: '772', url: 'https://www.noah.co.jp/schedule/772/' };
  const { event: result } = noah.parse(fx(RES.file), { ...RES, kind: 'result' });
  const SCHED = { id: '772-s', url: 'https://www.noah.co.jp/schedule/772-s/', kind: 'schedule',
    event: { ...result, bellTime: null, doorsOpen: null } };
  const r = bothOrders(noah, [RES, SCHED]);
  assert.deepEqual(r[RES.id], { action: 'assign', eventId: 'noah-20260214-0' });
  assert.deepEqual(r[SCHED.id], { action: 'skip', of: RES.url });
});

test('別の日の既存の興行は候補にならない', () => {
  const other = { eventId: 'ajpw-20260101-5', name: 'x', bellTime: null, venueSlug: null, sources: [], matches: [{ result: {} }] };
  const [a] = runDay(ajpw, [AJPW_DAY], [other]);
  assert.deepEqual(a, { action: 'assign', eventId: 'ajpw-20260815-0' });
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
test('会場が違えば別の興行（大会名・時刻が無くても -0 / -1 に分かれる。順序に依存しない）', () => {
  const r = bothOrders(stardom, [CMLL, MATSUYAMA]);
  assert.deepEqual(new Set([r[CMLL.id].eventId, r[MATSUYAMA.id].eventId]), new Set(['stardom-20261114-0', 'stardom-20261114-1']));
});

test('既存の松山（-0）と別会場の cmll: どちらを先に処理しても松山は -0・cmll は -1', () => {
  const r = bothOrders(stardom, [MATSUYAMA, CMLL], [existingMatsuyama]);
  assert.deepEqual(r[MATSUYAMA.id], { action: 'assign', eventId: 'stardom-20261114-0' });
  assert.deepEqual(r[CMLL.id], { action: 'assign', eventId: 'stardom-20261114-1' });
});

// 同日に本興行と他団体参戦（試合の無いページ）があるとき、本興行が -0 を失わない。
// 他団体参戦のほうが開始時刻が早くても、本興行が先に番号を取る（どちらの処理順でも）。
test('同日の本興行と他団体参戦: 他団体参戦が早い時刻でも本興行が -0（処理順に依存しない）', () => {
  const mk = (id, name, bellTime, externalEvent) => ({
    key: id, event: { promotionSlug: 'stardom', date: '2026-03-06', name, bellTime, venueName: id === 'main' ? '後楽園ホール' : '新宿FACE',
      ...(externalEvent ? { externalEvent: true } : {}) },
  });
  const items = [mk('guest', '【他団体参戦】サンプル', '12:00', true), mk('main', 'STARDOM サンプル', '18:30', false)];
  for (const order of [items, [...items].reverse()]) {
    const parsed = order.map((i) => ({ key: i.key, identity: identityOf(i.event, { url: `https://x.test/${i.key}/`, kind: 'result', venueIndex }) }));
    const plan = planDay({ promotionSlug: 'stardom', date: '2026-03-06', items: parsed, existing: [] });
    const ids = allocateNew({ promotionSlug: 'stardom', date: '2026-03-06', items: parsed.filter((p) => plan.get(p.key).action === 'new'), existing: [] });
    assert.equal(ids.get('main'), 'stardom-20260306-0');
    assert.equal(ids.get('guest'), 'stardom-20260306-1');
  }
});

// 会場も時刻も読めない他団体参戦ページが、同日の既存の本興行と「決められない」にならない。
test('他団体参戦の印のあるページは、印の無い同日の興行と別（既存の本興行も -0 のまま）', () => {
  const guest = { promotionSlug: 'stardom', date: '2026-10-17', name: '【他団体参戦】ゴキゲンプロレス', bellTime: null, venueName: null, externalEvent: true };
  const existing = [{ eventId: 'stardom-20261017-0', name: 'STARDOM in SAGAE 2026 Oct.', bellTime: null, venueSlug: null, sources: [], matches: [] }];
  const items = [{ key: 'g', identity: identityOf(guest, { url: 'https://x.test/g/', kind: 'result', venueIndex }) }];
  const plan = planDay({ promotionSlug: 'stardom', date: '2026-10-17', items, existing });
  assert.equal(plan.get('g').action, 'new');
  assert.equal(allocateNew({ promotionSlug: 'stardom', date: '2026-10-17', items, existing }).get('g'), 'stardom-20261017-1');
});
