// スターダムアダプタ。結果ページは DDT と同じく 1 枚に全試合が並ぶが、
// 見出しが「第N試合」形式とは限らず、試合の終わりに必ず
// 「試合レポートを見る」が入る。ブロックの切り方はこちらを使う。
import { decisionFrom } from '../core/decision.mjs';
import { sinceFromEnv, monthsFrom } from '../core/since.mjs';
import { isExternalName } from '../core/external.mjs';

export const PROMOTION = 'stardom';

const BASE = 'https://wwr-stardom.com';

// 試合の終わりを示す行。これでブロックを切る。
const MATCH_END = '試合レポートを見る';

// 選手名ではない行。
// 【王者】【BLUE STARS-A 2位】のような角括弧のラベルと、
// 「決勝トーナメント1回戦①の勝者」のような枠の説明を落とす。
// 「≪王者≫」「≪挑戦者組≫」も同じ（王座戦の陣営ラベル。名前として拾うと
// 解決できない null が陣営に混ざり、人数が合わず matchType が崩れる）。
const LABEL = /^(WIN|LOSE|DRAW|VS|【.*】|[≪《＜<].*[≫》＞>]|.*の勝者|※.*)$/;

// 記事の本文（第1ブロックの手前に大会の総括や選手のコメントが並ぶ）。選手名・
// 見出しは短く、句読点やカギ括弧を含まない。ブロック先頭のこの形の行は
// 試合の一部ではないので読み飛ばす（「残り2週間、楽しみにしていてください」
// のような短いコメント行も、句読点とカギ括弧で本文と判定できる）。
const PROSE_MIN_LENGTH = 40;
const isProse = (l) => l.length >= PROSE_MIN_LENGTH || /[。、「」]/.test(l);

// 星取の注記「GORI N' ROSES（3勝2敗1分＝7点）」。決まり手ではない。
const STANDINGS_RE = /[（(]\d+勝\d+敗.*＝\d+点[）)]/;

// 時間切れ引き分けは「15分」と秒なしで書かれる。秒は 0 とみなす（推測ではなく
// 制限時間ちょうどという意味）。
// 秒だけの短い試合（「11秒」）もある。分なし秒ありも時間として受ける。
const DURATION_RE = /^(?:(\d+)分(?:(\d+)秒)?|(\d+)秒)$/;
const EVENT_ID_RE = /\/event\/([^/]+)\/?$/;

// 今後の興行を何か月ぶん見るか。スターダムは直前まで発表しないので、
// 増やしても取れる件数はほとんど変わらない。取得ページ数だけが増える。
const SCHEDULE_MONTHS = 3;

/** 当月から n か月ぶんの YYYYMM。基準日は listTargets から渡す（テストのため） */
function scheduleMonths(n, today) {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: n }, (_, i) => {
    const d = new Date(y, m - 1 + i, 1);
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
}

// slug は日付で始まる（20260906_korakuen）。過去の興行をここで落とさないと、
// 結果一覧の 1 ページ目から溢れた古い興行のページを毎日取りに行くことになる。
// 日付で始まらない slug は判断できないので残す（黙って落とさない）。
const SLUG_DATE_RE = /^(\d{4})(\d{2})(\d{2})_/;

