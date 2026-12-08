import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { parse, listTargets, PROMOTION } from './stardom.mjs';

const RAW = readFileSync(new URL('../__fixtures__/stardom/result-sample.txt', import.meta.url), 'utf8');
const TARGET = { id: 'sample', url: 'https://example.test/event/sample/', kind: 'result' };

test('団体 slug', () => {
  assert.equal(PROMOTION, 'stardom');
});

test('興行の見出しを取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.name, 'サンプル大会2026 in KORAKUEN');
  assert.equal(event.date, '2026-08-18');
  assert.equal(event.eventId, 'stardom-20260818-0');
  assert.equal(event.venueName, '東京・サンプルホール');
  assert.equal(event.officialUrl, TARGET.url);
});

// 公式は観衆を「1610人　超満員札止め」と注記つきで書く。数字だけを採る。
test('観衆を数字として取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.attendance, 1610);
});

test('試合を 4 つ取り order を振る', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(event.matches.map((m) => m.order), [1, 2, 3, 4]);
});

test('陣営を VS で割り、試合名を選手にしない', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(event.matches[0].sides, [
    { names: ['架空はな', '架空ゆき'], teamName: null },
    { names: ['架空そら', '架空うみ'], teamName: null },
  ]);
});

// 【王者】【挑戦者】やトーナメントの枠説明は選手名ではない。
test('角括弧のラベルと枠の説明を選手名にしない', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(event.matches[1].sides, [
    { names: ['架空きど'], teamName: null },
    { names: ['架空すず'], teamName: null },
  ]);
  assert.deepEqual(event.matches[2].sides[1].names, ['架空りな']);
});

test('勝者・時間・決まり手を取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.deepEqual(event.matches[0].result, {
    winnerSideIndex: 0, decision: 'pinfall', finishText: 'サンプルスープレックスホールド', durationSeconds: 570,
  });
  assert.equal(event.matches[1].result.winnerSideIndex, 1);
  assert.equal(event.matches[1].result.durationSeconds, 838);
});

test('選手権試合から王座名を取る', () => {
  const { event } = parse(RAW, TARGET);
  assert.equal(event.matches[1].titleName, 'サンプル王座選手権試合');
  assert.equal(event.matches[0].titleName, null);
});

test('フィクスチャでは取りこぼしが出ない', () => {
  const { unparsed } = parse(RAW, TARGET);
  assert.deepEqual(unparsed, []);
});

// 時間切れ引き分けは時間が「15分」と秒なしで書かれる。
test('時間切れ引き分けを取る', () => {
  const { event } = parse(RAW, TARGET);
  const m = event.matches[3];
  assert.equal(m.result.durationSeconds, 900);
  assert.equal(m.result.decision, 'time-limit-draw');
  assert.equal(m.result.winnerSideIndex, null);
  assert.deepEqual(m.sides.map((s) => s.names), [['架空はな'], ['架空すず']]);
});

// 星取表の行は決まり手の後に来る。選手名として拾ってはいけない。
test('星取表の行を選手名にしない', () => {
  const { event } = parse(RAW, TARGET);
  const names = event.matches.flatMap((m) => m.sides.flatMap((s) => s.names));
  assert.ok(!names.some((n) => n.includes('勝')), `星取表が混ざっている: ${names}`);
});

// --- スケジュール（今後の興行）---
// 開催前と開催後で URL が同じ（/event/{slug}/）。結果一覧に出ていない
// ものだけを schedule として扱う。

const SCHED = readFileSync(new URL('../__fixtures__/stardom/schedule-sample.txt', import.meta.url), 'utf8');
const SCHED_TARGET = { id: '20260906_korakuen', url: 'https://example.test/event/20260906_korakuen/', kind: 'schedule' };

test('スケジュールから日時・会場・大会名を取る', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.equal(event.eventId, 'stardom-20260906-0');
  assert.equal(event.name, 'サンプル大会 2026 Sep.');
  assert.equal(event.date, '2026-09-06');
  assert.equal(event.venueName, '東京・サンプルホール');
});

// 開場・開始はスターダムのページには無い。推測で埋めない。
test('時刻は取れないので null', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.equal(event.doorsOpen, null);
  assert.equal(event.bellTime, null);
});

// 開催前のカードは暫定。公式が差し替えたら丸ごと入れ替わる前提で、
// ページに載っている順に番号を振る（結果が入る時点で全部置き換わる）。
test('開催前のカードを載っている順に取る', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches.map((m) => `${m.segment}:${m.order}`), ['card:1', 'card:2', 'card:3']);
  assert.deepEqual(event.matches.map((m) => m.matchType), ['singles', 'singles', 'tag']);
});

