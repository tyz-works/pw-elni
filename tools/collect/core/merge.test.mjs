import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge } from './merge.mjs';

const SRC = { sourceUrl: 'https://example.test/e/1' };

test('空のフィールドは埋める', () => {
  const { merged, conflicts } = merge({ attendance: null }, { attendance: 1200 }, SRC);
  assert.equal(merged.attendance, 1200);
  assert.deepEqual(conflicts, []);
});

test('同じ値なら何もしない', () => {
  const { merged, conflicts } = merge({ attendance: 1200 }, { attendance: 1200 }, SRC);
  assert.equal(merged.attendance, 1200);
  assert.deepEqual(conflicts, []);
});

test('異なる値は上書きせず conflict にする', () => {
  const { merged, conflicts } = merge({ attendance: 1200 }, { attendance: 999 }, SRC);
  assert.equal(merged.attendance, 1200, '既存値が残ること');
  assert.equal(conflicts.length, 1);
  assert.deepEqual(conflicts[0], {
    path: 'attendance', existing: 1200, incoming: 999, sourceUrl: SRC.sourceUrl,
  });
});

test('抽出側が空なら既存値を消さない', () => {
  const { merged, conflicts } = merge({ attendance: 1200 }, { attendance: null }, SRC);
  assert.equal(merged.attendance, 1200);
  assert.deepEqual(conflicts, []);
});

test('confirmed は false から true にだけ進む', () => {
  const up = merge({ confirmed: false }, { confirmed: true }, SRC);
  assert.equal(up.merged.confirmed, true);
  assert.deepEqual(up.conflicts, []);

  const down = merge({ confirmed: true }, { confirmed: false }, SRC);
  assert.equal(down.merged.confirmed, true, '巻き戻さないこと');
  assert.equal(down.conflicts.length, 1);
});

