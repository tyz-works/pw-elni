import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parse, listTargets, PROMOTION } from './njpw.mjs';

const RAW = readFileSync(new URL('../__fixtures__/njpw/result-sample.txt', import.meta.url), 'utf8');
const TARGET = { id: '642541', url: 'https://example.test/tournament/result/642541', kind: 'result' };

test('団体 slug', () => {
  assert.equal(PROMOTION, 'njpw');
});

// ヘッダは構造化されている。ここを LLM に渡す必要はない。
test('日時・会場・観衆を決定論的に取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.name, 'サンプル大会2026');
  assert.equal(event.date, '2026-08-16');
  assert.equal(event.eventId, 'njpw-20260816-0');
  assert.equal(event.venueName, '東京・サンプルホール');
  assert.equal(event.attendance, 7260);
});

test('開場・開始時刻を取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.doorsOpen, '13:30');
  assert.equal(event.bellTime, '15:00');
});

// 試合は記事本文にしか無い。決定論的には組み立てられないので LLM に回す。
test('試合は組み立てず、記事本文を取りこぼしとして返す', () => {
  const { event, unparsed } = parse(RAW, TARGET);
  assert.deepEqual(event.matches, []);
  assert.equal(unparsed.length, 1);
  assert.match(unparsed[0], /第1試合は架空三郎/);
  assert.match(unparsed[0], /第2試合は架空太郎/);
});

// ナビ・フッタ・有料導線は試合の記述ではない。LLM に渡す量を減らす。
test('ナビとフッタと有料導線を渡さない', () => {
  const { unparsed } = parse(RAW, TARGET);
  assert.ok(!unparsed[0].includes('スケジュール/チケット'), 'ナビが入っている');
  assert.ok(!unparsed[0].includes('Copyright'), 'フッタが入っている');
  assert.ok(!unparsed[0].includes('プレミアム入会'), '有料導線が入っている');
});

test('本文が無ければ取りこぼしも出さない', () => {
  const { event, unparsed } = parse('日時\n2026年08月16日 (日)\n会場\n東京・サンプルホール\n', TARGET);
  assert.equal(event.date, '2026-08-16');
  assert.deepEqual(unparsed, []);
});

// RESULT セクションには構造化された対戦カードがある。ここは LLM に
// 渡さず決定論的に取る。渡す量が減り、LLM の出力を検算する材料にもなる。
test('カードから試合順・制限時間・選手名・時間・決まり手を取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.cardMatches.length, 2);
  assert.deepEqual(event.cardMatches[0], {
    order: 1,
    segment: 'card',
    timeLimitMinutes: 20,
    subtitle: null,
    names: ['架空三郎', '架空四郎', '架空五郎', '架空六郎'],
    durationSeconds: 330,
    finishText: 'サンプルドライバー→体固め',
  });
});

test('星取の行を選手名にしない', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(event.cardMatches[1].names, ['架空太郎', '架空次郎']);
});

test('王座戦の副題を拾う', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.cardMatches[1].subtitle, '『サンプル王座』選手権試合');
  assert.equal(event.cardMatches[0].subtitle, null);
});

// セレモニーなど試合でない項目も「試合詳細を見る」で終わる。
test('見出しが第N試合でないブロックはカードに数えない', () => {
  const { event } = parse(RAW, TARGET);
  assert.ok(!event.cardMatches.some((m) => m.names.includes('架空七郎')));
});

// LLM には陣営分けと勝敗だけを任せる。判断材料としてカードも渡す。
test('LLM に渡す断片にカードと記事本文の両方を入れる', () => {
  const { unparsed } = parse(RAW, TARGET);
  assert.equal(unparsed.length, 1);
  assert.match(unparsed[0], /第1試合は架空三郎/, '記事本文が入っていない');
  assert.match(unparsed[0], /5分30秒/, 'カードが入っていない');
});

// 引き分け後の延長戦は「第7試合（延長戦）」として同じ番号で載る。
// どちらも本物の試合だが、order が重複すると検証器に落とされる。
test('試合順が重複したら次の空き番号を使う', () => {
  const raw = RAW.replace(
    '会社概要',
    [
      '第2試合 60分1本勝負（延長戦）',
      '',
      '架空太郎',
      '',
      '架空次郎',
      '',
      '0分18秒 サンプルスープレックスホールド',
      '',
      '試合詳細を見る',
      '',
      '会社概要',
    ].join('\n'),
  );
  const { event } = parse(raw, TARGET);
  assert.deepEqual(event.cardMatches.map((m) => m.order), [1, 2, 3]);
  assert.equal(event.cardMatches[2].durationSeconds, 18);
});

// 結果ページのカードも前座を「第0試合」と書く。開催前カードと同じく
// dark に振らないと order=0 でスキーマに落ち、興行ごと書けなくなる。
test('結果のカードでも第0試合はダークマッチとして扱う', () => {
  const raw = RAW.replace('第1試合 20分1本勝負', '第0試合 20分1本勝負');
  const { event } = parse(raw, TARGET);
  assert.deepEqual(
    event.cardMatches.map((m) => `${m.segment}:${m.order}`),
    ['dark:1', 'card:2'],
  );
});