test('VS で陣営を分ける', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches[0].sides, [
    { names: ['架空十三子'], teamName: null },
    { names: ['架空十四子'], teamName: null },
  ]);
  assert.deepEqual(event.matches[2].sides, [
    { names: ['架空十七子', '架空十八子'], teamName: null },
    { names: ['架空十九子', '架空二十子'], teamName: null },
  ]);
});

// ≪王者≫ ≪王者組≫ は落とす。実データでは「挑戦者組」だけ ≪≫ が付いて
// おらず、括弧の有無が揺れている。
test('王者・挑戦者のラベルは括弧の有無に関わらず落とす', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  const names = event.matches.flatMap((m) => m.sides.flatMap((s) => s.names));
  assert.ok(!names.some((n) => n.includes('王者')), `ラベルが選手名になっている: ${names}`);
  assert.ok(!names.some((n) => n.includes('挑戦者')), `ラベルが選手名になっている: ${names}`);
});

test('選手権試合の見出しを titleName にする', () => {
  const { event } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches.map((m) => m.titleName), [
    null, 'サンプル選手権試合', 'サンプル・タッグ選手権試合',
  ]);
});

// 開催前なので勝敗は無い。confirmed はカードが公式発表済みという意味。
test('結果は null、カードは発表済みとして扱う', () => {
  const { event, unparsed } = parse(SCHED, SCHED_TARGET);
  assert.deepEqual(event.matches.map((m) => m.result), [null, null, null]);
  assert.deepEqual(event.matches.map((m) => m.confirmed), [true, true, true]);
  assert.deepEqual(unparsed, [], 'カードは取りこぼしではない');
});

// listTargets は「結果一覧との突き合わせ」「月送り」「過去の切り捨て」が
// 重なる場所なので、取得をスタブして振る舞いを固定する。
function stubFetcher(byUrl) {
  return { fetchLinks: async (url) => byUrl[url] ?? [] };
}

test('結果に出ている興行は result、出ていない未来の興行は schedule', async () => {
  const f = stubFetcher({
    'https://wwr-stardom.com/results/': ['https://wwr-stardom.com/event/20260823_ryogoku/'],
    'https://wwr-stardom.com/schedule/?ym=202609': [
      'https://wwr-stardom.com/event/20260823_ryogoku/',   // 結果に出ている
      'https://wwr-stardom.com/event/20260906_korakuen/',  // 未来
    ],
  });
  const targets = await listTargets(f, '2026-09-01');
  assert.deepEqual(targets.map((t) => `${t.kind}:${t.id}`), [
    'result:20260823_ryogoku',
    'schedule:20260906_korakuen',
  ]);
});

// 結果一覧の 1 ページ目から溢れた古い興行を毎日取りに行かないこと。
test('スケジュールに残っている過去の興行は取りに行かない', async () => {
  const f = stubFetcher({
    'https://wwr-stardom.com/results/': [],
    'https://wwr-stardom.com/schedule/?ym=202609': [
      'https://wwr-stardom.com/event/20260726_joetsu/',
      'https://wwr-stardom.com/event/20260906_korakuen/',
    ],
  });
  const targets = await listTargets(f, '2026-09-01');
  assert.deepEqual(targets.map((t) => t.id), ['20260906_korakuen']);
});

// 一括収集。結果一覧は直近しか返さないので、月で引いた過去の興行は result にする。
test('since 指定: 過去の月まで引き、since 以降の過去の興行は result、since より前は落とす', async () => {
  const seen = [];
  const f = {
    fetchLinks: async (url) => {
      seen.push(url);
      if (url.endsWith('/results/')) return ['https://wwr-stardom.com/event/20260310_x/'];
      if (url.endsWith('ym=202512')) return ['https://wwr-stardom.com/event/20251230_oz/'];
      if (url.endsWith('ym=202601')) return [
        'https://wwr-stardom.com/event/20251229_ryogoku/',  // since より前
        'https://wwr-stardom.com/event/20260101_wave/',
        'https://wwr-stardom.com/event/20260310_x/',        // 結果一覧にもある
      ];
      if (url.endsWith('ym=202603')) return ['https://wwr-stardom.com/event/20260310_x/', 'https://wwr-stardom.com/event/20260320_y/'];
      return [];
    },
  };
  const targets = await listTargets(f, '2026-03-15', '2026-01-01');
  assert.deepEqual(targets.map((t) => `${t.kind}:${t.id}`), [
    'result:20260310_x',
    'result:20260101_wave',
    'schedule:20260320_y',
  ]);
  // since の月 (202601) から今日の月 + 2 か月先 (202605) まで
  assert.ok(seen.includes('https://wwr-stardom.com/schedule/?ym=202601'));
  assert.ok(seen.includes('https://wwr-stardom.com/schedule/?ym=202605'));
  assert.ok(!seen.includes('https://wwr-stardom.com/schedule/?ym=202512'));
});

