import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  parse, listTargets, PROMOTION, DOM_MARK, ARTICLE_MARK,
  eventName, extractReportLines, winnerFromReport, cleanName, reportKeyOf, newsPages, loadReports,
  reportFromRelated, fetchRaw, extractReportBodies, BODY_MARK,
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

// --- 詳報への直リンク（結果ページの「関連ニュース」） ---

const NEWS = 'https://www.all-japan.co.jp/news/news';
const link = (id, title, published) => ({ href: `${NEWS}/${id}/`, text: `${title} ${published} ニュース` });
const REPORT_1206 = link(9001, '「世界最強タッグ決定リーグ戦2026」12月6日（日）後楽園大会詳報&試合後コメント', '2026.12.06');
const PREVIEW_1206 = link(9000, '「世界最強タッグ決定リーグ戦2026」12月6日（日）後楽園大会当日券＆直前情報!!', '2026.12.04');

test('reportFromRelated: その日の詳報の直リンクだけを採る（前日券・別の日・別の年は採らない）', () => {
  const other = link(9002, '「…」12月7日（月）大阪大会詳報&試合後コメント', '2026.12.07');
  const lastYear = link(9003, '「…」12月6日（土）後楽園大会詳報&試合後コメント', '2025.12.06');
  assert.deepEqual(reportFromRelated([PREVIEW_1206, other, lastYear, REPORT_1206], '2026-12-06'),
    { url: `${NEWS}/9001/`, ambiguous: false });
  assert.deepEqual(reportFromRelated([PREVIEW_1206, other, lastYear], '2026-12-06'),
    { url: null, ambiguous: false });
});

test('reportFromRelated: 同じ日の詳報が 2 本あれば決めない', () => {
  const dup = link(9005, '「…」12月6日（日）後楽園大会詳報&試合後コメント', '2026.12.06');
  assert.deepEqual(reportFromRelated([REPORT_1206, dup], '2026-12-06'), { url: null, ambiguous: true });
  // 同じ記事への重複リンクは 1 本として数える
  assert.deepEqual(reportFromRelated([REPORT_1206, REPORT_1206], '2026-12-06'),
    { url: `${NEWS}/9001/`, ambiguous: false });
});

// fetchRaw の fake。結果ページ・詳報・ニュース一覧の取得を記録する。
function fakeFetcher({ related, listing = [] }) {
  const calls = [];
  const head = RESULT.split(DOM_MARK)[0];
  const cards = [{
    title: '第1試合　タッグマッチ　20分1本勝負', left: ['関本大介', '真霜拳號'], right: ['羆嵐', '青木優也'],
    minutes: '10', seconds: '00', finish: 'ラリアット→片エビ固め', hasSides: true,
  }];
  return {
    calls,
    async fetchWithDom(url) {
      calls.push(url);
      if (url.includes('/match/')) return { text: head, data: { cards, related } };
      return { text: '', data: url === `${NEWS}/` ? listing : [] };
    },
    async fetchText(url) {
      calls.push(url);
      return '＜第１試合＞\nタッグマッチ　20分1本勝負\n〇関本大介　真霜拳號　vs　羆嵐　×青木優也\n';
    },
  };
}

test('fetchRaw: 直リンクの詳報から勝者を取る。ニュース一覧は取りに行かない', async () => {
  const f = fakeFetcher({ related: [PREVIEW_1206, REPORT_1206] });
  const raw = await fetchRaw(f, RESULT_TARGET);
  assert.ok(raw.includes(`URL\t${NEWS}/9001/`));
  assert.equal(parse(raw, RESULT_TARGET).event.matches[0].result.winnerSideIndex, 0);
  assert.deepEqual(f.calls.filter((u) => u.includes('/news/news/page') || u === `${NEWS}/`), []);
});

test('fetchRaw: 直リンクが無いときだけニュース一覧の突き合わせに回す', async () => {
  const f = fakeFetcher({ related: [PREVIEW_1206], listing: [REPORT_1206] });
  const raw = await fetchRaw(f, RESULT_TARGET);
  assert.ok(f.calls.includes(`${NEWS}/`));
  assert.ok(raw.includes(`URL\t${NEWS}/9001/`));
});

