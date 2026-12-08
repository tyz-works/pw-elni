// 全日本プロレス（ajpw）アダプタ。
//
// 公式サイトの構造（実際に取得して確かめたもの。詳細は tools/collect/README.md）:
//   - 結果一覧   /match/                  → /match/{id}/（1 興行 1 ページ。ページ送りは /match/page/N/）
//   - 結果ページ /match/{id}/             → 日付・開場・開始・会場・観衆・全試合の
//                                            カード・決まり手・時間。**innerText には
//                                            陣営の区切りが出ない**（名前が平坦に並ぶだけ）。
//                                            DOM では左右（match__contentCard__left/right）に分かれる
//   - 勝者       /news/news/{id}/ の詳報  → 試合行に `〇勝者 … vs … ×フォール負け` と出る。
//                                            結果ページ側には勝者の印が無い
//   - 今後の興行 /events/{id}/            → 日時・会場のみ。**対戦カードは載らない**
//                                            （カードは個別のニュース記事で発表される）
//   - 今後の一覧 トップページと /events/
//
// 新日本と同じく、陣営だけは DOM からしか取れないので fetchRaw が fetchWithDom で
// 構造を読み出して本文の後ろに節として足す。HTML は外に出さず、構造化した値だけを
// 行にする。詳報の記事本文（コメント等）はスナップショットに入れない。
// 試合行だけを抜き出して入れる（記事の転載にしない）。
import { decisionFrom } from '../core/decision.mjs';
import { pagesFromEnv } from '../core/since.mjs';

export const PROMOTION = 'ajpw';

const BASE = 'https://www.all-japan.co.jp';

export const DOM_MARK = '=== pw-elni: 対戦カード（DOM から） ===';
export const ARTICLE_MARK = '=== pw-elni: 詳報（記事から） ===';
// 詳報の試合ごとの戦評（地の文）。〇×の無い詳報から勝者を LLM で読むための材料。
// コメント・マイクは入れない。スナップショットは .cache/（gitignore 済み）に置くだけで、公開しない。
export const BODY_MARK = '=== pw-elni: 詳報本文（試合ごとの戦評） ===';

// 結果一覧を何ページ見るか。1 ページに 15 件前後。日次の運用では直近しか要らない。
// 過去の一括収集は別 task（この mission の範囲外）。
// 環境変数 AJPW_RESULT_PAGES で増やせる（過去分をまとめて取るとき・調査用）。
// 詳報を探すためのニュース一覧を何ページ見るか。1 ページ 16 件で、1 興行あたり
// 記事が 3〜5 本出るので、直近の結果ページ（15 件）の詳報を覆うには 3 ページ要る。
// 過去の一括収集では AJPW_NEWS_PAGES で増やす（結果ページを遡ると詳報も古くなるため）。
const DEFAULT_NEWS_PAGES = 3;

// /news/events/{id}/（メディア出演などの告知記事）も末尾が /events/{id}/ なので、
// ホストの直下に限定する。緩くすると興行ではないページを興行として取りに行く。
const RESULT_ID_RE = /^https:\/\/www\.all-japan\.co\.jp\/match\/(\d+)\/?$/;
const EVENT_ID_RE = /^https:\/\/www\.all-japan\.co\.jp\/events\/(\d+)\/?$/;

// 詳報の記事タイトルは「…12月6日（日）後楽園大会詳報&試合後コメント」。
// 記事の公開日は翌日になることがある（11/28 大会の詳報が 11/29 公開）ので、
// 公開日ではなくタイトル中の「M月D日」で興行と突き合わせる。
// 「7.22新木場大会詳報」のように「M.D」と書く記事もある（公開日「2026.07.22」と混ざらないよう前後を見る）。
const REPORT_TITLE_RE = /(\d{1,2})月(\d{1,2})日[^\n]*詳報/;
const REPORT_TITLE_DOT_RE = /(?<![\d.])(\d{1,2})\.(\d{1,2})(?![\d.])[^\n]*詳報/;
const reportTitleDate = (text) => REPORT_TITLE_RE.exec(text) ?? REPORT_TITLE_DOT_RE.exec(text);

// fetcher ごとの詳報一覧。fetchRaw が結果ページのたびに一覧を取り直さないように。
const reportCache = new WeakMap();