// slug の日付が since より前か（月で引くので since の月の初めの興行が混じる）
function isBefore(id, since) {
  const m = SLUG_DATE_RE.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}` < since : false;
}

function isPast(id, today) {
  const m = SLUG_DATE_RE.exec(id);
  return m ? `${m[1]}-${m[2]}-${m[3]}` < today : false;
}

/** @returns {Promise<Target[]>} */
export async function listTargets(fetcher, today = new Date().toISOString().slice(0, 10), since = sinceFromEnv()) {
  const idsFrom = (links) => [...new Set(links.flatMap((href) => EVENT_ID_RE.exec(href)?.[1] ?? []))];

  const resultIds = idsFrom(await fetcher.fetchLinks(`${BASE}/results/`));
  const results = resultIds.map((id) => ({ id, url: `${BASE}/event/${id}/`, kind: 'result' }));

  // 開催前と開催後で URL が同じなので、結果一覧に出ているものは result、
  // 出ていないものが今後の興行になる。
  // /schedule/ は既定だと当月しか返さないが、?ym=YYYYMM で月を送れる。
  //
  // 結果一覧（/results/）は直近の 2 件ほどしか返さない（ページ送りも無い）。
  // 一括収集（COLLECT_SINCE）では、/schedule/?ym= が過去の月も返すことを使い、
  // since の月から今後 3 か月までを引く。since 以降の過去の興行は、結果一覧に
  // 無くても結果ページとして取る（開催前と開催後で URL が同じ）。
  const seen = new Set(resultIds);
  const extra = [];
  const months = since
    ? monthsFrom(since, today, SCHEDULE_MONTHS - 1)
    : scheduleMonths(SCHEDULE_MONTHS, today);
  for (const ym of months) {
    for (const id of idsFrom(await fetcher.fetchLinks(`${BASE}/schedule/?ym=${ym}`))) {
      if (seen.has(id)) continue;
      const past = isPast(id, today);
      if (past && !since) continue;
      if (since && SLUG_DATE_RE.test(id) && isBefore(id, since)) continue;
      seen.add(id);
      extra.push({ id, url: `${BASE}/event/${id}/`, kind: past ? 'result' : 'schedule' });
    }
  }

  return [...results, ...extra];
}

/** @returns {Promise<string>} */
export function fetchRaw(fetcher, target) {
  return fetcher.fetchText(target.url);
}

/**
 * @param {string} raw スナップショットの生テキスト
 * @param {Target} target
 * @returns {{ event: RawEvent, unparsed: string[] }}
 */
export function parse(raw, target) {
  const parsed = parseResult(raw, target);
  if (target.kind !== 'schedule') {
    // 試合の載っていない結果ページ（記者会見・ファンミーティング・撮影会など）は
    // 興行として入れない。他団体参戦の印があるものは試合が載らないのが普通なので入れる。
    // 取りこぼし（unparsed）が残るものは試合があるはずなので、ここでは落とさない。
    if (!parsed.event.matches.length && !parsed.event.externalEvent && !parsed.unparsed.length) {
      return { event: null, unparsed: [], skipped: 'no-matches' };
    }
    return parsed;
  }

  // 開催前。日時・会場・大会名は同じ書式で載る。カードは第N試合の番号を
  // 持たないので、ページに載っている順に番号を振る。番号が結果ページと
  // ずれても、暫定カードは結果が入る時点で丸ごと差し替わる（merge.mjs）。
  return {
    event: { ...parsed.event, matches: parseAnnouncedCard(lines(raw)), attendance: null },
    unparsed: [],
  };
}

const lines = (raw) => raw.split('\n').map((s) => s.trim());

// 開催前の対戦カード。「チケット詳細はこちら」と「VIEW ALL」の間に並ぶ。
const CARD_START = 'チケット詳細はこちら';
const CARD_END = 'VIEW ALL';

// 陣営の区切り。
const CARD_VS = 'VS';

// 見出し。「シングルマッチ」「◯◯選手権試合」。試合名の語彙は興行ごとに
// 増えるので列挙せず、行末が試合形式の書き方であることで判定する
// （DDT の見出し判定と同じ考え方）。
const CARD_HEAD_RE = /(?:マッチ|試合)$/;

// 王座戦の見出しだけ titleName にする。
const TITLE_RE = /選手権試合$/;

// 「≪王者≫」「≪王者組≫」「挑戦者組」。実データでは挑戦者側だけ ≪≫ が
// 付いていないことがあり、括弧の有無が揺れる。選手名ではないので落とす。
// 想定外のラベルが来ても選手名として alias 解決に失敗し unresolved に出る。
const CARD_LABEL_RE = /^[≪《<＜]?(?:王者|挑戦者)組?[≫》>＞]?$/;

const MATCH_TYPE_BY_SIZE = { 1: 'singles', 2: 'tag', 3: 'six-man-tag', 4: 'eight-man-tag' };

function parseAnnouncedCard(all) {
  const from = all.indexOf(CARD_START);
  const to = all.indexOf(CARD_END);
  if (from === -1 || to === -1 || to <= from) return [];

  const body = all.slice(from + 1, to).filter(Boolean);
  const matches = [];
  let head = null;
  let block = [];

  const flush = () => {
    if (head === null) return;
    const match = buildAnnouncedMatch(head, block, matches.length + 1);
    if (match) matches.push(match);
    block = [];
  };

  for (const l of body) {
    if (CARD_HEAD_RE.test(l)) { flush(); head = l; continue; }
    block.push(l);
  }
  flush();
  return matches;
}

function buildAnnouncedMatch(head, block, order) {
  const sides = [];
  let current = [];
  for (const l of block) {
    if (l === CARD_VS) { sides.push(current); current = []; continue; }
    if (CARD_LABEL_RE.test(l)) continue;
    current.push(l);
  }
  sides.push(current);

  const named = sides.filter((s) => s.length);
  if (named.length < 2) return null;

  const size = named[0].length;
  const matchType = named.length > 2
    ? 'multi-man'
    : (MATCH_TYPE_BY_SIZE[size] ?? 'multi-man');

  return {
    order,
    segment: 'card',
    matchType,
    sides: named.map((names) => ({ names, teamName: null })),
    titleName: TITLE_RE.test(head) ? head : null,
    timeLimitMinutes: null,   // 開催前のページには載らない
    result: null,             // 試合前。スキーマ上も null
    confirmed: true,          // カードは公式発表済み
    notes: null,
  };
}

function parseResult(raw, target) {
  const lines = raw.split('\n').map((s) => s.trim());
  const unparsed = [];

  const date = parseDate(lines);

  const matches = [];
  for (const raw of splitMatches(lines)) {
    const { blocks, orphan } = splitRematch(raw);
    for (const block of blocks) {
      const parsed = parseMatch(block, matches.length + 1);
      if (parsed) matches.push(parsed);
      else unparsed.push(block.join('\n'));
    }
    if (orphan) unparsed.push(orphan.join('\n'));
  }

  const event = {
    eventId: date ? `stardom-${date.replaceAll('-', '')}-0` : null,
    promotionSlug: PROMOTION,
    name: parseName(lines),
    series: null,
    date,
    doorsOpen: null,   // 結果ページには無い。スケジュール側で埋める
    bellTime: null,
    venueName: parseVenue(lines),
    venueSlug: null,   // 会場名 -> slug の解決は resolve 段の仕事
    attendance: parseAttendance(lines),
    confirmed: true,
    officialUrl: target.url,
    sources: [],       // run.mjs が retrievedAt 付きで足す
    matches,
  };
  if (isExternalName(event.name)) event.externalEvent = true;
  return { event, unparsed };
}

// 公式は「2026年8月18日（火）」と曜日つきで書く。
function parseDate(lines) {
  for (const l of lines) {
    const m = /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(l);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  }
  return null;
}

const afterLabel = (lines, label) => {
  const i = lines.indexOf(label);
  return i === -1 ? null : (lines.slice(i + 1, i + 4).find(Boolean) ?? null);
};

const parseVenue = (lines) => afterLabel(lines, '会場');

// 開催前のページは「日時」ではなく「日程」と書くものがある。どちらも大会名の
// 直後に来るので、先に見つかったほうを錨にする。
function parseName(lines) {
  const i = lines.findIndex((l) => l === '日時' || l === '日程');
  if (i !== -1) {
    for (let j = i - 1; j >= 0 && j > i - 5; j--) if (lines[j]) return lines[j];
  }
  // 錨のラベルが無いページは、公式のパンくず「TOP 大会名」から取る（推測ではなく
  // 公式の別の表記）。取れなければ null のまま、検証が落とす。
  const crumb = lines.find((l) => /^TOP\s+\S/.test(l));
  return crumb ? crumb.replace(/^TOP\s+/, '') : null;
}

// 「1610人　超満員札止め」のように注記が付く。数字だけを採る。
function parseAttendance(lines) {
  const l = afterLabel(lines, '観衆');
  const m = l && /^([\d,]+)\s*人/.exec(l);
  return m ? Number(m[1].replaceAll(',', '')) : null;
}

// 「試合レポートを見る」で切る。最初のブロックはヘッダを含むので、
// 「チケット詳細はこちら」より後だけを対象にする。
function splitMatches(lines) {
  const start = lines.findIndex((l) => l === 'チケット詳細はこちら');
  const body = lines.slice(start === -1 ? 0 : start + 1);
  const blocks = [];
  let cur = [];
  for (const l of body) {
    if (l === MATCH_END) {
      if (cur.some(Boolean)) blocks.push(cur);
      cur = [];
      continue;
    }
    // ブロック先頭の本文は捨てる（見出しより前なので、試合の中身ではない）。
    if (!cur.some(Boolean) && l && isProse(l)) continue;
    cur.push(l);
  }
  return blocks;
}

// 1 ブロック（「試合レポートを見る」から次まで）に、短い決着の後ろへ再試合が
// 続くことがある（時間 → 決まり手 → 注記 → 次の見出し・陣営・時間）。最初の
// 時間だけ読むと再試合が黙って消えるので、最初の時間より後ろの最初の VS から
// 見出しまで遡って、そこから次の試合として切り出す（再帰で 3 試合以上も扱う）。
// 見出しの手前は決まり手（：）・※ 注記・本文のどれかで区切られている。
// 2 つ目の時間があるのに切り出せないときは orphan として返し、取りこぼしに回す。
function splitRematch(block) {
  const d = block.findIndex((l) => DURATION_RE.test(l));
  if (d === -1) return { blocks: [block], orphan: null };
  const v = block.findIndex((l, k) => k > d && l === 'VS');
  if (v === -1) {
    const rest = block.slice(d + 1);
    return rest.some((l) => DURATION_RE.test(l))
      ? { blocks: [block.slice(0, d + 1)], orphan: rest }
      : { blocks: [block], orphan: null };
  }
  let k = v - 1;
  while (k > d && !(block[k] && (block[k].includes('：') || block[k].startsWith('※') || isProse(block[k])))) k--;
  const start = block.findIndex((l, i) => i > k && l);
  if (start === -1 || start >= v) return { blocks: [block], orphan: null };
  const tail = splitRematch(block.slice(start));
  return { blocks: [block.slice(0, k + 1), ...tail.blocks], orphan: tail.orphan };
}

function parseMatch(block, order) {
  const headingIdx = block.findIndex(Boolean);
  // 時間はこの試合のブロックの中だけで読む。ブロックは「試合レポートを見る」で
  // 切ってあるので、時間の記載が無い試合が次の試合の時間を拾うことはない。
  const durIdx = block.findIndex((l) => DURATION_RE.test(l));
  const dm = durIdx === -1 ? null : DURATION_RE.exec(block[durIdx]);
  const durationSeconds = dm ? Number(dm[1] ?? 0) * 60 + Number(dm[2] ?? dm[3] ?? 0) : null;

  // 時間が無いときは、決まり手の行（「選手名：技名」）か ※ 注記の手前までが陣営。
  // 時間も無く陣営も 2 つ取れないブロックは試合ではないので取りこぼしに回す。
  const sidesEnd = durIdx !== -1 ? durIdx : endOfSides(block, headingIdx);

  // ブロックの先頭は試合名。選手名ではない。
  const heading = block[headingIdx] ?? '';
  // 開催前のカードと同じく「…選手権試合」をそのまま持つ。data/ の既存値は
  // すべてこの形で、「選手権試合」を落とすと毎回 titleName が conflict になる。
  const titleName = /選手権試合/.test(heading)
    ? heading.replace(/(選手権試合).*$/, '$1').trim() || null
    : null;

  const { sides, winnerSideIndex, winners, hasDraw } = parseSides(block.slice(headingIdx + 1, sidesEnd));
  if (sides.length < 1) return null;
  if (durIdx === -1 && sides.length < 2) return null;

  // 決まり手は「選手名：技名」の形。技名だけを採る。
  // 時間切れ引き分けは決まり手の行が無く、次の行は星取（リーグ戦）や次の試合。
  const afterTime = durIdx !== -1
    ? (block.slice(durIdx + 1).find(Boolean) ?? '')
    : (block.slice(sidesEnd).find((l) => l.includes('：')) ?? '');
  const finishLine = STANDINGS_RE.test(afterTime) ? '' : afterTime;
  const finishText = finishLine.includes('：')
    ? finishLine.slice(finishLine.indexOf('：') + 1).trim()
    : (finishLine || null);

  // 公式が複数の陣営に WIN を付ける試合（ダブル首固めなど）は、陣営の勝敗の
  // モデルで表せない。単一の勝者にせず、公式の表示を notes に残す。
  if (winners.length > 1) {
    return {
      order,
      matchType: null,
      sides,
      titleName,
      timeLimitMinutes: null,
      result: null,
      notes: doubleWinNotes(winners, durationSeconds, finishText),
    };
  }

  // 勝敗・引き分け・時間・決まり手のどれも載っていない試合は、結果を作らない
  // （decision unknown の結果は勝者なしで validate に落ちる）。対戦カードだけ置く。
  if (durIdx === -1 && winnerSideIndex === null && !hasDraw && !finishText) {
    return { order, matchType: null, sides, titleName, timeLimitMinutes: null, result: null, notes: null };
  }

  return {
    order,
    matchType: null, // sides の人数から run.mjs 側で決める
    sides,
    titleName,
    timeLimitMinutes: null, // 結果ページには載らない
    result: { winnerSideIndex, decision: resultDecision(winnerSideIndex, hasDraw, finishText, dm), finishText: finishText || null, durationSeconds },
    notes: null,
  };
}

// 時間が無いブロックで、陣営の部分の終わり（決まり手の行か ※ 注記）。
function endOfSides(block, headingIdx) {
  const i = block.findIndex((l, k) => k > headingIdx && (l.includes('：') || l.startsWith('※')));
  return i === -1 ? block.length : i;
}

function formatDuration(sec) {
  if (sec === null) return '試合時間の記載なし';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s ? `${m}分${s}秒` : `${m}分`;
}

// 既存の手入力の notes と同じ書式にする（食い違いを conflict にしないため）。
function doubleWinNotes(winners, durationSeconds, finishText) {
  return [
    formatDuration(durationSeconds),
    `${winners.join('と')}${finishText ? `の${finishText}` : ''}`,
    `公式は${winners.length}名の勝利表示で、単一の勝者は記録しない`,
  ].join('。') + '。';
}

// WIN/LOSE は名前の後ろに出る。VS で陣営を切り替える。
function parseSides(lines) {
  const sides = [{ names: [], teamName: null }];
  const outcome = [null];
  let cur = 0;

  for (const l of lines) {
    if (!l) continue;
    if (l === 'VS') {
      sides.push({ names: [], teamName: null });
      outcome.push(null);
      cur = sides.length - 1;
      continue;
    }
    if (l === 'WIN' || l === 'LOSE' || l === 'DRAW') {
      outcome[cur] ??= l;
      continue;
    }
    if (LABEL.test(l)) continue;
    sides[cur].names.push(l);
  }

  const winnerSideIndex = outcome.indexOf('WIN');
  const winners = sides.filter((_, i) => outcome[i] === 'WIN').map((s) => s.names.join('＆'));
  return {
    winners,
    sides: sides.filter((s) => s.names.length > 0),
    winnerSideIndex: winnerSideIndex === -1 ? null : winnerSideIndex,
    hasDraw: outcome.includes('DRAW'),
  };
}

// 勝者がいて決まり手が読めなければ unknown のまま（人間に回す）。勝者がいない
// 試合は DRAW の表示が根拠で、時間が「N分」と秒なしなら時間切れ、それ以外は
// 引き分け。勝者なしで draw 系以外の decision を持つ result は検証器に落ちる。
function resultDecision(winnerSideIndex, hasDraw, finishText, durationMatch) {
  if (winnerSideIndex === null && hasDraw) {
    return durationMatch[2] === undefined ? 'time-limit-draw' : 'draw';
  }
  return decisionFrom(finishText);
}