test('fetchRaw: 直リンクも一覧の突き合わせも無ければ詳報なし（勝者は null）', async () => {
  const f = fakeFetcher({ related: [PREVIEW_1206], listing: [] });
  const raw = await fetchRaw(f, RESULT_TARGET);
  assert.ok(!raw.includes('URL\t'));
  assert.equal(parse(raw, RESULT_TARGET).event.matches[0].result, null);
});

test('fetchRaw: 直リンクが曖昧なら一覧でも決めない（取り違えるより欠けるほうがよい）', async () => {
  const dup = link(9005, '「…」12月6日（日）後楽園大会詳報&試合後コメント', '2026.12.06');
  const f = fakeFetcher({ related: [REPORT_1206, dup], listing: [REPORT_1206] });
  const raw = await fetchRaw(f, RESULT_TARGET);
  assert.ok(!raw.includes('URL\t'));
  assert.deepEqual(f.calls.filter((u) => u.startsWith(NEWS)), []);
});

test('fetchRaw: 同じ詳報は 1 回しか取らない', async () => {
  const f = fakeFetcher({ related: [REPORT_1206] });
  await fetchRaw(f, RESULT_TARGET);
  await fetchRaw(f, RESULT_TARGET);
  assert.equal(f.calls.filter((u) => u === `${NEWS}/9001/`).length, 1);
});

test('詳報の見出しの括弧は ＜＞ 〈〉 《》 のどれでも拾い、「第4試合・セミファイナル」も番号で拾う', () => {
  const article = [
    '〈第１試合〉', '〇A　B　vs　C　×D',
    '《第2試合》', '世界ジュニアヘビー級選手権試合　60分1本勝負', '【第73代王者】×E　vs　〇F【挑戦者】',
    '〈第４試合・セミファイナル〉', 'G　vs　〇H',
  ].join('\n');
  assert.deepEqual(extractReportLines(article), [
    'W\t第1試合\t〇A　B　vs　C　×D',
    'W\t第2試合\t【第73代王者】×E　vs　〇F【挑戦者】',
    'W\t第4試合\tG　vs　〇H',
  ]);
});

test('winnerFromReport: 王者の注記【…】が×の直前に付いても印を読む', () => {
  const sides = [{ names: ['立花誠吾'] }, { names: ['田村男児'] }];
  assert.equal(winnerFromReport('【第73代王者】×立花誠吾　vs　〇田村男児【挑戦者】', sides), 1);
  assert.equal(winnerFromReport('【第73代王者】×立花誠吾　vs　田村男児【挑戦者】', sides), 1);
});

test('reportFromRelated: 「7.22新木場大会詳報」の書き方も読む（公開日の 2026.07.22 と取り違えない）', () => {
  const dot = link(9100, '「サマーアクションシリーズ2026」7.22新木場大会詳報&試合後コメント', '2026.07.22');
  assert.equal(reportFromRelated([dot], '2026-07-22').url, `${NEWS}/9100/`);
  assert.equal(reportFromRelated([dot], '2026-07-23').url, null);
  // 詳報でない記事は、日付が合っていても採らない
  const notReport = link(9101, '「…」7.22新木場大会当日券＆直前情報!!', '2026.07.21');
  assert.equal(reportFromRelated([notReport], '2026-07-22').url, null);
});

// --- 王座戦の注記（「※第32代王者・MUSASHI、2度目の防衛に失敗。」）から勝者を取る ---
// 詳報に〇×が無い興行でも、結果ページ自身が王座の移動を書いている。決定論的に取れる。
import { titleNoteWinner, titleNotesByOrder } from './ajpw.mjs';

const sidesOf = (l, r) => [{ names: l, teamName: null }, { names: r, teamName: null }];

