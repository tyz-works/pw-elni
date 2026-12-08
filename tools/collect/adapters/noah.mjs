// プロレスリング・ノアのアダプタ。結果も開催前も同じ詳細ページ（/schedule/{id}/）で、
// 日時・会場・観衆・対戦カードが 1 枚に載る。LLM 段は使わない。
//
// 公式は Accept-Language で日英を出し分ける。既定（en-US）だと本文が英訳されて
// 選手名・会場名が英語表記になり alias に当たらないので、日本語ロケールで取る。
//
// 陣営と勝敗は innerText に出ない（名前が縦に並ぶだけ。○× も画像のアイコン）。
// DOM では試合 = .c-match-wrap、陣営 = .c-match-item、勝者の印 = svg の aria-label なので、
// fetchRaw がそこだけ構造を読み出して本文の後ろに節として足す。
// 対戦カードの掲載順はメインが先頭で、ダークマッチも末尾に載る（parse で反転する）。
// スナップショットから先は、これまでどおりテキストの解析で完結する。

import { decisionFrom } from '../core/decision.mjs';

export const PROMOTION = 'noah';

// 取得時のブラウザ設定（run.mjs が createFetcher に渡す）。
export const fetcherOptions = { locale: 'ja-JP' };

const BASE = 'https://www.noah.co.jp';

// 結果一覧（/result/）も今後の一覧（/schedule/）も、興行ごとの詳細ページ
// /schedule/{id}/ へのリンクを持つ。開催前と開催後で URL が同じ。
const EVENT_ID_RE = /\/schedule\/(\d+)\/?$/;

/** @returns {Promise<Target[]>} */
export async function listTargets(fetcher) {
  const idsFrom = (links) => [...new Set(links.flatMap((href) => EVENT_ID_RE.exec(href)?.[1] ?? []))];
  const target = (id, kind) => ({ id, url: `${BASE}/schedule/${id}/`, kind });

  // /result/ は今年の全興行を 1 ページに並べる（年の切り替えは別ページ）。
  const resultIds = idsFrom(await fetcher.fetchLinks(`${BASE}/result/`));
  const seen = new Set(resultIds);
  // /schedule/ はこれから開催のもの。結果一覧にも出ている id は結果として扱う。
  const scheduleIds = idsFrom(await fetcher.fetchLinks(`${BASE}/schedule/`)).filter((id) => !seen.has(id));

  return [
    ...resultIds.map((id) => target(id, 'result')),
    ...scheduleIds.map((id) => target(id, 'schedule')),
  ];
}

// ---- DOM から対戦カードを読む ----------------------------------------------

const CARD_SECTION = '=== pw-elni: 対戦カード（DOM から） ===';

// ページの中で動く。外側の変数は参照できない。HTML は返さない。
// 試合のクラス名（c-match-*）に依存する。公式が作り直して 0 件になった場合は
// 結果ページなら parse が「節が空」として取りこぼしに上げる。
const EXTRACT_CARD = () => {
  const text = (el) => (el?.textContent ?? '').trim();
  return [...document.querySelectorAll('.c-match-wrap')].map((wrap) => ({
    name: text(wrap.querySelector('.c-match-name')),
    sides: [...wrap.querySelectorAll('.c-match-item')].map((item) => ({
      names: [...item.querySelectorAll('.c-match-person-name')].map(text).filter(Boolean),
      // ○ / × / ''。タッグでは決めた 1 人にだけ付き、他の選手のアイコンは
      // 空のラベルで並ぶので、陣営の中の全アイコンから拾う。
      mark: (() => {
        const labels = [...item.querySelectorAll('.c-match-result-icon')]
          .map((i) => i.getAttribute('aria-label') ?? '');
        return labels.includes('○') ? '○' : (labels.includes('×') ? '×' : '');
      })(),
    })),
    finish: (wrap.querySelector('.c-match-finish')?.innerText ?? '')
      .split('\n').map((l) => l.trim()).filter(Boolean),
  }));
};

// 節の書式（タブ区切り）:
//   試合<TAB>見出し
//   陣営<TAB>印<TAB>名前<TAB>名前…      印は ○ × -
//   結果<TAB>1 行
export function renderCardSection(matches) {
  const out = [CARD_SECTION];
  for (const m of matches ?? []) {
    out.push(`試合\t${m.name}`);
    for (const s of m.sides) out.push(['陣営', s.mark || '-', ...s.names].join('\t'));
    for (const l of m.finish) out.push(`結果\t${l}`);
  }
  return `${out.join('\n')}\n`;
}