// 一覧の各行の末尾に公開日「2026.12.06」が出る。詳報は興行の翌日以降に公開されるので、
// 興行日の年は公開日の年（公開月が興行月より前なら年またぎで前年）。
// 年を含めないと、一括収集で過去の同じ月日の興行に別の年の詳報が当たる。
export function newsPages(env = process.env) {
  return pagesFromEnv('AJPW_NEWS_PAGES', env, DEFAULT_NEWS_PAGES);
}

export function reportKeyOf(listText, month, day) {
  const p = /(\d{4})\.(\d{1,2})\.(\d{1,2})/.exec(listText);
  if (!p) return null;
  const year = Number(p[1]) - (Number(p[2]) < month ? 1 : 0);
  return `${year}-${month}-${day}`;
}

/** @returns {Promise<Map<string,string>>} 'YYYY-M-D'（興行日）→ 記事 URL */
export async function loadReports(fetcher) {
  if (reportCache.has(fetcher)) return reportCache.get(fetcher);
  const map = new Map();
  const pages = newsPages();
  for (let page = 1; page <= pages; page++) {
    const url = page === 1 ? `${BASE}/news/news/` : `${BASE}/news/news/page/${page}/`;
    const { data } = await fetcher.fetchWithDom(url, () =>
      [...document.querySelectorAll('a[href]')]
        .map((a) => ({ href: a.href, text: a.innerText.replace(/\s+/g, ' ').trim() }))
        .filter((x) => /\/news\/news\/\d+\/?$/.test(x.href)));
    for (const { href, text } of data) {
      const m = reportTitleDate(text);
      if (!m) continue;
      const key = reportKeyOf(text, Number(m[1]), Number(m[2]));
      if (!key) continue; // 公開日が読めなければ年が決められない。対応付けない
      // 同じ日の詳報が複数ある（同日 2 興行）と、どれが対応するか決められない。
      // 先に見つけたほうを採らず、曖昧なものは対応付けない（勝者を取り違えるより欠けるほうがよい）。
      map.set(key, map.has(key) ? null : href);
    }
  }
  reportCache.set(fetcher, map);
  return map;
}

/** @returns {Promise<Target[]>} */
export async function listTargets(fetcher) {
  const uniq = (xs) => [...new Set(xs)];
  const targets = [];
  const seen = new Set();

  const resultPages = pagesFromEnv('AJPW_RESULT_PAGES');
  for (let page = 1; page <= resultPages; page++) {
    const url = page === 1 ? `${BASE}/match/` : `${BASE}/match/page/${page}/`;
    const ids = uniq((await fetcher.fetchLinks(url)).flatMap((h) => RESULT_ID_RE.exec(h)?.[1] ?? []));
    for (const id of ids) {
      if (seen.has(`m${id}`)) continue;
      seen.add(`m${id}`);
      targets.push({ id: `m${id}`, url: `${BASE}/match/${id}/`, kind: 'result' });
    }
  }

  // 今後の興行。トップは直近 8 件、/events/ は月送りの一覧で当月から先を返す。
  // どちらにも /events/{id}/ のリンクが出る（古い id が混じることがあるので、
  // 日付は parse 側で見て run.mjs が過去分を捨てる）。
  const eventIds = [];
  for (const url of [`${BASE}/`, `${BASE}/events/`]) {
    eventIds.push(...(await fetcher.fetchLinks(url)).flatMap((h) => EVENT_ID_RE.exec(h)?.[1] ?? []));
  }
  for (const id of uniq(eventIds)) {
    targets.push({ id: `e${id}`, url: `${BASE}/events/${id}/`, kind: 'schedule' });
  }
  return targets;
}

/**
 * DOM から読み出す。ページの中で実行されるので外側の変数は参照できない。
 * cards: 対戦カード。related: 見出し「関連ニュース」より後ろの /news/news/{id}/ へのリンク
 * （当日の詳報への直リンクがここに出る。href と、公開日つきのリンクテキスト）。
 */