test('王座戦の注記: 防衛に失敗なら挑戦者側、成功なら王者側（個人）', () => {
  const sides = sidesOf(['MUSASHI'], ['サングレ・アステカJr']);
  assert.equal(titleNoteWinner('※第32代王者・MUSASHI、2度目の防衛に失敗。', sides), 1);
  assert.equal(titleNoteWinner('※第72代王者・青柳亮生が4度目の防衛に成功。', sidesOf(['青柳亮生'], ['KURAMA'])), 0);
  assert.equal(titleNoteWinner('※第73代王者・立花誠吾が防衛に失敗。田村男児が第74代王者となる。', sidesOf(['田村男児'], ['立花誠吾'])), 0);
});

test('王座戦の注記: 組（A&B）は先頭の名前で陣営を決める', () => {
  const sides = sidesOf(['ザイオン', 'オデッセイ'], ['綾部蓮', 'タロース']);
  assert.equal(titleNoteWinner('※第102代王者組・ザイオン&オデッセイが3度目の防衛に失敗。綾部蓮&タロースが第103代王者となる。', sides), 1);
  assert.equal(titleNoteWinner('※第11代王者組・大森北斗&羆嵐&他花師が7度目の防衛に失敗。', sidesOf(['大森北斗', '羆嵐', '他花師'], ['諏訪魔', '鈴木秀樹', '田村男児'])), 1);
});

test('王座戦の注記: 陣営に当てられない・注記が無い・成否が読めないときは null（推測しない）', () => {
  const sides = sidesOf(['A'], ['B']);
  assert.equal(titleNoteWinner('※第1代王者・Cが防衛に成功。', sides), null);
  assert.equal(titleNoteWinner(undefined, sides), null);
  assert.equal(titleNoteWinner('※第1代王者・Aが防衛戦に臨む。', sides), null);
  // 両陣営に同じ名前があるなら決められない
  assert.equal(titleNoteWinner('※第1代王者・Aが防衛に成功。', sidesOf(['A'], ['A'])), null);
});

test('注記は試合ごとに分ける（第N試合の見出しから次の見出しまで）', () => {
  const head = [
    '第5試合　シングルマッチ', '関本大介', '10', '分', '体固め', '',
    '第6試合　世界タッグ選手権試合　60分1本勝負', '【第102代王者組】ザイオン',
    '※第102代王者組・ザイオン&オデッセイが3度目の防衛に失敗。',
    '第7試合　メインイベント', '安齊勇馬',
  ].join('\n');
  const notes = titleNotesByOrder(head);
  assert.deepEqual([...notes.keys()], [6]);
  assert.match(notes.get(6), /防衛に失敗/);
});

test('parse: 詳報に〇×が無い興行でも、王座戦だけは注記から勝者と結果が入る', () => {
  const raw = [
    '開催日', '2026年6月12日（金）', '会場', '後楽園ホール', '大会情報', 'Information',
    '第6試合 「東北ジュニアヘビー級選手権」LUCHA ESTELAR', '【第32代王者】MUSASHI', 'MUSASHI',
    'サングレ・アステカJr【挑戦者】', 'Sangre Azteca Jr', '',
    '※第32代王者・MUSASHI、2度目の防衛に失敗。', '25', '分', '02', '秒', 'ラ・ピラミデ→エビ固め',
    DOM_MARK,
    '#\t第6試合 「東北ジュニアヘビー級選手権」LUCHA ESTELAR',
    'L\t【第32代王者】MUSASHI', 'R\tサングレ・アステカJr【挑戦者】', 'T\t25\t02', 'F\tラ・ピラミデ→エビ固め',
    ARTICLE_MARK,
  ].join('\n');
  const { event } = parse(raw, { id: 'm12120', url: 'https://www.all-japan.co.jp/match/12120/', kind: 'result' });
  assert.equal(event.matches.length, 1);
  assert.equal(event.matches[0].result.winnerSideIndex, 1);
  assert.equal(event.matches[0].result.decision, 'pinfall');
  assert.equal(event.matches[0].result.durationSeconds, 1502);
});

