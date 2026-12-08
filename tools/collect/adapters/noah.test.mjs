import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { decisionFrom } from '../core/decision.mjs';
import { parse, listTargets, renderCardSection, fetchRaw, fetcherOptions, PROMOTION } from './noah.mjs';

const fixture = (name) => readFileSync(new URL(`../__fixtures__/noah/${name}`, import.meta.url), 'utf8');
const RAW = fixture('result-sample.txt');
const cards = (event) => event.matches.filter((m) => m.segment === 'card');
const TARGET = { id: '900', url: 'https://example.test/schedule/900/', kind: 'result' };

test('団体 slug と取得ロケール', () => {
  assert.equal(PROMOTION, 'noah');
  // 既定の en-US だと本文が英訳され、選手名・会場名が alias に当たらない。
  assert.equal(fetcherOptions.locale, 'ja-JP');
});

test('興行の見出しを取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.name, 'サンプル大会 2026');
  assert.equal(event.date, '2026-09-06');
  assert.equal(event.eventId, 'noah-20260906-0');
  assert.equal(event.promotionSlug, 'noah');
  assert.equal(event.venueName, '東京・サンプルホール');
  assert.equal(event.officialUrl, TARGET.url);
});

// 値の末尾に U+FEFF が付く（「17:30﻿」）。時刻として読めること。
test('開場・開始時刻と観衆を取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.doorsOpen, '17:30');
  assert.equal(event.bellTime, '18:30');
  assert.equal(event.attendance, 1289);
});

// 大会によっては開場の行に注記が続く（ダークマッチの開始時刻）。
test('開場の行に注記が続いても時刻を取る', () => {
  const raw = RAW.replace('17:30\uFEFF', '17:30 ＊ダークマッチ18:10開始');
  assert.equal(parse(raw, TARGET).event.doorsOpen, '17:30');
});

// 試合に数えるのは陣営が 2 つ以上あるものだけ。「休憩中」は進行表の項目、
// 「サンプルイベント」は 1 人だけの出演告知。
test('休憩中と出演告知は試合にしない', () => {
  const { event } = parse(RAW, TARGET);
  // 番号は番組表の位置で振る。出演告知の枠（開催順で第 5 試合の次）も 1 つ消費し、
  // 休憩中だけが番号を取らない。
  assert.deepEqual(cards(event).map((m) => m.order), [1, 2, 3, 4, 5, 7, 8]);
  assert.equal(event.matches.every((m) => m.sides.length >= 2), true);
});

test('結果ページでは 1 人だけの出演告知を取りこぼしとして上げる', () => {
  const { unparsed } = parse(RAW, TARGET);
  assert.equal(unparsed.length, 1);
  assert.match(unparsed[0], /サンプルイベント/);
  assert.ok(!unparsed.some((u) => u.includes('休憩中')), '休憩中は取りこぼしではない');
});

test('シングルの陣営・勝者・時間・決まり手を取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(cards(event)[0].sides, [
    { names: ['架空十三子'], teamName: null },
    { names: ['架空十四子'], teamName: null },
  ]);
  assert.deepEqual(cards(event)[0].result, {
    winnerSideIndex: 1, decision: 'pinfall', finishText: '体固め', durationSeconds: 421,
  });
  assert.equal(cards(event)[0].segment, 'card');
});

// 公式の掲載順はメインが先頭、ダークマッチが末尾。開催順（ダークマッチ → 第 1 試合 → メイン）に
// 直し、order は segment ごとの連番にする。
test('掲載順を反転し、ダークマッチは dark に別連番で振る', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(event.matches.map((m) => [m.segment, m.order]), [
    ['dark', 1], ['card', 1], ['card', 2], ['card', 3], ['card', 4], ['card', 5], ['card', 7], ['card', 8],
  ]);
  // 掲載の末尾側（ダークマッチの手前・十三子）が第 1 試合、先頭（二二子の引き分け）がメイン
  assert.deepEqual(event.matches[0].sides.map((s) => s.names), [['架空二四子'], ['架空二五子']]);
  assert.deepEqual(cards(event)[0].sides.map((s) => s.names), [['架空十三子'], ['架空十四子']]);
  assert.deepEqual(cards(event)[6].sides.map((s) => s.names), [['架空二二子'], ['架空二三子']]);
  assert.equal(event.matches[0].result.winnerSideIndex, 0);
});

// 公式は 3 分未満を「193秒」と秒だけで書く。
test('秒だけの時間を読む', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(cards(event)[1].result.durationSeconds, 193);
  // ※の注記は決まり手ではない
  assert.equal(cards(event)[1].result.finishText, '架空トルネードクラッチ');
});

test('王座戦の名前と制限時間を見出しから取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(cards(event)[1].titleName, 'サンプル選手権試合');
  assert.equal(cards(event)[1].timeLimitMinutes, 30);
  assert.equal(cards(event)[0].titleName, null);
  assert.equal(cards(event)[0].timeLimitMinutes, null);
});