/** @returns {Promise<string>} */
export async function fetchRaw(fetcher, target) {
  const { text, data } = await fetcher.fetchWithDom(target.url, EXTRACT_CARD);
  return `${text}\n\n${renderCardSection(data)}`;
}

// ---- 解析 ------------------------------------------------------------------

const lines = (raw) => raw.split('\n').map((s) => s.replaceAll('﻿', '').trim());

// 「2026年12月06日（日）」。見出しにも同じ形が出るので、ラベルの直後だけを見る。
function parseDate(all) {
  const l = afterLabel(all, '日程');
  const m = l && /^(\d{4})年(\d{1,2})月(\d{1,2})日/.exec(l);
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}

// ラベルの次の非空行。
function afterLabel(all, label) {
  const i = all.indexOf(label);
  return i === -1 ? null : (all.slice(i + 1, i + 4).find(Boolean) ?? null);
}

// 「13:00 ＊ダークマッチ14:40開始」のように注記が続くことがある。先頭の時刻だけを採る。
const TIME_RE = /^(\d{1,2}):(\d{2})/;
const timeAfter = (all, label) => {
  const l = afterLabel(all, label);
  const m = l && TIME_RE.exec(l);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};

// 大会名は「日程」ラベルの直前の行。
function parseName(all) {
  const i = all.indexOf('日程');
  for (let j = i - 1; j >= 0 && j > i - 4; j--) if (all[j]) return all[j];
  return null;
}

// 「1,289人」。観衆が無い（開催前）なら null。
function parseAttendance(all) {
  const l = afterLabel(all, '観衆');
  const m = l && /^([\d,]+)\s*人/.exec(l);
  return m ? Number(m[1].replaceAll(',', '')) : null;
}

// 節を読んで試合ブロックの配列にする。
function readSection(all) {
  const from = all.indexOf(CARD_SECTION);
  if (from === -1) return null;
  const blocks = [];
  for (const l of all.slice(from + 1)) {
    if (!l) continue;
    const [kind, ...rest] = l.split('\t');
    if (kind === '試合') blocks.push({ name: rest.join('\t'), sides: [], finish: [] });
    else if (!blocks.length) continue;
    // 「with タダスケ」はセコンド。出場者ではない（DDT の「with …」ラベルと同じ扱い）。
    else if (kind === '陣営') blocks.at(-1).sides.push({ mark: rest[0], names: rest.slice(1).filter((n) => !SECOND_RE.test(n)) });
    else if (kind === '結果') blocks.at(-1).finish.push(rest.join('\t'));
  }
  return blocks;
}

// 「193秒」「36分35秒」「60分」。
const DURATION_RE = /^(?:(\d+)分)?(?:(\d+)秒)?$/;
function durationOf(line) {
  const m = DURATION_RE.exec(line);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  return Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
}

// 決着の語彙は core/decision.mjs に任せる（団体をまたいで同じ扱い）。noah 独自の例外は持たない。
const decisionOf = decisionFrom;

const DRAWISH = new Set(['draw', 'time-limit-draw', 'no-contest']);

// 公式の決まり手は「技名 → フォールの種類」か、技名だけ。
// 矢印があれば技名は左、決着の種類は右。
function splitFinish(line) {
  const m = /^(.*?)\s*[→＞>]\s*(.+)$/.exec(line);
  return m ? { move: m[1].trim(), how: m[2].trim() } : { move: line, how: line };
}

function timeLimitOf(name) {
  const m = /(\d+)分/.exec(name);
  return m ? Number(m[1]) : null;
}

// 王座戦は見出しに「◯◯選手権試合」が入る。他団体のデータに合わせて見出しの
// 語尾までを王座名にする（「GHC200選手権試合」）。
const TITLE_RE = /選手権試合|王座決定戦|王座戦/;
const titleOf = (name) => (TITLE_RE.test(name) ? name.split('／')[0].trim() : null);

// 試合ではないブロック。進行表に出る「休憩中」。
// セコンドの表記。
const SECOND_RE = /^with\s/i;

const NOT_A_MATCH = /^(休憩中)$/;

// 「ダークマッチ・タッグマッチ　※ダークマッチは14:40試合開始」。見出しの先頭で判定する。
const DARK_RE = /^ダークマッチ/;