test('parse: 詳報の〇×と注記が食い違うときは勝者を決めない', () => {
  const raw = [
    '開催日', '2026年6月12日（金）', '会場', '後楽園ホール', '大会情報', 'Information',
    '第6試合 王座戦', '【第32代王者】MUSASHI', '挑戦者X【挑戦者】',
    '※第32代王者・MUSASHI、2度目の防衛に失敗。',
    DOM_MARK,
    '#\t第6試合 王座戦', 'L\t【第32代王者】MUSASHI', 'R\t挑戦者X【挑戦者】', 'T\t10\t00', 'F\t体固め',
    ARTICLE_MARK,
    'W\t第6試合\t〇MUSASHI　vs　挑戦者X',
  ].join('\n');
  const { event } = parse(raw, { id: 'm1', url: 'https://www.all-japan.co.jp/match/1/', kind: 'result' });
  assert.equal(event.matches[0].result, null);
});

// 反則・リングアウト・決着不明では、王者の防衛が成功でも勝者は挑戦者になりうる
// （王者が反則負けしても王座は動かない）。注記の「防衛に成功/失敗」を勝者に読み替えない。
for (const [finish, label] of [['反則', '反則'], ['場外カウント→リングアウト', 'リングアウト'], ['', '決着不明']]) {
  test(`parse: ${label}決着の王座戦は、防衛に成功の注記があっても詳報なしでは勝者を決めない`, () => {
    const raw = [
      '開催日', '2026年6月12日（金）', '会場', '後楽園ホール', '大会情報', 'Information',
      '第6試合 王座戦', '【第32代王者】MUSASHI', '挑戦者X【挑戦者】',
      '※第32代王者・MUSASHIが防衛に成功。',
      DOM_MARK,
      '#\t第6試合 王座戦', 'L\t【第32代王者】MUSASHI', 'R\t挑戦者X【挑戦者】', 'T\t10\t00', `F\t${finish}`,
      ARTICLE_MARK,
    ].join('\n');
    const { event } = parse(raw, { id: 'm1', url: 'https://www.all-japan.co.jp/match/1/', kind: 'result' });
    assert.equal(event.matches[0].result, null);
  });
}

// 「第0試合」は前座。スキーマの order は 1 以上なので、番号の外の試合として dark に振る
// （新日本の第0試合と同じ扱い）。本戦の番号は公式のまま。
test('第0試合は dark の 1 番にし、第1試合は card の 1 番のまま', () => {
  const head = RESULT.split(DOM_MARK)[0];
  const raw = `${head}${DOM_MARK}\n#\t第0試合　シングルマッチ　15分1本勝負\nL\tA\nR\tB\nT\t15\t00\nF\t引き分け\n#\t第1試合　シングルマッチ　20分1本勝負\nL\tC\nR\tD\nT\t6\t53\nF\tスモールパッケージホールド\n`;
  const { event } = parse(raw, RESULT_TARGET);
  assert.deepEqual(event.matches.map((m) => `${m.segment}:${m.order}`), ['dark:1', 'card:1']);
});

// 注記は公式の試合番号（第N試合）で引く。第0試合が dark の 1 番になっても、
// 第1試合の王座戦の注記を第0試合に当てない。
test('parse: 第0試合の結果は、第1試合の王座戦の注記から決めない', () => {
  const raw = [
    '開催日', '2026年6月12日（金）', '会場', '後楽園ホール', '大会情報', 'Information',
    '第0試合 シングルマッチ', 'MUSASHI', '挑戦者X', '10', '分', '00', '秒', '体固め',
    '第1試合 王座戦', '【第32代王者】MUSASHI', '挑戦者X【挑戦者】',
    '※第32代王者・MUSASHIが防衛に成功。',
    DOM_MARK,
    '#\t第0試合 シングルマッチ', 'L\tMUSASHI', 'R\t挑戦者X', 'T\t10\t00', 'F\t体固め',
    '#\t第1試合 王座戦', 'L\t【第32代王者】MUSASHI', 'R\t挑戦者X【挑戦者】', 'T\t10\t00', 'F\t体固め',
    ARTICLE_MARK,
  ].join('\n');
  const { event } = parse(raw, { id: 'm1', url: 'https://www.all-japan.co.jp/match/1/', kind: 'result' });
  const byKey = Object.fromEntries(event.matches.map((m) => [`${m.segment}:${m.order}`, m]));
  assert.equal(byKey['dark:1'].result, null);
  assert.equal(byKey['card:1'].result.winnerSideIndex, 0);
});