function readPage() {
  const text = (el) => el.textContent.replace(/\s+/g, ' ').trim();
  const heading = [...document.querySelectorAll('h4')].find((h) => text(h).startsWith('関連ニュース'));
  const related = heading
    ? [...document.querySelectorAll('a[href]')]
      .filter((a) => heading.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)
      .filter((a) => /\/news\/news\/\d+\/?$/.test(a.href))
      .map((a) => ({ href: a.href, text: a.innerText.replace(/\s+/g, ' ').trim() }))
    : [];
  const cards = [...document.querySelectorAll('.match__contentCard')].map((card) => {
    const names = (side) => [...(card.querySelector(`.match__contentCard__${side}`)
      ?.querySelectorAll('.match__contentCard__tagName--ja') ?? [])].map(text);
    const num = [...card.querySelectorAll('.match__contentCard__finishTime--num')].map(text);
    return {
      title: text(card.querySelector('.match__contentCard__title') ?? card),
      left: names('left'),
      right: names('right'),
      minutes: num[0] ?? null,
      seconds: num[1] ?? null,
      finish: text(card.querySelector('.match__contentCard__finishTech') ?? card.ownerDocument.createElement('p')),
      hasSides: Boolean(card.querySelector('.match__contentCard__left') && card.querySelector('.match__contentCard__right')),
    };
  });
  return { cards, related };
}

const TAB = '\t';
const BR = '⏎';

/**
 * 結果ページの「関連ニュース」から、その興行の日の詳報への直リンクを選ぶ。
 * 詳報の取り違え（別の日・別の興行の記事）をしないため、リンクのタイトル中の
 * 「M月D日」と公開日の年（reportKeyOf）の両方が興行日と合うものだけを採る。
 * @param {{href: string, text: string}[]} related
 * @param {string} date 'YYYY-MM-DD'
 * @returns {{ url: string | null, ambiguous: boolean }}
 *   ambiguous: 候補が複数ある。一覧での突き合わせに回しても決められないので、取らない
 */
export function reportFromRelated(related, date) {
  const [y, m, d] = date.split('-').map(Number);
  const hits = new Set();
  for (const { href, text } of related ?? []) {
    const t = reportTitleDate(text);
    if (!t || Number(t[1]) !== m || Number(t[2]) !== d) continue;
    if (reportKeyOf(text, m, d) !== `${y}-${m}-${d}`) continue;
    hits.add(href);
  }
  return hits.size === 1
    ? { url: [...hits][0], ambiguous: false }
    : { url: null, ambiguous: hits.size > 1 };
}

/** 直リンクを第一の取得元にし、無いときだけニュース一覧の突き合わせに回す。 */
async function findReportUrl(fetcher, related, date) {
  const direct = reportFromRelated(related, date);
  if (direct.url || direct.ambiguous) return direct.url;
  const [y, m, d] = date.split('-').map(Number);
  return (await loadReports(fetcher)).get(`${y}-${m}-${d}`) ?? null;
}

// 同じ詳報を何度も取らない（同じ日の複数の結果ページが同じ記事にリンクする）。
const articleCache = new WeakMap();
async function fetchArticle(fetcher, url) {
  if (!articleCache.has(fetcher)) articleCache.set(fetcher, new Map());
  const cache = articleCache.get(fetcher);
  if (!cache.has(url)) cache.set(url, await fetcher.fetchText(url));
  return cache.get(url);
}

/** @returns {Promise<string>} */
export async function fetchRaw(fetcher, target) {
  if (target.kind === 'schedule') return fetcher.fetchText(target.url);

  const { text, data: page } = await fetcher.fetchWithDom(target.url, readPage);
  const out = [text, '', DOM_MARK];
  for (const c of page.cards) {
    out.push(`#${TAB}${c.title}`);
    out.push(['L', ...c.left].join(TAB));
    out.push(['R', ...c.right].join(TAB));
    out.push(['T', c.minutes ?? '', c.seconds ?? ''].join(TAB));
    out.push(['F', c.finish].join(TAB));
    if (!c.hasSides) out.push('X\tsides');
  }

  // 詳報から試合行だけを抜く。日付は結果ページの本文から。
  const date = parseDate(text.split('\n').map((s) => s.trim()));
  out.push('', ARTICLE_MARK);
  if (date) {
    const reportUrl = await findReportUrl(fetcher, page.related, date);
    if (reportUrl) {
      const article = await fetchArticle(fetcher, reportUrl);
      out.push(`URL${TAB}${reportUrl}`);
      out.push(...extractReportLines(article));
      // 本文は別の節に。1 試合 1 行（段落の区切りの改行は ⏎ に畳む）。
      const bodies = extractReportBodies(article);
      if (bodies.length) {
        out.push('', BODY_MARK);
        for (const b of bodies) out.push(['B', b.key, b.text.replaceAll(TAB, ' ').replaceAll('\n', BR)].join(TAB));
      }
    }
  }
  return out.join('\n');
}