// 日付で始まらない slug は判断できない。黙って落とさない。
test('日付で始まらない slug は落とさない', async () => {
  const f = stubFetcher({
    'https://wwr-stardom.com/results/': [],
    'https://wwr-stardom.com/schedule/?ym=202609': ['https://wwr-stardom.com/event/special-event/'],
  });
  const targets = await listTargets(f, '2026-09-01');
  assert.deepEqual(targets.map((t) => t.id), ['special-event']);
});

// ---- 実データで崩れた形（inline の最小スナップショット） ----

const HEADER = `TOP サンプル
サンプル大会
日時
2026年11月22日（日）
会場
福島・サンプルホール
チケット詳細はこちら`;
const raw = (body) => `${HEADER}\n${body}\n試合レポートを見る\nPREV\n`;
const T = { id: 'x', url: 'https://example.test/event/x/', kind: 'result' };

// 王座戦の陣営ラベル「≪王者≫」「≪挑戦者≫」を選手名にすると、解決できない
// null が陣営に混ざる（実データでは [null, "mizumori"] になり singles が tag に化けた）。
test('≪王者≫≪挑戦者≫のラベルを選手名にしない', () => {
  const { event } = parse(raw(`サンプル選手権試合
≪王者≫
架空きど
WIN

VS

≪挑戦者≫
架空すず
LOSE

13分43秒

架空きど：サンプル脚殺→片エビ固め`), T);
  assert.deepEqual(event.matches[0].sides.map((s) => s.names), [['架空きど'], ['架空すず']]);
});

// 結果ページの冒頭には大会の総括が並ぶ。第 1 ブロックの先頭に付くので、
// 選手名として拾うと unresolved が 1 興行で 9 件出ていた。
test('第 1 ブロックの手前の本文を選手名にしない', () => {
  const { event } = parse(raw(`スターダムは11月22日、福島で「サンプル大会」を開催した。全6試合が行われ、架空はなが勝利した。

第1試合は、架空はな＆架空ゆきと架空そら＆架空うみのタッグマッチ。

「残り2週間、楽しみにしていてください」

タッグマッチ
架空はな
WIN
架空ゆき

VS

架空そら
LOSE
架空うみ

10分15秒

架空はな：サンプルボム`), T);
  assert.equal(event.matches.length, 1);
  assert.deepEqual(event.matches[0].sides.map((s) => s.names), [['架空はな', '架空ゆき'], ['架空そら', '架空うみ']]);
  assert.equal(event.matches[0].result.decision, 'unknown');
});

// リーグ戦の時間切れ引き分けは「15分」の次の行が星取。決まり手にすると
// decision が unknown のまま勝者なしで検証器に落ち、興行ごと反映されなかった。
test('時間切れ引き分けは星取の行を決まり手にせず time-limit-draw', () => {
  const { event } = parse(raw(`ブルーゴッデス公式戦
架空はな
DRAW
架空ゆき

VS

架空そら
DRAW
架空うみ

15分

GORI N' ROSES（3勝2敗1分＝7点）
チーム教室（2勝4敗1分＝5点）`), T);
  assert.deepEqual(event.matches[0].result, {
    winnerSideIndex: null, decision: 'time-limit-draw', finishText: null, durationSeconds: 900,
  });
});

test('秒つきの DRAW は draw', () => {
  const { event } = parse(raw(`公式戦
架空はな
DRAW

VS

架空そら
DRAW

14分59秒

架空はな：両者ダウン`), T);
  assert.equal(event.matches[0].result.decision, 'draw');
});

test('関節技は submission、TKO→フォールは pinfall', () => {
  const { event } = parse(raw(`シングルマッチ
架空はな
WIN

VS

架空そら
LOSE

10分46秒

架空はな：腕ひしぎ逆十字固め
試合レポートを見る
タッグマッチ
架空はな
WIN
架空ゆき

VS

架空そら
LOSE
架空うみ

13分32秒

架空はな：TKO→片エビ固め`), T);
  assert.deepEqual(event.matches.map((m) => m.result.decision), ['submission', 'pinfall']);
});