// --- 勝者を文章でしか書かない詳報（〇×の無い詳報）---

const PROSE_ARTICLE = [
  'ニュース', 'SHARE', '前売り完売。オープニングコールに参加した。', '',
  '〈第１試合〉', 'シングルマッチ　30分1本勝負', '本田竜輝　vs　羆嵐', '',
  '羆嵐が本田をダイビング・セントーンで圧殺した。', '',
  '〈バックステージコメント〉', '', '羆嵐「借りを返した」', '',
  '〈第２試合〉', '6人タッグマッチ　30分1本勝負', 'MUSASHI　vs　吉岡世起', '',
  '吉岡が押さえ込んで3カウントを奪った。', '宮本が誤爆した。', '',
  '〈第４試合・セミファイナル〉', 'タッグマッチ', 'A　vs　B', '', 'Bが勝った。',
  '〈リング上のマイク〉', '', '安齊「ありがとう」',
  'TOP', 'ニュース一覧', 'COPYRIGHT',
].join('\n');

test('extractReportBodies: 第N試合の見出しから次の〈…〉の見出しまでを試合ごとに取る（コメントは取らない）', () => {
  assert.deepEqual(extractReportBodies(PROSE_ARTICLE), [
    { key: '第1試合', text: 'シングルマッチ　30分1本勝負\n本田竜輝　vs　羆嵐\n羆嵐が本田をダイビング・セントーンで圧殺した。' },
    { key: '第2試合', text: '6人タッグマッチ　30分1本勝負\nMUSASHI　vs　吉岡世起\n吉岡が押さえ込んで3カウントを奪った。\n宮本が誤爆した。' },
    { key: '第4試合', text: 'タッグマッチ\nA　vs　B\nBが勝った。' },
  ]);
});

test('extractReportBodies: 末尾のナビ（TOP 以降）は本文に入れない', () => {
  const a = ['〈第１試合〉', 'シングルマッチ', 'A　vs　B', 'Aが勝った。', 'TOP', 'ニュース一覧', 'COPYRIGHT'].join('\n');
  assert.ok(!extractReportBodies(a)[0].text.includes('COPYRIGHT'));
});

test('extractReportBodies: ダークマッチは対象にしない（番号で突き合わせられない）', () => {
  const a = ['〈ダークマッチ〉', 'A　vs　B', 'Aが勝った。', '〈第１試合〉', 'C　vs　D', 'Cが勝った。'].join('\n');
  assert.deepEqual(extractReportBodies(a).map((b) => b.key), ['第1試合']);
});

const PROSE_RAW = [
  '開催日', '2026年1月11日（日）', '会場', '新宿FACE', '大会情報', 'Information',
  DOM_MARK,
  '#\t第1試合 シングルマッチ 30分1本勝負', 'L\t本田竜輝', 'R\t羆嵐', 'T\t15\t33', 'F\tダイビングセントーン→体固め',
  '#\t第2試合 6人タッグマッチ 30分1本勝負', 'L\tMUSASHI\t真霜拳號', 'R\t関本大介\t吉岡世起', 'T\t7\t49', 'F\t誤爆→片エビ固め',
  '#\t第3試合 シングルマッチ 30分1本勝負', 'L\tC', 'R\tD', 'T\t5\t00', 'F\t体固め',
  ARTICLE_MARK,
  'URL\thttps://www.all-japan.co.jp/news/news/10022/',
  'W\t第1試合\t本田竜輝　vs　羆嵐',
  'W\t第2試合\tMUSASHI　真霜拳號　vs　関本大介　吉岡世起',
  'W\t第3試合\t〇C　vs　×D',
  BODY_MARK,
  'B\t第1試合\t羆嵐が本田をセントーンで圧殺した。',
  'B\t第2試合\t吉岡が押さえ込んで3カウントを奪った。',
  'B\t第3試合\tCが勝った。',
].join('\n');
const PROSE_TARGET = { id: 'm8562', url: 'https://www.all-japan.co.jp/match/8562/', kind: 'result' };