const zen2han = (s) => s.normalize('NFKC');

/**
 * 詳報本文から `＜第N試合＞`（括弧は ＜＞〈〉《》 のどれでも）の直後にある対戦行（`vs` を含む行）だけを抜く。
 * コメントや戦評は取らない。
 * @returns {string[]} `W<TAB>N<TAB>行` の配列
 */
// 括弧は記事によって ＜＞ 〈〉 《》 が混ざる。「第4試合・セミファイナル」のように後ろに語が付くこともある。
const REPORT_HEAD_RE = /^[＜〈《](ダークマッチ|第[０-９0-9]+試合)[^＞〉》]*[＞〉》]/;

export function extractReportLines(article) {
  const lines = article.split('\n').map((s) => s.trim());
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const h = REPORT_HEAD_RE.exec(lines[i]);
    if (!h) continue;
    // 見出しの下に「試合形式 時間」の行があり、その次が対戦行。余裕をみて 4 行まで探す。
    const row = lines.slice(i + 1, i + 5).find((l) => /\bvs\b|vs/i.test(l) && /[〇○×]|vs/.test(l));
    if (row) out.push(`W${TAB}${zen2han(h[1])}${TAB}${row}`);
  }
  return out;
}

// 戦評 1 試合ぶんの上限。異常に長い記事を LLM に丸ごと渡さないための歯止め。
const BODY_LIMIT = 6000;

/**
 * 詳報本文から、`〈第N試合〉` の見出しの下の戦評を試合ごとに取る。
 * 次の `〈…〉` の見出し（バックステージコメント・リング上のマイク・次の試合）までが 1 試合ぶん。
 * コメントは取らない。ダークマッチは番号で突き合わせられないので対象にしない。
 * @returns {{key: string, text: string}[]} key は `第N試合`（半角）
 */
export function extractReportBodies(article) {
  let lines = article.split('\n').map((s) => s.trim());
  // 末尾のナビ（TOP / ニュース一覧 / COPYRIGHT）は本文ではない
  const nav = lines.lastIndexOf('TOP');
  if (nav > 0) lines = lines.slice(0, nav);

  const out = [];
  const seen = new Set();
  for (let i = 0; i < lines.length; i++) {
    const h = REPORT_HEAD_RE.exec(lines[i]);
    if (!h || h[1] === 'ダークマッチ') continue;
    const key = zen2han(h[1]);
    const body = [];
    for (let j = i + 1; j < lines.length && !/^[＜〈《]/.test(lines[j]); j++) {
      if (lines[j]) body.push(lines[j]);
    }
    if (seen.has(key) || !body.length) continue;
    seen.add(key);
    out.push({ key, text: body.join('\n').slice(0, BODY_LIMIT) });
  }
  return out;
}

// 結果ページと今後の興行ページは同じ数値 id を共有する（/match/13703/ ↔ /events/13703/）。
// 出典（sources）は取得元の結果ページ、officialUrl は興行ページに揃える。
function officialUrlOf(target) {
  const id = /\/(?:match|events)\/(\d+)\/?$/.exec(target.url)?.[1];
  return id ? `${BASE}/events/${id}/` : target.url;
}

const lines = (raw) => raw.split('\n').map((s) => s.trim());

// 公式は「2026年12月6日（日）」と書く。
function parseDate(ls) {
  const i = ls.indexOf('開催日');
  const m = i !== -1 && /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(ls[i + 1] ?? '');
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}

const afterLabel = (ls, label) => {
  const i = ls.indexOf(label);
  return i === -1 ? null : (ls.slice(i + 1, i + 3).find(Boolean) ?? null);
};