const fixture = (name) => readFileSync(new URL(`../__fixtures__/stardom/${name}`, import.meta.url), 'utf8');

// 開催前のページには「日時」ではなく「日程」と書かれるものがある（一括収集で
// 145 件が大会名を取れず落ちた）。大会名はそのラベルの手前の見出し。
test('「日程」ラベルのページでも大会名を取る', () => {
  const { event } = parse(fixture('nichitei-sample.txt'), { id: '270228_osaka', url: 'https://example.test/event/270228_osaka/', kind: 'schedule' });
  assert.equal(event.name, 'STARDOM in OSAKA 2027 Feb.');
  assert.equal(event.date, '2027-02-28');
  assert.equal(event.venueName, '大阪・ATCホール');
});

// 公式が 2 名（2 陣営）に WIN を付ける試合は単一の勝者にしない。
test('複数の陣営に WIN が付く試合は result null にして notes に公式の表示を残す', () => {
  const { event } = parse(fixture('double-win-sample.txt'), TARGET);
  const m = event.matches[1];
  assert.equal(m.sides.length, 3);
  assert.equal(m.result, null);
  assert.match(m.notes, /5分37秒/);
  assert.match(m.notes, /月山和香/);
  assert.match(m.notes, /儛島エマ/);
  assert.match(m.notes, /ダブル首固め/);
  assert.match(m.notes, /2名/);
  // 隣の試合は影響を受けない
  assert.equal(event.matches[0].result.winnerSideIndex, 0);
});

// 時間の記載が無い試合は次の試合の時間を拾わず、時間 null で 1 試合として取る。
test('時間の記載が無い試合は durationSeconds null で、次の試合の時間を拾わない', () => {
  const { event, unparsed } = parse(fixture('no-time-sample.txt'), TARGET);
  assert.equal(unparsed.length, 0);
  assert.deepEqual(event.matches.map((m) => m.order), [1, 2]);
  const [goddess, wonder] = event.matches;
  assert.equal(goddess.titleName, 'ゴッデス・オブ・スターダム選手権試合');
  assert.deepEqual(goddess.sides.map((s) => s.names), [['ＡＺＭ', '天咲光由'], ['渡辺桃', '上谷沙弥']]);
  assert.equal(goddess.result.winnerSideIndex, 0);
  assert.equal(goddess.result.durationSeconds, null);
  assert.equal(goddess.result.finishText, 'ヌメロ・ウノ');
  assert.equal(wonder.titleName, 'ワンダー・オブ・スターダム選手権試合');
  assert.equal(wonder.result.durationSeconds, 1012);
});

// 秒だけの試合（「11秒」「7秒」）。時間として読み、選手名に混ぜない。
test('秒だけの試合時間を durationSeconds にし、選手名に入れない', () => {
  for (const [text, sec] of [['11秒', 11], ['7秒', 7], ['1分', 60], ['16分52秒', 1012]]) {
    const raw = fixture('no-time-sample.txt').replace('16分52秒', text);
    const { event, unparsed } = parse(raw, TARGET);
    assert.equal(unparsed.length, 0, text);
    const wonder = event.matches[1];
    assert.equal(wonder.result.durationSeconds, sec, text);
    const names = event.matches.flatMap((m) => m.sides.flatMap((s) => s.names));
    assert.ok(!names.some((n) => /[0-9０-９]+(秒|分)/.test(n)), `時間が選手名に混ざっている: ${names}`);
    assert.deepEqual(wonder.sides.map((s) => s.names), [['羽南'], ['壮麗亜美']], text);
  }
});

// 公式に勝敗・時間・決まり手のどれも載っていない試合（stardom-20260221 第6試合）。
test('結果が何も載っていない試合は result null（decision unknown の結果を作らない）', () => {
  const raw = fixture('no-time-sample.txt').replace('16分52秒\n\n羽南：リストクラッチ式バックドロップホールド', '').replace('WIN\n\nVS\n\n≪挑戦者≫', 'VS\n\n≪挑戦者≫').replace('LOSE\n\n', '');
  const { event, unparsed } = parse(raw, TARGET);
  assert.equal(unparsed.length, 0);
  const wonder = event.matches[1];
  assert.equal(wonder.result, null);
  assert.deepEqual(wonder.sides.map((s) => s.names), [['羽南'], ['壮麗亜美']]);
});