// --- スケジュール（今後の興行）---
// 対戦カードのページを使う。/schedule は 1 ページに複数興行が並ぶので、
// 「1 スナップショット = 1 興行」の契約に乗らない。

const SCHED = readFileSync(new URL('../__fixtures__/njpw/schedule-sample.txt', import.meta.url), 'utf8');
const SCHED_TARGET = { id: 'card-1', url: 'https://example.test/tournament/card/1', kind: 'schedule' };

test('スケジュールから日時・会場・シリーズ名を取る', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.equal(event.eventId, 'njpw-20260905-0');
  assert.equal(event.name, 'サンプルシリーズ2026');
  assert.equal(event.date, '2026-09-05');
  assert.equal(event.venueName, '栃木・サンプルアリーナ');
  assert.equal(event.doorsOpen, '15:00');
  assert.equal(event.bellTime, '16:00');
});

// 陣営は innerText には出ない（名前が平坦に並ぶだけ）。DOM では 2 カラムに
// 分かれているので、fetchRaw がそこだけ構造を読み出して本文の後ろに足す。
// ここから先はテキストの解析で完結する。
test('開催前のカードから陣営を取る', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches.map((m) => `${m.segment}:${m.order}`), ['card:1', 'card:2', 'card:3']);
  assert.deepEqual(event.matches[0].sides, [
    { names: ['架空 十三郎'], teamName: null },
    { names: ['架空 十四郎'], teamName: null },
  ]);
  assert.deepEqual(event.matches[1].sides, [
    { names: ['架空 十五郎', '架空 十六郎'], teamName: null },
    { names: ['架空 十七郎', '架空 十八郎'], teamName: null },
  ]);
});

// 見出しの番号をそのまま order にする。取りこぼした試合があっても
// 以降の番号が繰り上がらない。
test('公式の試合番号と制限時間を使う', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches.map((m) => m.timeLimitMinutes), [15, 20, null]);
  assert.deepEqual(event.matches.map((m) => m.matchType), ['singles', 'tag', 'multi-man']);
});

test('開催前なので結果は無い', () => {
  const { event, unparsed } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches.map((m) => m.result), [null, null, null]);
  assert.deepEqual(event.matches.map((m) => m.confirmed), [true, true, true]);
  assert.deepEqual(event.cardMatches, [], 'LLM の検算材料としては渡さない');
  assert.ok(!unparsed.some((u) => /第[123]試合/.test(u)), '割れた試合は取りこぼしにしない');
});

// 新日本は前座に「第0試合」を使う。スキーマの order は 1 以上なので
// そのままでは書けない。番号の外の試合として dark に振る（DDT と同じ扱い）。
test('第0試合はダークマッチとして扱う', () => {
  const raw = SCHED.replaceAll('第1試合 15分1本勝負', '第0試合 15分1本勝負');
  const { event } = parse(raw, SCHED_TARGET);
  const first = event.matches[0];
  assert.equal(first.segment, 'dark');
  assert.equal(first.order, 1, 'order は 1 以上でなければスキーマに落ちる');
});

// 選手ページのリンクが無い選手（若手など）がいると陣営に割れない。
// 黙って消すと発表済みの試合が消えたことに気付けないので取りこぼしに上げる。
test('陣営に割れなかった試合は取りこぼしとして報告する', () => {
  const { event, unparsed } = parse(SCHED, SCHED_TARGET);
  assert.ok(!event.matches.some((m) => m.order === 4), '割れなかった試合を書かない');
  assert.equal(unparsed.length, 1);
  assert.ok(unparsed[0].includes('第4試合'), `見出しごと報告する: ${unparsed[0]}`);
  assert.ok(unparsed[0].includes('架空 二十二郎'), '中身も報告する');
});

// 構造の節が無い＝DOM の読み出しに失敗した回。推測で陣営を作らない。
test('構造の節が無ければ試合を書かない', () => {
  const raw = SCHED.split('=== pw-elni: 対戦カード（DOM から） ===')[0];
  const { event } = parse(raw, SCHED_TARGET);
  assert.deepEqual(event.matches, []);
});

test('観衆は開催前には無いので null', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.equal(event.attendance, null);
});

// 環境変数を一時的に差し替えて fn を実行する（他のテストに漏らさない）。
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

function njpwFetcher(seen) {
  const links = {
    'https://www.njpw.co.jp/result': ['https://www.njpw.co.jp/tournament/result/100'],
    'https://www.njpw.co.jp/result?page=2': ['https://www.njpw.co.jp/tournament/result/99', 'https://www.njpw.co.jp/tournament/result/100'],
    'https://www.njpw.co.jp/result?page=3': ['https://www.njpw.co.jp/tournament/result/98'],
    'https://www.njpw.co.jp/schedule': ['https://www.njpw.co.jp/tournament/card/200'],
  };
  return { fetchLinks: async (url) => { seen.push(url); return links[url] ?? []; } };
}