// タッグでは決めた 1 人にしか ○ が付かない。陣営の印は陣営内の全員から拾う。
test('タッグは ○ が 1 人でも陣営ごとの勝者にする', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(cards(event)[2].sides.map((s) => s.names), [
    ['架空一郎', '架空二郎'],
    ['架空三郎', '架空四郎'],
  ]);
  assert.equal(cards(event)[2].result.winnerSideIndex, 1);
});

// 「技名 → フォールの種類」。技名は finishText、種類は decision に使う。
test('矢印の左を技名、右を決着の種類にする', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(cards(event)[2].result.finishText, '架空パイルドライバー');
  assert.equal(cards(event)[2].result.decision, 'pinfall');
  assert.equal(cards(event)[2].result.durationSeconds, 675);
});

// 技名だけで種類が分からないものは unknown。推測で pinfall にしない。
test('種類が判断できない決まり手は unknown にする', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(cards(event)[3].result.decision, 'unknown');
  assert.equal(cards(event)[3].result.winnerSideIndex, 0, '勝敗は ○ から取れる');
  assert.equal(cards(event)[3].result.finishText, '架空ロック');
});

// 決着の語彙は core/decision.mjs に任せる（団体をまたいで同じ扱い）。逆エビ固めは
// ボストンクラブ系と同じ submission。noah 独自の例外は持たない。
test('逆エビ固めは core の扱い（submission）に従う', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(cards(event)[4].result.decision, decisionFrom('逆エビ固め'));
  assert.equal(cards(event)[4].result.decision, 'submission');
});

// フォールごとの経過が並ぶ。総時間も最終の決着の種類も 1 つの値としては
// 載らないので、推測せず null / unknown にする。勝敗は ○× から取る。
test('アイアンマンマッチは時間と決着を推測しない', () => {
  const { event } = parse(RAW, TARGET);
  const m = cards(event)[5];
  assert.equal(m.timeLimitMinutes, 60);
  assert.equal(m.titleName, null, '挑戦者決定戦は王座戦ではない');
  assert.deepEqual(m.result, {
    winnerSideIndex: 0, decision: 'unknown', finishText: null, durationSeconds: null,
  });
});

// 引き分けの表記は公式の実例を取れていない。時間切れと分かる文言があり、
// 勝者の印が無ければ勝者なしの引き分けとして読む。
test('勝者の印が無く時間切れなら引き分けにする', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(cards(event)[6].result, {
    winnerSideIndex: null, decision: 'time-limit-draw', finishText: '時間切れ引き分け', durationSeconds: 1800,
  });
});

// 勝者の印が無いのに引き分けとも読めないものは、勝者を推測して埋めない。
test('勝者の印が無く引き分けでもなければ取りこぼしにする', () => {
  const raw = RAW.replace('陣営\t○\t架空十八子', '陣営\t-\t架空十八子');
  const { event, unparsed } = parse(raw, TARGET);
  assert.equal(cards(event).length, 6);
  assert.ok(unparsed.some((u) => u.includes('勝者の印が無い')));
});

// 組めなかった試合も番号を消費する。消費しないと以降の試合が 1 つずつ繰り上がり、
// 別の試合の番号になる（DDT と同じ不変条件）。
test('組めなかった試合も番号を消費し、後続の番号がずれない', () => {
  const base = parse(RAW, TARGET).event;
  const raw = RAW.replace('陣営\t○\t架空十八子', '陣営\t-\t架空十八子');
  const { event, unparsed } = parse(raw, TARGET);
  assert.equal(unparsed.length, 2);
  const key = (m) => `${m.sides.flatMap((s) => s.names).join('/')}`;
  const orderOf = (e) => new Map(e.matches.map((m) => [key(m), `${m.segment}${m.order}`]));
  const before = orderOf(base);
  for (const [k, v] of orderOf(event)) assert.equal(before.get(k), v, `${k} の番号が変わった`);
});

test('勝者の印が複数の陣営に付いたら取りこぼしにする', () => {
  const raw = RAW.replace('陣営\t×\t架空十七子', '陣営\t○\t架空十七子');
  const { event, unparsed } = parse(raw, TARGET);
  assert.equal(cards(event).length, 6);
  assert.ok(unparsed.some((u) => u.includes('複数の陣営')));
});

// 節が無い＝DOM の読み出しに失敗した。陣営を推測して作らない。
test('結果ページで対戦カードの節が無ければ取りこぼしにする', () => {
  const raw = RAW.slice(0, RAW.indexOf('=== pw-elni'));
  const { event, unparsed } = parse(raw, TARGET);
  assert.deepEqual(event.matches, []);
  assert.equal(unparsed.length, 1);
  assert.equal(event.date, '2026-09-06', '節が無くても日時・会場は取れる');
});

test('結果ページで対戦カードが 0 件なら取りこぼしにする', () => {
  const raw = RAW.slice(0, RAW.indexOf('=== pw-elni') + '=== pw-elni: 対戦カード（DOM から） ===\n'.length);
  const { unparsed } = parse(raw, TARGET);
  assert.equal(unparsed.length, 1);
});

// ---- 開催前 ----------------------------------------------------------------