// ダークマッチは公式の試合番号の外にあり、本戦とは別の連番。order だけで
// 突き合わせると dark:1 が card:1 を上書きしてしまう。
test('matches は segment + order を identity にする', () => {
  const existing = { matches: [{ order: 1, segment: 'card', notes: '本戦' }] };
  const incoming = { matches: [{ order: 1, segment: 'dark', notes: 'ダーク' }] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.equal(merged.matches.length, 2, '別の試合として並ぶこと');
  assert.deepEqual(conflicts, [], '上書きの食い違いを出さないこと');
  // ダークマッチは本戦の前に行われるので先に並ぶ。
  assert.deepEqual(merged.matches.map((m) => m.segment), ['dark', 'card']);
});

test('matches は order を identity にする', () => {
  const existing = { matches: [{ order: 1, notes: 'あり' }] };
  const incoming = { matches: [{ order: 2, notes: '新規' }, { order: 1, notes: 'あり' }] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.deepEqual(merged.matches.map((m) => m.order), [1, 2], 'order 昇順に並ぶこと');
  assert.deepEqual(conflicts, []);
});

test('既存 match の空フィールドに結果が入る', () => {
  const existing = { matches: [{ order: 1, result: null, confirmed: true }] };
  const incoming = { matches: [{ order: 1, result: { winnerSideIndex: 0 }, confirmed: true }] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.deepEqual(merged.matches[0].result, { winnerSideIndex: 0 });
  assert.deepEqual(conflicts, []);
});

test('公式から消えた order は残す', () => {
  const existing = { matches: [{ order: 1 }, { order: 2 }] };
  const incoming = { matches: [{ order: 1 }] };
  const { merged } = merge(existing, incoming, SRC);
  assert.deepEqual(merged.matches.map((m) => m.order), [1, 2]);
});

test('sides の wrestlerIds が違えば conflict', () => {
  const existing = { matches: [{ order: 1, sides: [{ wrestlerIds: ['a'], teamName: null }] }] };
  const incoming = { matches: [{ order: 1, sides: [{ wrestlerIds: ['b'], teamName: null }] }] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.deepEqual(merged.matches[0].sides[0].wrestlerIds, ['a']);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].path, 'matches[order=1].sides[0].wrestlerIds');
});

test('陣営の数が違えば conflict にして既存を据え置く', () => {
  const existing = { matches: [{ order: 1, sides: [{ wrestlerIds: ['a'] }, { wrestlerIds: ['b'] }] }] };
  const incoming = { matches: [{ order: 1, sides: [{ wrestlerIds: ['a'] }, { wrestlerIds: ['b'] }, { wrestlerIds: ['c'] }] }] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.equal(merged.matches[0].sides.length, 2);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].path, 'matches[order=1].sides');
});

test('sources は URL で重複排除して追記し retrievedAt は既存のまま', () => {
  const existing = { sources: [{ url: 'u1', title: 't1', retrievedAt: '2026-08-01' }] };
  const incoming = { sources: [
    { url: 'u1', title: 't1', retrievedAt: '2026-08-20' },
    { url: 'u2', title: 't2', retrievedAt: '2026-08-20' },
  ] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.equal(merged.sources.length, 2);
  assert.equal(merged.sources[0].retrievedAt, '2026-08-01');
  assert.deepEqual(conflicts, []);
});

test('入力を書き換えない', () => {
  const existing = { matches: [{ order: 1, notes: null }] };
  const frozen = JSON.stringify(existing);
  merge(existing, { matches: [{ order: 1, notes: 'x' }] }, SRC);
  assert.equal(JSON.stringify(existing), frozen);
});

// wrestlerIds は集合。並び順に意味は無いので、順序違いを食い違いにしない。
// 公式の並びは記事ごとに変わるため、放置すると毎回同じ conflict が出る。
test('wrestlerIds の並び順違いは食い違いにしない', () => {
  const existing = { matches: [{ order: 1, sides: [{ wrestlerIds: ['a', 'b', 'c'], teamName: null }] }] };
  const incoming = { matches: [{ order: 1, sides: [{ wrestlerIds: ['c', 'a', 'b'], teamName: null }] }] };
  const { merged, conflicts } = merge(existing, incoming);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(merged.matches[0].sides[0].wrestlerIds, ['a', 'b', 'c'], '既存の並びを保つ');
});

test('顔ぶれが違えば食い違いとして報告する', () => {
  const existing = { matches: [{ order: 1, sides: [{ wrestlerIds: ['a', 'b'], teamName: null }] }] };
  const incoming = { matches: [{ order: 1, sides: [{ wrestlerIds: ['a', 'z'], teamName: null }] }] };
  const { conflicts } = merge(existing, incoming);
  assert.equal(conflicts.length, 1);
});

// --- 暫定カードの差し替え ---
// 開催前のカードは公式が差し替える。試合ごとに segment + order で
// 突き合わせると、番号がずれたときに古い試合が残ってしまう。
// 結果がまだ 1 つも入っていない興行の matches は丸ごと入れ替える。

const provisional = (order, name) => ({
  order, segment: 'card', matchType: 'singles',
  sides: [{ wrestlerIds: [name], teamName: null }, { wrestlerIds: ['x'], teamName: null }],
  titleName: null, timeLimitMinutes: null, result: null, confirmed: true, notes: null,
});
const decided = (order, name) => ({
  ...provisional(order, name),
  result: { winnerSideIndex: 0, decision: 'pinfall', finishMoveSlug: null, durationSeconds: 60 },
});

test('結果がまだ無い興行のカードは丸ごと差し替える', () => {
  const existing = { matches: [provisional(1, 'a'), provisional(2, 'b')] };
  const incoming = { matches: [provisional(1, 'c')] };
  const { merged, conflicts } = merge(existing, incoming);
  assert.deepEqual(merged.matches.map((m) => m.sides[0].wrestlerIds[0]), ['c']);
  assert.deepEqual(conflicts, [], '暫定同士の食い違いは報告しない');
});

// 興行後。結果ページから全試合を取り直したものが、番号のずれた暫定カードを
// 置き換える。幻の試合が残らないこと。
test('暫定カードは結果で置き換わり、番号がずれても残らない', () => {
  const existing = { matches: [provisional(1, 'a')] };
  const incoming = { matches: [decided(7, 'a')] };
  const { merged } = merge(existing, incoming);
  assert.equal(merged.matches.length, 1);
  assert.equal(merged.matches[0].order, 7);
  assert.ok(merged.matches[0].result, '結果が入っている');
});

// 結果が入ったあとは従来どおり。既存値を黙って上書きしない。
test('結果が入っている興行は従来どおり突き合わせる', () => {
  const existing = { matches: [decided(1, 'a')] };
  const incoming = { matches: [decided(1, 'b')] };
  const { merged, conflicts } = merge(existing, incoming);
  assert.equal(merged.matches[0].sides[0].wrestlerIds[0], 'a', '既存値を残す');
  assert.ok(conflicts.length, '食い違いを報告する');
});

test('取得側のカードが空なら既存を消さない', () => {
  const existing = { matches: [provisional(1, 'a')] };
  const { merged } = merge(existing, { matches: [] });
  assert.equal(merged.matches.length, 1);
});

// --- 未登録の名前 → 登録済み slug への置き換え ---
const evWith = (ids, extra = {}) => ({
  venueSlug: 'tokyo-hall',
  matches: [{ order: 1, segment: 'card', result: { winnerSideIndex: 0 }, sides: [{ wrestlerIds: ids, teamName: null }, { wrestlerIds: ['z'], teamName: null }] }],
  ...extra,
});

test('wrestler を足した翌日、既存の { name } は slug に置き換わり conflict にならない', () => {
  const { merged, conflicts } = merge(evWith(['a', { name: '謎の選手' }]), evWith(['a', 'new-wrestler']), SRC);
  assert.deepEqual(conflicts, []);
  assert.deepEqual(merged.matches[0].sides[0].wrestlerIds, ['a', 'new-wrestler']);
});

test('既存の slug を { name } に戻さない（conflict にして既存を残す）', () => {
  const { merged, conflicts } = merge(evWith(['a', 'b']), evWith(['a', { name: '謎の選手' }]), SRC);
  assert.deepEqual(merged.matches[0].sides[0].wrestlerIds, ['a', 'b']);
  assert.equal(conflicts.length, 1);
});

test('同じ未登録の名前は同一とみなす（順序・表記ゆれは conflict にしない）', () => {
  const { conflicts } = merge(evWith([{ name: '謎 選手' }, 'a']), evWith(['a', { name: '謎選手' }]), SRC);
  assert.deepEqual(conflicts, []);
});

test('未登録の会場を足した翌日、venueName は消えて venueSlug に置き換わる', () => {
  const { merged, conflicts } = merge(
    { venueSlug: null, venueName: '未登録アリーナ' },
    { venueSlug: 'new-arena' },
    SRC,
  );
  assert.deepEqual(conflicts, []);
  assert.equal(merged.venueSlug, 'new-arena');
  assert.equal('venueName' in merged, false);
});

test('登録済みの会場を名前に戻さない（venueSlug を残し venueName は付けない）', () => {
  const { merged, conflicts } = merge(
    { venueSlug: 'tokyo-hall' },
    { venueSlug: null, venueName: '東京ホール(別表記)' },
    SRC,
  );
  assert.deepEqual(conflicts, []);
  assert.equal(merged.venueSlug, 'tokyo-hall');
  assert.equal('venueName' in merged, false);
});

// 番号の振り方が変わると、既存データの旧番号の試合と、同じ試合が別の order で
// 抽出される。key（segment + order）では別物に見えるので、そのまま足すと同じ
// 試合が 2 度入る（ddt-20260726-0 / ddt-20260813-0 で実際に起きた）。
const mk = (order, ids, durationSeconds, segment = 'card') => ({
  order, segment, matchType: 'tag',
  sides: [{ wrestlerIds: [ids[0]], teamName: null }, { wrestlerIds: [ids[1]], teamName: null }],
  titleName: null,
  result: { winnerSideIndex: 0, decision: 'pinfall', finishMoveSlug: null, durationSeconds },
  confirmed: true, notes: null,
});

test('同じ顔ぶれ・同じ試合時間の試合が別の order にあれば足さず conflict にする', () => {
  const existing = { matches: [mk(5, ['a', 'b'], 920), mk(6, ['c', 'd'], 1162)] };
  const incoming = { matches: [mk(6, ['a', 'b'], 920), mk(7, ['c', 'd'], 1162)] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.deepEqual(merged.matches.map((m) => m.order), [5, 6], '重複を足さない');
  assert.ok(conflicts.some((c) => c.path === 'matches[order=7]'), '疑いを conflict に出す');
});

test('ダークマッチと本戦の取り違え（番号体系の変更）も重複として止める', () => {
  const existing = { matches: [mk(1, ['a', 'b'], 880)] };
  const incoming = { matches: [mk(1, ['a', 'b'], 880, 'dark'), mk(1, ['c', 'd'], 436)] };
  const { merged, conflicts } = merge(existing, incoming, SRC);
  assert.equal(merged.matches.filter((m) => (m.segment ?? 'card') === 'dark').length, 0);
  assert.ok(conflicts.some((c) => c.path === 'matches[dark=1]'));
});

test('正当な再試合（同じ顔ぶれで試合時間が違う）は足す・両方既存なら何も起きない', () => {
  const both = { matches: [mk(3, ['a', 'b'], 17), mk(4, ['a', 'b'], 456)] };
  const same = merge(both, both, SRC);
  assert.deepEqual(same.conflicts, []);
  const added = merge({ matches: [mk(3, ['a', 'b'], 17)] }, both, SRC);
  assert.deepEqual(added.merged.matches.map((m) => m.order), [3, 4]);
  assert.deepEqual(added.conflicts, []);
});

// --- 手で「記録しない」と決めた null（manualNulls）---
// null は「まだ分からない」と「分かったうえで記録しない」の 2 つがあり、前者だけ抽出で埋める。
// 区別は notes の文言で推測せず、match.manualNulls に欄のパスを明示して行う。
const res = (over = {}) => ({ winnerSideIndex: 0, decision: 'pinfall', finishMoveSlug: null, durationSeconds: 337, ...over });
const pm = (over = {}) => ({
  order: 2, segment: 'card', matchType: 'multi-man',
  sides: [{ wrestlerIds: ['a'], teamName: null }, { wrestlerIds: ['b'], teamName: null }],
  titleName: null, timeLimitMinutes: null, result: res(), confirmed: true, notes: null, ...over,
});

test('manualNulls の result は抽出で埋めず、conflict として出す', () => {
  const existing = { matches: [pm({ result: null, notes: '公式は2名の勝利表示で、単一の勝者は記録しない。', manualNulls: ['result'] })] };
  const { merged, conflicts } = merge(existing, { matches: [pm()] }, SRC);
  assert.equal(merged.matches[0].result, null, '固定した null を埋めない');
  assert.deepEqual(merged.matches[0].manualNulls, ['result'], '印は残る');
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].path, 'matches[order=2].result');
  assert.equal(conflicts[0].existing, null);
  assert.equal(conflicts[0].incoming.winnerSideIndex, 0);
});

test('manualNulls は欄ごと: 固定した durationSeconds だけ埋めず、ほかの null は埋める', () => {
  const existing = { matches: [pm({
    titleName: null,
    result: res({ durationSeconds: null, finishMoveSlug: null }),
    manualNulls: ['result.durationSeconds'],
  })] };
  const incoming = pm({ titleName: '王座', result: res({ durationSeconds: 1012, finishMoveSlug: 'rainmaker' }) });
  const { merged, conflicts } = merge(existing, { matches: [incoming] }, SRC);
  const m = merged.matches[0];
  assert.equal(m.result.durationSeconds, null);
  assert.equal(m.result.finishMoveSlug, 'rainmaker', '固定していない null は今までどおり埋める');
  assert.equal(m.titleName, '王座');
  assert.deepEqual(conflicts.map((c) => c.path), ['matches[order=2].result.durationSeconds']);
});

test('印の無い null は今までどおり埋める（回帰）', () => {
  const existing = { matches: [pm({ result: null, notes: '単一の勝者は記録しない' })] };
  const { merged, conflicts } = merge(existing, { matches: [pm()] }, SRC);
  assert.equal(merged.matches[0].result.winnerSideIndex, 0, 'notes の文言では推測しない');
  assert.deepEqual(conflicts, []);
});

test('固定した欄に抽出側も null なら conflict にならない', () => {
  const existing = { matches: [pm({ result: null, manualNulls: ['result'] })] };
  const { merged, conflicts } = merge(existing, { matches: [pm({ result: null })] }, SRC);
  assert.equal(merged.matches[0].result, null);
  assert.deepEqual(conflicts, []);
});

test('固定した null の試合がある興行は、暫定カードの丸ごと差し替えの対象にしない', () => {
  const existing = { matches: [pm({ result: null, manualNulls: ['result'] })] };
  const { merged } = merge(existing, { matches: [pm({ order: 1 })] }, SRC);
  assert.deepEqual(merged.matches.map((m) => m.order).sort(), [1, 2], '固定した試合が消えない');
});