test('parse: 詳報に〇×が無い試合だけを winnerFill の対象にする（〇×で決まった試合は入れない）', () => {
  const { event, winnerFill } = parse(PROSE_RAW, PROSE_TARGET);
  assert.equal(event.matches[2].result.winnerSideIndex, 0, '第3試合は〇×で決まっている');
  assert.deepEqual(winnerFill.targets.map((t) => t.order), [1, 2]);
  assert.deepEqual(winnerFill.targets[0], {
    order: 1, segment: 'card',
    names: ['本田竜輝', '羆嵐'],
    sides: [['本田竜輝'], ['羆嵐']],
    pending: { decision: 'pinfall', finishText: 'ダイビングセントーン', durationSeconds: 933 },
  });
  assert.deepEqual(winnerFill.targets[1].sides, [['MUSASHI', '真霜拳號'], ['関本大介', '吉岡世起']]);
  // 試合の result は埋めない（勝者を決めるのは検算を通った LLM の出力だけ）
  assert.equal(event.matches[0].result, null);
});

test('parse: LLM に渡す本文は、対象の試合のカードと本文だけ', () => {
  const { winnerFill } = parse(PROSE_RAW, PROSE_TARGET);
  assert.ok(winnerFill.text.includes('第1試合'));
  assert.ok(winnerFill.text.includes('本田竜輝 / 羆嵐'));
  assert.ok(winnerFill.text.includes('羆嵐が本田をセントーンで圧殺した。'));
  assert.ok(winnerFill.text.includes('吉岡が押さえ込んで3カウントを奪った。'));
  assert.ok(!winnerFill.text.includes('Cが勝った。'), '〇×で決まった試合の本文は渡さない');
});

test('parse: 詳報の本文が無い・試合の本文が無いときは winnerFill に入れない', () => {
  const noBody = PROSE_RAW.split(BODY_MARK)[0];
  assert.equal(parse(noBody, PROSE_TARGET).winnerFill, null);
  const partial = PROSE_RAW.replace('B\t第1試合\t羆嵐が本田をセントーンで圧殺した。\n', '');
  assert.deepEqual(parse(partial, PROSE_TARGET).winnerFill.targets.map((t) => t.order), [2]);
});

test('parse: 〇×が読めない食い違い・王座戦の注記との食い違いは対象にしない（決めない）', () => {
  // 〇があるのに名前を陣営に当てられない行: 印はあるので LLM に回さない
  const raw = PROSE_RAW.replace('W\t第1試合\t本田竜輝　vs　羆嵐', 'W\t第1試合\t〇誰か　vs　羆嵐');
  assert.deepEqual(parse(raw, PROSE_TARGET).winnerFill.targets.map((t) => t.order), [2]);
});

test('parse: 結果の時間が取れない試合は対象にしない（結果ごと持たせないため）', () => {
  const raw = PROSE_RAW.replace('T\t15\t33', 'T\t\t');
  assert.deepEqual(parse(raw, PROSE_TARGET).winnerFill.targets.map((t) => t.order), [2]);
});

test('fetchRaw: 詳報の本文を試合ごとに BODY_MARK の節として足す', async () => {
  const f = fakeFetcher({ related: [PREVIEW_1206, REPORT_1206] });
  f.fetchText = async () => PROSE_ARTICLE;
  const raw = await fetchRaw(f, RESULT_TARGET);
  const body = raw.split(BODY_MARK)[1];
  assert.ok(body.includes('B\t第1試合\t'));
  assert.ok(body.includes('羆嵐が本田をダイビング・セントーンで圧殺した。'));
  assert.ok(!body.includes('借りを返した'), 'コメントは入れない');
});
