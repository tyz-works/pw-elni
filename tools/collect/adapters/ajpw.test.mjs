import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parse, listTargets, PROMOTION, DOM_MARK, ARTICLE_MARK,
  eventName, extractReportLines, winnerFromReport, cleanName, reportKeyOf, newsPages, loadReports,
} from './ajpw.mjs';

const fixture = (name) => readFileSync(new URL(`../__fixtures__/ajpw/${name}`, import.meta.url), 'utf8');
const RESULT = fixture('result-sample.txt');
const SCHEDULE = fixture('schedule-sample.txt');
const RESULT_TARGET = { id: 'm13703', url: 'https://www.all-japan.co.jp/match/13703/', kind: 'result' };
const SCHEDULE_TARGET = { id: 'e14517', url: 'https://www.all-japan.co.jp/events/14517/', kind: 'schedule' };

test('団体 slug', () => {
  assert.equal(PROMOTION, 'ajpw');
});

test('結果ページの見出し・日時・会場・観衆', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  // 公式の見出しは「大会名 + 都道府県・会場」。会場は名前に含めない。
  assert.equal(event.name, '「世界最強タッグ決定リーグ戦2026」【優勝決定戦】');
  assert.equal(event.eventId, 'ajpw-20261206-0');
  assert.equal(event.date, '2026-12-06');
  assert.equal(event.doorsOpen, '10:30');
  assert.equal(event.bellTime, '11:30');
  assert.equal(event.venueName, '後楽園ホール');
  assert.equal(event.attendance, 1513);
  // 結果の出典は /match/、officialUrl は同じ id の /events/（スケジュール時と揃える）
  assert.equal(event.officialUrl, 'https://www.all-japan.co.jp/events/13703/');
});

test('陣営は DOM の左右から取る（innerText は平坦に並ぶだけ）', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  assert.deepEqual(event.matches[0].sides, [
    { names: ['斉藤ジュン', '斉藤レイ'], teamName: null },
    { names: ['鈴木秀樹', 'ティモシー・サッチャー'], teamName: null },
  ]);
  // 4 対 4
  assert.equal(event.matches[2].sides[0].names.length, 4);
  assert.equal(event.matches[2].sides[1].names.length, 4);
});

test('順位の注記（Aブロック1位）は選手名に入れない', () => {
  assert.equal(cleanName('斉藤ジュン（Aブロック1位）'), '斉藤ジュン');
  assert.equal(cleanName('【第74代王者】田村男児'), '田村男児');
  assert.equal(cleanName('吉岡世起【挑戦者】※ゼンニチJr.フェスティバル2026優勝'), '吉岡世起');
});

test('試合番号は公式の第N試合のまま振る', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  assert.deepEqual(event.matches.map((m) => m.order), [1, 2, 3, 4, 5, 6]);
  assert.ok(event.matches.every((m) => m.segment === 'card'));
});

test('制限時間: 無制限は null、「30分1本勝負」は 30', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  assert.equal(event.matches[0].timeLimitMinutes, null);
  assert.equal(event.matches[2].timeLimitMinutes, 30);
  assert.equal(event.matches[3].timeLimitMinutes, 45);
});

test('勝者は詳報の〇から決める（結果ページには印が無い）', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  assert.deepEqual(event.matches.slice(0, 5).map((m) => m.result.winnerSideIndex), [0, 0, 1, 0, 0]);
});

test('時間と決まり手', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  assert.equal(event.matches[0].result.durationSeconds, 8 * 60 + 50);
  assert.equal(event.matches[0].result.decision, 'pinfall');
  // 「技→フォール」の技の部分だけを finishText にする（技の名寄せに使う）
  assert.equal(event.matches[0].result.finishText, 'ンショ！！');
  assert.equal(event.matches[2].result.finishText, 'ジャーマンスープレックスホールド');
});