// 「10:30」。書式が違うものは推測せず null。
const parseTime = (s) => {
  const m = s && /^(\d{1,2}):(\d{2})$/.exec(zen2han(s));
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

// 「1513人（札止め）」。数字だけを採る。
function parseAttendance(ls) {
  const l = afterLabel(ls, '観衆');
  const m = l && /^([\d,]+)\s*人/.exec(zen2han(l));
  return m ? Number(m[1].replaceAll(',', '')) : null;
}

// 見出しは「大会情報」の見出し（直後に「Information」が来るほう）の直前の行。
// 今後の興行のページには「大会情報」というタブ名が先に出るので、直後の語で区別する。
function parseTitle(ls) {
  const i = ls.findIndex((l, k) => l === '大会情報'
    && (ls.slice(k + 1, k + 3).find(Boolean) === 'Information'));
  for (let j = i - 1; i !== -1 && j >= 0 && j > i - 4; j--) if (ls[j]) return ls[j];
  return null;
}

const PREFECTURES = [
  '北海道', '青森', '岩手', '宮城', '秋田', '山形', '福島', '茨城', '栃木', '群馬', '埼玉', '千葉',
  '東京', '神奈川', '新潟', '富山', '石川', '福井', '山梨', '長野', '岐阜', '静岡', '愛知', '三重',
  '滋賀', '京都', '大阪', '兵庫', '奈良', '和歌山', '鳥取', '島根', '岡山', '広島', '山口', '徳島',
  '香川', '愛媛', '高知', '福岡', '佐賀', '長崎', '熊本', '大分', '宮崎', '鹿児島', '沖縄',
];
const TITLE_VENUE_RE = new RegExp(`^(.*?)(?:${PREFECTURES.join('|')})・(.*)$`);

/**
 * 公式の見出しは「大会名 + 都道府県・会場名 + ～スポンサー～」の順に並ぶ。
 * 既存データの興行名は会場を含まないので、会場の部分だけ落とす
 * （「～…presents～」のスポンサー表記は興行名の一部として残す）。
 * 都道府県で切れない見出しは推測せずそのまま返す。
 * @param {string | null} title
 * @param {boolean} unwrap 「…」だけの名前から鉤括弧を外す（今後の興行の表記）
 */
export function eventName(title, unwrap) {
  if (!title) return null;
  const m = TITLE_VENUE_RE.exec(title);
  let name = title;
  if (m) {
    const sponsor = /～.*$/.exec(m[2])?.[0] ?? '';
    name = `${m[1]}${sponsor}`;
  }
  // 結果ページの興行は「…」付き、今後の興行は付いていない（既存データの揺れ）。
  // 末尾に付く【優勝決定戦】のような語があるものは名前の一部なので触らない。
  const only = /^「([^」]*)」$/.exec(name);
  const out = (unwrap && only ? only[1] : name).trim();
  // 名前の無い仮置きページ（会場だけが載っている）は空になる。名前を作らない。
  return out || null;
}

/**
 * @param {string} raw
 * @param {Target} target
 * @returns {{ event: RawEvent, unparsed: string[], winnerFill: WinnerFill | null }}
 *   winnerFill: 詳報に〇×が無く勝者が決まらなかった試合（陣営は DOM で分かっている）と、
 *   LLM に渡す材料。run.mjs が LLM で勝者を読み、検算を通ったものだけ結果にする
 */
export function parse(raw, target) {
  const head = raw.split(DOM_MARK)[0];
  const ls = lines(head);
  const date = parseDate(ls);

  let matches = [];
  let unparsed = [];
  let winnerFill = null;
  if (target.kind !== 'schedule') {
    ({ matches, unparsed, winnerFill } = parseMatches(raw));
  }

  const name = eventName(parseTitle(ls), target.kind === 'schedule');
  // 名前が無い興行は書けない（スキーマ上必須）。公式が名前を付けるまで取らない。
  // 結果ページに名前が無いことは無いので、失敗にせず null を返す。
  if (!name && target.kind === 'schedule') return { event: null, unparsed: [], winnerFill: null };

  const event = {
    eventId: date ? `ajpw-${date.replaceAll('-', '')}-0` : null,
    promotionSlug: PROMOTION,
    name,
    series: null,
    date,
    doorsOpen: parseTime(afterLabel(ls, '開場時間')),
    bellTime: parseTime(afterLabel(ls, '開始時間')),
    venueName: afterLabel(ls, '会場'),
    venueSlug: null, // 名寄せは resolve 段の仕事
    attendance: target.kind === 'schedule' ? null : parseAttendance(ls),
    confirmed: true,
    officialUrl: officialUrlOf(target),
    sources: [],     // run.mjs が retrievedAt 付きで足す
    matches,
  };
  return { event, unparsed, winnerFill };
}

// 「（Aブロック1位）」「【第74代王者】」「※…優勝」のような装飾は選手名ではない。
const DECORATION = /[（(][^）)]*[）)]|【[^】]*】|※.*$/g;
export const cleanName = (s) => zen2han(s).replace(DECORATION, '').trim();