function buildMatch(block, order, segment, isResult) {
  const marks = block.sides.map((s) => s.mark);
  const winners = marks.flatMap((m, i) => (m === '○' ? [i] : []));
  if (winners.length > 1) return { problem: '勝者の印が複数の陣営に付いている' };

  let result = null;
  if (isResult) {
    const finish = block.finish.filter((l) => !l.startsWith('※'));
    const durations = finish.map(durationOf).filter((d) => d !== null);
    if (!durations.length) return { problem: '結果欄から時間を取れない' };

    let decision;
    let finishText;
    let durationSeconds;
    if (durations.length > 1) {
      // アイアンマンマッチ等。フォールごとの経過で、総時間も決着の種類も
      // 一続きの値としては載らない。推測せず unknown / null にする
      // （勝敗は ○× から取れる）。
      decision = 'unknown';
      finishText = null;
      durationSeconds = null;
    } else {
      const body = finish.find((l) => durationOf(l) === null) ?? '';
      const { move, how } = splitFinish(body);
      decision = decisionOf(how);
      finishText = move || null;
      durationSeconds = durations[0];
    }

    // 勝者の印が無いのは引き分け・無効試合のとき。それ以外で印が無いなら、
    // 勝者を推測して埋めない。
    if (!winners.length && !DRAWISH.has(decision)) return { problem: '勝者の印が無い' };
    result = { winnerSideIndex: winners[0] ?? null, decision, finishText, durationSeconds };
  }

  return {
    match: {
      order,
      segment,
      matchType: null, // 陣営の人数から run.mjs 側で決める
      sides: block.sides.map((s) => ({ names: s.names, teamName: null })),
      titleName: titleOf(block.name),
      timeLimitMinutes: timeLimitOf(block.name),
      result,
      notes: null,
    },
  };
}

/**
 * @param {string} raw スナップショットの生テキスト
 * @param {Target} target
 * @returns {{ event: RawEvent, unparsed: string[] }}
 */
export function parse(raw, target) {
  const all = lines(raw);
  const isResult = target.kind !== 'schedule';
  const date = parseDate(all);
  const unparsed = [];
  const matches = [];

  const blocks = readSection(all);
  if (blocks === null) {
    // 節が無い＝DOM の読み出しに失敗した（古い形式のスナップショットなど）。
    // 陣営を推測して作らず、取りこぼしとして上げる。
    if (isResult) unparsed.push('(対戦カードの節が無い)');
  } else if (isResult && !blocks.length) {
    unparsed.push('(対戦カードが 0 件)');
  }

  // 公式の掲載順はメインが先頭で、ダークマッチが末尾（DDT と同じ）。反転すると
  // 開催順（ダークマッチ → 第 1 試合 → … → メイン）になるので、その順に連番を振る。
  // order は segment ごとの連番（njpw の dark と同じ形）。
  // 番号は「組めた試合の連番」ではなく「番組表の位置」で振る。休憩中以外は、組めなくても
  // 出場 1 名の告知枠でも番号を消費する。消費しないと以降の試合が繰り上がり、
  // 別の試合の番号になる（DDT と同じ不変条件）。
  const nextOrder = { card: 0, dark: 0 };
  for (const block of [...(blocks ?? [])].reverse()) {
    if (NOT_A_MATCH.test(block.name)) continue;
    const segment = DARK_RE.test(block.name) ? 'dark' : 'card';
    nextOrder[segment] += 1;
    const order = nextOrder[segment];

    // 陣営が 2 つ未満のブロックは試合として組めない（「女子プロレス / MIRAI」のような
    // 出演の告知）。開催前は黙って飛ばし、結果では取りこぼしとして人間に上げる。
    if (block.sides.length < 2 || block.sides.some((s) => !s.names.length)) {
      if (isResult) unparsed.push([block.name, ...block.sides.flatMap((s) => s.names)].join('\n'));
      continue;
    }
    const { match, problem } = buildMatch(block, order, segment, isResult);
    if (match) matches.push(match);
    else unparsed.push(`${block.name}\n(${problem})`);
  }

  const event = {
    eventId: date ? `${PROMOTION}-${date.replaceAll('-', '')}-0` : null,
    promotionSlug: PROMOTION,
    name: parseName(all),
    series: null,
    date,
    doorsOpen: timeAfter(all, '開場'),
    bellTime: timeAfter(all, '開始'),
    venueName: afterLabel(all, '会場'),
    venueSlug: null, // 会場名 -> slug の解決は resolve 段の仕事
    attendance: parseAttendance(all),
    confirmed: true,
    officialUrl: target.url,
    sources: [], // run.mjs が retrievedAt 付きで足す
    matches,
  };
  return { event, unparsed };
}