// 詳報に試合行が無い試合（この fixture では第 6 試合）は勝者が分からない。
// 「勝者なしの pinfall」は検証器に落ちるし嘘になるので、結果を持たせない。
test('勝者を決められない試合は result を null にする', () => {
  const { event } = parse(RESULT, RESULT_TARGET);
  assert.equal(event.matches[5].result, null);
  assert.equal(event.matches[5].sides[0].names.length, 2);
});

test('詳報が無ければ全試合の result が null（陣営とカードだけ）', () => {
  const noArticle = RESULT.split(ARTICLE_MARK)[0];
  const { event } = parse(noArticle, RESULT_TARGET);
  assert.equal(event.matches.length, 6);
  assert.ok(event.matches.every((m) => m.result === null));
});

test('番号の無い見出しは取りこぼしに回す（連番を振らない）', () => {
  const raw = `${RESULT.split(DOM_MARK)[0]}${DOM_MARK}\n#\tシングルマッチ\nL\t鈴木秀樹\nR\t男色ディーノ\nT\t6\t33\nF\t無効試合\n`;
  const { event, unparsed } = parse(raw, RESULT_TARGET);
  assert.equal(event.matches.length, 0);
  assert.equal(unparsed.length, 1);
  assert.match(unparsed[0], /鈴木秀樹/);
});

test('陣営を読めないカードは取りこぼしに回す', () => {
  const raw = `${RESULT.split(DOM_MARK)[0]}${DOM_MARK}\n#\t第1試合　バトルロイヤル　時間無制限\nL\tA\tB\nR\nX\tsides\n`;
  const { event, unparsed } = parse(raw, RESULT_TARGET);
  assert.equal(event.matches.length, 0);
  assert.equal(unparsed.length, 1);
});

test('時間切れ引き分けは勝者なしの result', () => {
  const raw = `${RESULT.split(DOM_MARK)[0]}${DOM_MARK}\n#\t第1試合　シングルマッチ　30分1本勝負\nL\tA\nR\tB\nT\t30\t00\nF\t時間切れ引き分け\n`;
  const { event } = parse(raw, RESULT_TARGET);
  assert.deepEqual(event.matches[0].result, {
    winnerSideIndex: null, decision: 'time-limit-draw', finishText: '時間切れ引き分け', durationSeconds: 1800,
  });
});

test('王座戦は titleName にし、前哨戦は王座戦にしない', () => {
  const card = (title) => `${RESULT.split(DOM_MARK)[0]}${DOM_MARK}\n#\t${title}\nL\tA\nR\tB\nT\t1\t00\nF\t無効試合\n`;
  const title = (t) => parse(card(t), RESULT_TARGET).event.matches[0].titleName;
  assert.equal(title('第6試合　メインイベント　世界ジュニアヘビー級選手権試合　60分1本勝負'), '世界ジュニアヘビー級王座');
  assert.equal(title('第3試合　アジアタッグ選手権試合前哨戦8人タッグマッチ　30分1本勝負'), null);
  assert.equal(title('第4試合　GAORA TVチャンピオンシップ　60分1本勝負'), 'GAORA TVチャンピオンシップ');
  // ＆でつないだ句が前哨戦で終わる見出しは、先頭の王座の王座戦ではない
  assert.equal(title('第5試合　三冠ヘビー級選手権試合＆世界ジュニアヘビー級選手権試合前哨戦　30分1本勝負'), null);
  assert.equal(title('第2試合　世界ジュニアヘビー級選手権試合＆アジアタッグ王座決定戦前哨戦　30分1本勝負'), null);
});