const MATCH_TYPE_BY_SIZE = { 1: 'singles', 2: 'tag', 3: 'six-man-tag', 4: 'eight-man-tag' };

function parseMatches(raw) {
  const [head, rest = ''] = raw.split(DOM_MARK);
  const notes = titleNotesByOrder(head);
  const [domPart, afterDom = ''] = rest.split(ARTICLE_MARK);
  const [articlePart, bodyPart = ''] = afterDom.split(BODY_MARK);

  // 詳報の試合行: 番号 → 対戦行
  const reportRows = new Map();
  for (const l of articlePart.split('\n')) {
    const [tag, key, row] = l.split(TAB);
    if (tag === 'W' && key && row) reportRows.set(key, row);
  }

  // DOM 節をカードごとに分ける
  const cards = [];
  for (const l of domPart.split('\n')) {
    const cells = l.split(TAB);
    if (cells[0] === '#') cards.push({ title: cells[1] ?? '', left: [], right: [], t: [], f: '', bad: false });
    else if (!cards.length) continue;
    else if (cells[0] === 'L') cards.at(-1).left = cells.slice(1).filter(Boolean);
    else if (cells[0] === 'R') cards.at(-1).right = cells.slice(1).filter(Boolean);
    else if (cells[0] === 'T') cards.at(-1).t = cells.slice(1);
    else if (cells[0] === 'F') cards.at(-1).f = cells[1] ?? '';
    else if (cells[0] === 'X') cards.at(-1).bad = true;
  }

  // 詳報の戦評: 番号 → 本文
  const bodies = new Map();
  for (const l of bodyPart.split('\n')) {
    const [tag, key, text] = l.split(TAB);
    if (tag === 'B' && key && text) bodies.set(key, text.replaceAll(BR, '\n'));
  }

  const matches = [];
  const unparsed = [];
  const pendings = [];
  let darkSeq = 0;
  for (const c of cards) {
    const built = buildMatch(c, reportRows, notes, () => ++darkSeq);
    if (built) {
      matches.push(built.match);
      if (built.pending && bodies.has(built.pending.key)) {
        pendings.push({ match: built.match, ...built.pending, body: bodies.get(built.pending.key) });
      }
    } else unparsed.push(`${c.title}\n${c.left.join(' / ')} vs ${c.right.join(' / ')}`);
  }
  return { matches, unparsed, winnerFill: renderWinnerFill(pendings) };
}

/**
 * 勝者を LLM に読ませる対象（陣営は DOM で決まっている）と、渡すテキスト。
 * 渡すのは対象の試合のカード（選手名を平坦に並べたもの）と戦評だけ。
 * @returns {WinnerFill | null}
 */
function renderWinnerFill(pendings) {
  if (!pendings.length) return null;
  const targets = pendings.map(({ match, decision, finishText, durationSeconds }) => ({
    order: match.order,
    segment: match.segment,
    names: match.sides.flatMap((s) => s.names),
    sides: match.sides.map((s) => s.names),
    pending: { decision, finishText, durationSeconds },
  }));
  const card = pendings.map((p) => `第${p.match.order}試合 ${p.title}\n${p.match.sides.flatMap((s) => s.names).join(' / ')}`);
  const body = pendings.map((p) => `〈第${p.match.order}試合〉\n${p.body}`);
  return { targets, text: ['【公式の対戦カード】', ...card, '', '【記事本文】', ...body].join('\n\n') };
}

// 「第6試合　メインイベント　世界ジュニアヘビー級選手権試合　60分1本勝負」
const CARD_HEAD = /^第([０-９0-9]+)試合\s*(.*)$/;
const DARK_HEAD = /^(ダークマッチ|オープニングマッチ)/;