const SCHED = fixture('schedule-sample.txt');
const SCHED_TARGET = { id: '910', url: 'https://example.test/schedule/910/', kind: 'schedule' };

test('開催前: 日時・会場・時刻を取り、観衆は null', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.equal(event.eventId, 'noah-20261210-0');
  assert.equal(event.name, 'サンプル大会 in 倉吉');
  assert.equal(event.venueName, '鳥取・サンプル体育文化会館');
  assert.equal(event.doorsOpen, '17:30');
  assert.equal(event.bellTime, '18:30');
  assert.equal(event.attendance, null);
});

test('開催前: カードは結果なしの暫定として取る', () => {
  const { event, unparsed } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(cards(event).map((m) => [m.order, m.result]), [[1, null], [2, null]]);
  assert.equal(cards(event)[0].titleName, 'サンプル選手権試合');
  assert.deepEqual(cards(event)[0].sides.map((s) => s.names), [['架空一子'], ['架空二子']]);
  assert.equal(cards(event)[1].timeLimitMinutes, null, '「時間無制限」は制限時間ではない');
  assert.equal(cards(event)[1].titleName, null);
  // 出演告知（女子プロレス）は開催前なら黙って飛ばす
  assert.deepEqual(unparsed, []);
});

// カード未発表の興行は日時・会場だけで公開してよい。取りこぼしではない。
test('開催前: カード未発表は試合ゼロで取りこぼしにしない', () => {
  const raw = fixture('schedule-empty-sample.txt');
  const { event, unparsed } = parse(raw, SCHED_TARGET);
  assert.equal(event.date, '2026-12-20');
  assert.deepEqual(event.matches, []);
  assert.deepEqual(unparsed, []);
});

// ---- 取得 ------------------------------------------------------------------

test('節の書式を往復できる', () => {
  const section = renderCardSection([
    { name: 'タッグマッチ', sides: [{ mark: '', names: ['甲', '乙'] }, { mark: '○', names: ['丙', '丁'] }], finish: ['5分00秒', '技'] },
  ]);
  assert.equal(section, [
    '=== pw-elni: 対戦カード（DOM から） ===',
    '試合\tタッグマッチ',
    '陣営\t-\t甲\t乙',
    '陣営\t○\t丙\t丁',
    '結果\t5分00秒',
    '結果\t技',
    '',
  ].join('\n'));
});

test('fetchRaw は本文の後ろに DOM の節を足す', async () => {
  const fetcher = {
    async fetchWithDom(url, fn) {
      assert.equal(typeof fn, 'function');
      return { text: '本文', data: [{ name: '試合', sides: [{ mark: '○', names: ['甲'] }, { mark: '×', names: ['乙'] }], finish: [] }] };
    },
  };
  const raw = await fetchRaw(fetcher, TARGET);
  assert.ok(raw.startsWith('本文\n\n=== pw-elni: 対戦カード（DOM から） ==='));
  assert.ok(raw.includes('陣営\t○\t甲'));
});

// 結果一覧（今年の全興行）と今後の一覧は別ページ。結果に出ている id は結果として
// 扱い、今後の一覧にだけある id を開催前にする。
test('一覧から結果と今後の興行を分ける', async () => {
  const pages = {
    'https://www.noah.co.jp/result/': [
      'https://www.noah.co.jp/schedule/913/', 'https://www.noah.co.jp/schedule/912/',
      'https://www.noah.co.jp/schedule/913/', 'https://www.noah.co.jp/news/8888/',
      'https://www.noah.co.jp/schedule/',
    ],
    'https://www.noah.co.jp/schedule/': [
      'https://www.noah.co.jp/schedule/910/', 'https://www.noah.co.jp/schedule/913/',
      'https://www.noah.co.jp/schedule/910/', 'https://eplus.jp/noah/',
    ],
  };
  const fetched = [];
  const fetcher = { async fetchLinks(url) { fetched.push(url); return pages[url]; } };
  const targets = await listTargets(fetcher);
  assert.deepEqual(targets, [
    { id: '913', url: 'https://www.noah.co.jp/schedule/913/', kind: 'result' },
    { id: '912', url: 'https://www.noah.co.jp/schedule/912/', kind: 'result' },
    { id: '910', url: 'https://www.noah.co.jp/schedule/910/', kind: 'schedule' },
  ]);
  // 一覧は 1 回ずつしか叩かない
  assert.equal(fetched.length, 2);
});

// 「with タダスケ」はセコンド。DOM では出場者と同じ要素に並ぶが、試合の出場者ではない
// （DDT の「with …」ラベルと同じ扱い）。混ぜるとシングルが 2 対 1 名にならず検証に落ちる。
test('セコンド（with …）は出場者に数えない', () => {
  const raw = RAW.replace('陣営\t×\t架空二一子', '陣営\t×\t架空二一子\twith 架空セコンド');
  assert.notEqual(raw, RAW);
  const { event } = parse(raw, TARGET);
  const m = cards(event).find((c) => c.sides.some((s) => s.names.includes('架空二一子')));
  assert.deepEqual(m.sides[1].names, ['架空二一子']);
});