test('winnerFromReport: 〇の陣営、×だけなら相手側、当てられなければ null', () => {
  const sides = [{ names: ['関本大介', '真霜拳號'] }, { names: ['羆嵐', '青木優也'] }];
  assert.equal(winnerFromReport('〇関本大介　真霜拳號　vs　羆嵐　×青木優也', sides), 0);
  assert.equal(winnerFromReport('関本大介　真霜拳號　vs　羆嵐　×青木優也', sides), 0);
  assert.equal(winnerFromReport('関本大介　真霜拳號　vs　〇羆嵐　青木優也', sides), 1);
  assert.equal(winnerFromReport('〇知らない人　真霜拳號　vs　羆嵐　青木優也', sides), null);
  assert.equal(winnerFromReport('関本大介　真霜拳號　vs　羆嵐　青木優也', sides), null);
  assert.equal(winnerFromReport(undefined, sides), null);
});

test('winnerFromReport: 〇と×が同じ陣営に当たる矛盾した行は null', () => {
  const sides = [{ names: ['関本大介', '真霜拳號'] }, { names: ['羆嵐', '青木優也'] }];
  assert.equal(winnerFromReport('〇関本大介　×真霜拳號　vs　羆嵐　青木優也', sides), null);
});

test('reportKeyOf: 詳報のキーは公開日の年を含み、年またぎは前年に', () => {
  assert.equal(reportKeyOf('…12月6日（日）後楽園大会詳報 2026.12.06 ニュース', 12, 6), '2026-12-6');
  assert.equal(reportKeyOf('…12月31日…詳報 2027.01.01 ニュース', 12, 31), '2026-12-31');
  assert.equal(reportKeyOf('…詳報 ニュース', 12, 6), null);
});

test('詳報からは試合行だけを抜く（コメントは入れない）', () => {
  const article = [
    '＜第１試合＞', 'タッグマッチ　20分1本勝負', '〇関本大介　真霜拳號　vs　羆嵐　×青木優也', '',
    '　本文の戦評。', '＜関本＆真霜のコメント＞', '関本「ヨッシャー」',
    '＜第２試合＞', 'タッグマッチ　20分1本勝負', '〇A　B　vs　C　×D',
  ].join('\n');
  assert.deepEqual(extractReportLines(article), [
    'W\t第1試合\t〇関本大介　真霜拳號　vs　羆嵐　×青木優也',
    'W\t第2試合\t〇A　B　vs　C　×D',
  ]);
});

test('興行名: 会場を落とし、スポンサー表記は残す', () => {
  assert.equal(eventName('「世界最強タッグ決定リーグ戦2026」東京・後楽園ホール', false), '「世界最強タッグ決定リーグ戦2026」');
  assert.equal(
    eventName('「世界最強タッグ決定リーグ戦2026」埼玉・バタフライアリーナ所沢(所沢市民体育館)サブアリーナ～貫井産業&糟谷設備工業所 presents～', false),
    '「世界最強タッグ決定リーグ戦2026」～貫井産業&糟谷設備工業所 presents～',
  );
  // 都道府県で切れない見出しはそのまま
  assert.equal(eventName('全日本プロレス 旗揚げ55周年記念大会', false), '全日本プロレス 旗揚げ55周年記念大会');
});

test('興行名: 今後の興行は「…」だけの名前なら鉤括弧を外す。会場だけなら null', () => {
  assert.equal(eventName('「Road to ゼンニチ大晦日2026」東京・新木場1stRING', true), 'Road to ゼンニチ大晦日2026');
  assert.equal(eventName('「世界最強タッグ決定リーグ戦2026」【開幕戦】東京・後楽園ホール', true), '「世界最強タッグ決定リーグ戦2026」【開幕戦】');
  assert.equal(eventName('東京・後楽園ホール　※夜開催', true), null);
});

test('今後の興行ページ: 日時・会場だけ。対戦カードは載らない', () => {
  const { event, unparsed } = parse(SCHEDULE, SCHEDULE_TARGET);
  assert.equal(event.name, 'Road to ゼンニチ大晦日2026');
  assert.equal(event.eventId, 'ajpw-20261222-0');
  assert.equal(event.doorsOpen, '18:00');
  assert.equal(event.bellTime, '18:30');
  assert.equal(event.venueName, '新木場1stRING');
  assert.equal(event.attendance, null);
  assert.deepEqual(event.matches, []);
  assert.deepEqual(unparsed, []);
});