// 戻りは { match, pending }。pending は「詳報に〇×が無く、勝者が決まらなかった」試合の、
// 結果に入れる値（勝者以外）。無ければ null。
function buildMatch(c, reportRows, notes, nextDark) {
  // 公式の見出しが「第N試合」でもダークマッチでもないものは番号を決められない。
  // 連番を振ると取りこぼしで番号がずれるので、取りこぼしに回す。
  const head = zen2han(c.title);
  const hm = CARD_HEAD.exec(head);
  // 「第0試合」は前座。スキーマの order は 1 以上なので、番号の外の試合として dark に振る
  // （新日本の第0試合と同じ扱い）。本戦の番号は公式のまま使う。
  const dark = hm ? Number(zen2han(hm[1])) === 0 : DARK_HEAD.test(head);
  if (!hm && !dark) return null;
  if (c.bad || !c.left.length || !c.right.length) return null;

  const num = hm ? Number(zen2han(hm[1])) : null;
  const order = dark ? nextDark() : num;
  const reportKey = hm ? `第${num}試合` : null;
  const sides = [c.left, c.right].map((names) => ({
    names: names.map(cleanName).filter(Boolean),
    teamName: null,
  }));
  if (sides.some((s) => !s.names.length)) return null;

  const size = sides[0].names.length;
  const matchType = MATCH_TYPE_BY_SIZE[size] && sides[1].names.length === size
    ? MATCH_TYPE_BY_SIZE[size]
    : null; // 人数が合わないものは run.mjs の推定に任せる

  const finishFull = c.f.trim();
  const finishText = parseFinish(c.f);
  const minutes = Number(c.t[0]);
  const seconds = Number(c.t[1] || 0);
  const durationSeconds = Number.isFinite(minutes) && c.t[0] !== '' ? minutes * 60 + seconds : null;
  // 決着の種類は「技→フォール」の全体から（フォールの語は → の後ろにある）。
  const decision = decisionFrom(finishFull || c.title);

  // 勝者は詳報の試合行から。結果ページには印が無い。
  // 詳報の〇×が無い興行（2026-01 分など）でも、王座戦は結果ページ自身が防衛の成否を書いている。
  // 二つの読みが食い違うときはどちらも信用しない（行の読み違いかもしれない）。
  const fromReport = hm ? winnerFromReport(reportRows.get(reportKey), sides) : null;
  // 反則・リングアウト・決着不明では「防衛に成功/失敗」が勝敗を表さない（王者が反則負けしても
  // 王座は動かず、勝者は挑戦者）。そのときは注記から勝者を決めない。
  const noteUsable = decision !== 'disqualification' && decision !== 'countout' && decision !== 'unknown';
  const fromNote = hm && noteUsable ? titleNoteWinner(notes.get(num), sides) : null;
  const winnerSideIndex = fromReport !== null && fromNote !== null && fromReport !== fromNote
    ? null
    : (fromReport ?? fromNote);
  const drawn = decision === 'draw' || decision === 'time-limit-draw' || decision === 'no-contest';
  // 勝者が分からない（詳報が無い / 行が合わない）勝負は結果を持たせない。
  // 「pinfall なのに勝者なし」を書くと検証器に落ちるし、嘘になる。
  const hasResult = durationSeconds !== null && (drawn || winnerSideIndex !== null);

  // 詳報に〇×が無く、注記からも決まらなかった試合は、戦評の文章からだけ勝者が読める。
  // 〇×があるのに読めなかった・二つの読みが食い違った試合は、行の読み違いかもしれないので
  // LLM に回さない（決めない）。
  const marked = /[〇○×]/.test(reportRows.get(reportKey) ?? '');
  const pending = hm && !hasResult && durationSeconds !== null && !drawn && !marked
    && fromReport === null && fromNote === null
    ? { key: reportKey, title: c.title.trim(), decision, finishText, durationSeconds }
    : null;

  const match = {
    order,
    segment: dark ? 'dark' : 'card',
    matchType,
    sides,
    titleName: parseTitleName(head),
    timeLimitMinutes: parseTimeLimit(head),
    result: hasResult
      ? { winnerSideIndex: drawn ? null : winnerSideIndex, decision, finishText, durationSeconds }
      : null,
    notes: null,
  };
  return { match, pending };
}

// 「技名→フォール」の形。→ より前が技名（run.mjs が技の名寄せに使う）。
// 「→」の無い行（「無効試合」「バックブリーカー」）はそのまま。
function parseFinish(f) {
  const s = f.trim().split('→')[0].trim();
  return s || null;
}

// 見出しの「時間無制限」「30分1本勝負」。無制限と未発表は null。
function parseTimeLimit(head) {
  const m = /(\d+)分\d*本勝負/.exec(head);
  return m ? Number(m[1]) : null;
}