test('日時・日程のラベルが無いページは、公式のパンくずから大会名を取る', () => {
  const raw = fixture('nichitei-sample.txt').replace('日程\n', '');
  const { event } = parse(raw, { id: 'x', url: 'https://example.test/event/x/', kind: 'schedule' });
  assert.equal(event.name, 'STARDOM in OSAKA 2027 Feb.');
});

// 【他団体参戦】【他団体】【他団体出場】【海外遠征】【JTO】の見出しは、スターダムの興行
// としてではなく「他団体参戦」の印を付けて置く（試合は載らない）。
test('【他団体参戦】のページは externalEvent: true の興行として返す（試合は無い）', () => {
  const { event, unparsed } = parse(fixture('other-promotion-sample.txt'), TARGET);
  assert.equal(event.name, '【他団体参戦】WRESTLE KINGDOM 20 in 東京ドーム');
  assert.equal(event.externalEvent, true);
  assert.equal(event.date, '2026-01-04');
  assert.equal(event.venueName, '東京ドーム');
  assert.deepEqual(event.matches, []);
  assert.equal(unparsed.length, 0);
});

test('【JTO】【他団体】【他団体出場】【海外遠征】も他団体参戦の印を付ける', () => {
  for (const tag of ['JTO', '他団体', '他団体出場', '海外遠征', '他団体参戦']) {
    const raw = fixture('other-promotion-sample.txt').replaceAll('【他団体参戦】', `【${tag}】`);
    assert.equal(parse(raw, TARGET).event.externalEvent, true, tag);
  }
});

test('印の無い興行には externalEvent を付けない', () => {
  assert.equal(parse(RAW, TARGET).event.externalEvent, undefined);
});

// 記者会見・ファンミーティング・撮影会など、試合の無い結果ページは興行として入れない。
test('試合の無い結果ページ（印も無い）は興行として返さず、理由を返す', () => {
  const r = parse(fixture('no-match-sample.txt'), TARGET);
  assert.equal(r.event, null);
  assert.equal(r.skipped, 'no-matches');
});

// 開催前の興行は日時・会場だけで公開してよい（CLAUDE.md）。
test('試合の無い開催前ページは今までどおり興行として返す', () => {
  const r = parse(fixture('no-match-sample.txt'), { ...TARGET, kind: 'schedule' });
  assert.equal(r.event.name, 'STARDOM Fan Meeting 2026 in HAMAMATSU');
  assert.equal(r.skipped, undefined);
});

// 1 ブロックに「短い決着 + 再試合」が続く形（stardom-20260220 第2試合）。
// 最初の時間だけ読んで再試合を捨てると、勝敗が逆の試合が黙って消える。
test('1 ブロックの再試合を捨てず、後ろを次の order の試合にする（見出しの前に本文がある形）', () => {
  const { event, unparsed } = parse(fixture('rematch-sample.txt'), TARGET);
  assert.equal(unparsed.length, 0);
  assert.deepEqual(event.matches.map((m) => m.order), [1, 2, 3]);
  const [first, again, tag] = event.matches;
  assert.equal(first.result.durationSeconds, 7);
  assert.equal(again.result.durationSeconds, 231);
  assert.equal(again.result.winnerSideIndex, 1);
  assert.deepEqual(again.sides.map((s) => s.names), [['安納サオリ'], ['鹿島沙希']]);
  assert.equal(tag.sides[0].names[0], '山下りな');
});

test('再試合の見出しが ※ 注記の直後にある形（stardom-20260221 第5試合）も 2 試合にする', () => {
  const { event, unparsed } = parse(fixture('rematch-note-sample.txt'), TARGET);
  assert.equal(unparsed.length, 0);
  assert.equal(event.matches.length, 2);
  assert.equal(event.matches[0].result.durationSeconds, 7);
  assert.equal(event.matches[1].result.durationSeconds, 756);
  assert.equal(event.matches[1].result.winnerSideIndex, 1);
});

test('2 つ目の時間があるのに再試合を組めないブロックは unparsed に回す（黙って捨てない）', () => {
  const raw = fixture('rematch-sample.txt').replace('スペシャルシングルマッチ\n安納サオリ\nLOSE\n\nVS\n\n鹿島沙希\nWIN\n\n3分51秒', '再試合\n\n3分51秒');
  const { event, unparsed } = parse(raw, TARGET);
  assert.ok(unparsed.length >= 1);
  assert.ok(unparsed.some((u) => u.includes('3分51秒')));
  assert.equal(event.matches.filter((m) => m.result?.durationSeconds === 7).length, 1);
});