test('名前の無い仮置きの興行ページは取らない', () => {
  const raw = ['大会情報', 'Information', '開催日', '2027年8月11日（水）', '会場', '後楽園ホール'].join('\n');
  const placeholder = `東京・後楽園ホール　※夜開催\n${raw}`;
  assert.equal(parse(placeholder, SCHEDULE_TARGET).event, null);
});

test('listTargets: /match/ と /events/ 直下だけ。/news/events/ は興行ではない', async () => {
  const links = {
    'https://www.all-japan.co.jp/match/': [
      'https://www.all-japan.co.jp/match/13703/', 'https://www.all-japan.co.jp/match/13703/',
      'https://www.all-japan.co.jp/match/page/2/', 'https://www.all-japan.co.jp/match/',
    ],
    'https://www.all-japan.co.jp/': [
      'https://www.all-japan.co.jp/events/14517/', 'https://www.all-japan.co.jp/news/events/15137/',
    ],
    'https://www.all-japan.co.jp/events/': ['https://www.all-japan.co.jp/events/14517/'],
  };
  const fetcher = { fetchLinks: async (url) => links[url] ?? [] };
  const targets = await listTargets(fetcher);
  assert.deepEqual(targets, [
    { id: 'm13703', url: 'https://www.all-japan.co.jp/match/13703/', kind: 'result' },
    { id: 'e14517', url: 'https://www.all-japan.co.jp/events/14517/', kind: 'schedule' },
  ]);
});

// 環境変数を一時的に差し替えて fn を実行する（他のテストに漏らさない）。
async function withEnv(vars, fn) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { return await fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

test('listTargets: AJPW_RESULT_PAGES で /match/page/N/ へ遡る。既定は 1 ページ', async () => {
  const links = {
    'https://www.all-japan.co.jp/match/': ['https://www.all-japan.co.jp/match/3/'],
    'https://www.all-japan.co.jp/match/page/2/': ['https://www.all-japan.co.jp/match/2/', 'https://www.all-japan.co.jp/match/3/'],
  };
  const seen = [];
  const fetcher = { fetchLinks: async (url) => { seen.push(url); return links[url] ?? []; } };
  const ids = async (env) => (await withEnv(env, () => listTargets(fetcher))).map((t) => t.id);
  assert.deepEqual(await ids({ AJPW_RESULT_PAGES: '' }), ['m3']);
  assert.deepEqual(await ids({ AJPW_RESULT_PAGES: '2' }), ['m3', 'm2']);
  assert.ok(seen.includes('https://www.all-japan.co.jp/match/page/2/'));
});

test('AJPW_NEWS_PAGES: 既定は 3 ページ、指定すると /news/news/page/N/ まで遡る', async () => {
  assert.equal(newsPages({}), 3);
  assert.equal(newsPages({ AJPW_NEWS_PAGES: 'x' }), 3);
  assert.equal(newsPages({ AJPW_NEWS_PAGES: '7' }), 7);
  const run = async (env) => {
    const seen = [];
    const fetcher = { fetchWithDom: async (url) => { seen.push(url); return { data: [] }; } };
    await withEnv(env, () => loadReports(fetcher));
    return seen;
  };
  assert.deepEqual(await run({ AJPW_NEWS_PAGES: '' }), [
    'https://www.all-japan.co.jp/news/news/',
    'https://www.all-japan.co.jp/news/news/page/2/',
    'https://www.all-japan.co.jp/news/news/page/3/',
  ]);
  const wide = await run({ AJPW_NEWS_PAGES: '5' });
  assert.equal(wide.length, 5);
  assert.equal(wide[4], 'https://www.all-japan.co.jp/news/news/page/5/');
});