// 「世界ジュニアヘビー級選手権試合」→「世界ジュニアヘビー級王座」（既存データの表記）。
// 「…選手権試合前哨戦」は王座戦ではないので落とす。「GAORA TVチャンピオンシップ」はそのまま。
function parseTitleName(head) {
  // 見出しは空白区切りの語の並び。「X選手権試合＆Y選手権試合前哨戦」のように
  // ＆でつないだ句が前哨戦に係る語は、全体が前哨戦であって X の王座戦ではない。
  for (const word of head.split(/\s+/)) {
    if (word.includes('前哨戦')) continue;
    const title = /^(.+?)選手権試合/.exec(word);
    if (title) return `${title[1]}王座`;
  }
  const champ = /((?:[A-Za-z]+\s)?\S*チャンピオンシップ)(?!前哨戦)/.exec(head);
  return champ && !/前哨戦/.test(champ[0]) ? champ[1] : null;
}

/**
 * 結果ページの本文（innerText）から、試合ごとの防衛の注記（「※第32代王者・MUSASHI、2度目の防衛に失敗。」）を
 * 拾う。注記は試合の「第N試合」の見出しから次の見出しまでの間に出る。
 * @param {string} head DOM の節より前の本文
 * @returns {Map<number, string>} 試合番号 → 注記の 1 行
 */
export function titleNotesByOrder(head) {
  const notes = new Map();
  let order = null;
  for (const l of lines(head)) {
    const h = CARD_HEAD.exec(zen2han(l));
    if (h) { order = Number(h[1]); continue; }
    if (DARK_HEAD.test(zen2han(l))) { order = null; continue; }
    if (order !== null && l.startsWith('※') && /防衛に(成功|失敗)/.test(l) && !notes.has(order)) notes.set(order, l);
  }
  return notes;
}

/**
 * 防衛の注記から勝者の陣営を決める。「※第N代王者(組)・A&Bが…防衛に成功/失敗」の
 * 先頭の名前がどちらの陣営かを見て、成功ならその陣営、失敗なら反対側。
 * 陣営に当てられない・両陣営に同じ名前がある・成否が読めないときは null（推測しない）。
 * @returns {number | null}
 */
export function titleNoteWinner(note, sides) {
  if (!note || sides.length !== 2) return null;
  const m = /^※第[０-９0-9]+代王者組?・([^、。]+?)(?:が|、)/.exec(zen2han(note));
  const outcome = /防衛に(成功|失敗)/.exec(note)?.[1];
  if (!m || !outcome) return null;
  const first = cleanName(m[1].split(/[&＆]/)[0]).replace(/[\s・]/g, '').toLowerCase();
  const hits = sides.flatMap((s, i) =>
    s.names.some((x) => x.replace(/[\s・]/g, '').toLowerCase() === first) ? [i] : []);
  if (hits.length !== 1) return null;
  return outcome === '成功' ? hits[0] : 1 - hits[0];
}

/**
 * 詳報の対戦行 `〇関本大介　真霜拳號　vs　羆嵐　×青木優也` から勝者の陣営を決める。
 * 〇は勝者、×はフォール負け（陣営の一人に付く）。どちらも名前で陣営に当てる。
 * 当てられなければ null（推測しない）。
 * @returns {number | null}
 */
export function winnerFromReport(row, sides) {
  if (!row) return null;
  // 「【第73代王者】×立花誠吾」の【…】は王者の注記。〇×の直前に付くと印が語頭に来ないので落とす。
  const parts = zen2han(row).replace(/【[^】]*】/g, ' ').split(/\s+vs\s+|\s*vs\s*/i);
  if (parts.length !== 2) return null;

  const sideOf = (name) => {
    const n = cleanName(name).replace(/[\s・]/g, '').toLowerCase();
    const i = sides.findIndex((s) => s.names.some((x) => x.replace(/[\s・]/g, '').toLowerCase() === n));
    return i === -1 ? null : i;
  };
  const marked = (mark) => parts
    .flatMap((p) => p.split(/\s+/))
    .filter((w) => w.startsWith(mark))
    .map((w) => sideOf(w.slice(1)));

  const winners = new Set(marked('〇').concat(marked('○')));
  const losers = new Set(marked('×'));
  // 〇と×が同じ陣営に付く行は矛盾している（行の読み違い）。どちらも信用しない。
  if ([...winners].some((w) => w !== null && losers.has(w))) return null;
  if (winners.size === 1 && !winners.has(null)) return [...winners][0];
  if (!winners.size && losers.size === 1 && !losers.has(null) && sides.length === 2) {
    return 1 - [...losers][0];
  }
  return null;
}