test('listTargets: 既定は結果一覧の 1 ページ目だけ', async () => {
  const seen = [];
  const targets = await withEnv({ NJPW_RESULT_PAGES: '' }, () => listTargets(njpwFetcher(seen)));
  assert.deepEqual(seen, ['https://www.njpw.co.jp/result', 'https://www.njpw.co.jp/schedule']);
  assert.deepEqual(targets.map((t) => t.id), ['100', 'card-200']);
});

test('listTargets: NJPW_RESULT_PAGES で ?page=N へ遡る（重複は 1 件）', async () => {
  const seen = [];
  const targets = await withEnv({ NJPW_RESULT_PAGES: '3' }, () => listTargets(njpwFetcher(seen)));
  assert.deepEqual(seen.slice(0, 3), [
    'https://www.njpw.co.jp/result', 'https://www.njpw.co.jp/result?page=2', 'https://www.njpw.co.jp/result?page=3',
  ]);
  assert.deepEqual(targets.map((t) => t.id), ['100', '99', '98', 'card-200']);
});

// --- カードの names に選手名以外を混ぜない ---
// 公式カードは選手名の前に試合名・ルール名の段落を置くことがあり、
// 後ろには決まり手や ※ の注記が付く。これが names に混ざると、LLM の（正しい）
// 選手名の集合と一致せず、検算で試合ごと落ちていた。
const withBlocks = (blocks) => RAW.replace('会社概要', `${blocks.join('\n\n')}\n\n会社概要`);
const cardOf = (blocks, order) => parse(withBlocks(blocks), TARGET).event.cardMatches.find((m) => m.order === order);

test('選手名の前の試合名の段落を names に入れない', () => {
  const m = cardOf([
    '第3試合 20分1本勝負\n\nRelevos Increibles\n\n架空一郎\n架空二郎\n架空三郎\n架空四郎\n6分02秒 脇固め\n\n試合詳細を見る',
  ], 3);
  assert.deepEqual(m.names, ['架空一郎', '架空二郎', '架空三郎', '架空四郎']);
});

test('王座戦の名前・＜王者＞ラベル・※の注記を names に入れない', () => {
  const m = cardOf([
    '第3試合\n\nIWGP女子選手権\n\n＜第6代チャンピオン＞\n架空一郎\n※6度目の防衛戦\n＜チャレンジャー＞\n架空二郎\n朱世界→片エビ固め\n※架空一郎が防衛に成功。\n試合詳細を見る',
  ], 3);
  assert.deepEqual(m.names, ['架空一郎', '架空二郎']);
  assert.equal(m.finishText, '朱世界→片エビ固め');
});

test('時間の無い試合の決まり手（→ を含む行）を names に入れない', () => {
  const m = cardOf([
    '第3試合\n\n6人タッグマッチ\n\n架空一郎\n架空二郎\n架空三郎\n架空四郎\n架空五郎\n架空六郎\n旋回式トペ→エビ固め\n試合詳細を見る',
  ], 3);
  assert.equal(m.names.length, 6);
  assert.equal(m.finishText, '旋回式トペ→エビ固め');
  assert.equal(m.durationSeconds, null);
});

test('時間の無いシングルの末尾の決まり手を names に入れない（人数が試合名から決まるとき）', () => {
  const m = cardOf([
    '第3試合\n\nシングルマッチ CMLL vs NJPW\n\n架空一郎\n架空二郎\nドラゴンスリーパー\n試合詳細を見る',
  ], 3);
  assert.deepEqual(m.names, ['架空一郎', '架空二郎']);
  assert.equal(m.finishText, 'ドラゴンスリーパー');
});

test('王座戦の末尾の決まり手（陣営の人数を超える行）を names に入れない', () => {
  const m = cardOf([
    '第3試合\n\nCMLL世界へビー級選手権\n\n＜チャンピオン＞\n架空一郎\n＜チャレンジャー＞\n架空二郎\nヨーロピアンクラッチ\n※架空二郎が新チャンピオンとなる。\n試合詳細を見る',
  ], 3);
  assert.deepEqual(m.names, ['架空一郎', '架空二郎']);
});

test('分が丸数字（⒑）の時間を読む', () => {
  const m = cardOf([
    '第3試合 20分1本勝負\n\n架空一郎\n架空二郎\n⒑分59秒 龍魂ブラスター→片エビ固め\n試合詳細を見る',
  ], 3);
  assert.deepEqual(m.names, ['架空一郎', '架空二郎']);
  assert.equal(m.durationSeconds, 659);
  assert.equal(m.finishText, '龍魂ブラスター→片エビ固め');
});

test('名前が 1 行ずつ空行で区切られたカードでは先頭の名前を落とさない', () => {
  const m = cardOf([
    '第3試合 20分1本勝負\n\n架空一郎\n\n架空二郎\n\n5分00秒 サンプル→体固め\n\n試合詳細を見る',
  ], 3);
  assert.deepEqual(m.names, ['架空一郎', '架空二郎']);
});
