// 興行 ID の連番（{promotion}-{YYYYMMDD}-{seq}）を決める。連番を決める場所はここ 1 か所。
// アダプタが返す eventId の seq は暫定（常に 0）で、run.mjs がここの結果で上書きする。
//
// 同じ団体・同じ日に複数の興行があるとき、既存の興行と突き合わせて
//   - 同じ興行なら同じ ID（再実行しても入れ替わらない）
//   - 別の興行なら新しい seq（既存の ID は付け替えない）
// にする。決められないときは推測で合体も分割もせず、書かずに理由を返す。
//
// **書かれる ID は処理順に依存しない。** 1 件ずつ決めて積んでいくと、同じ日の新規 2 興行の
// どちらが -0 になるかがスナップショットの列挙順（ファイルシステム依存）で決まってしまう。
// そこで 1 日分をまとめて受け取り、2 段で決める:
//   1. planDay     — 日の全件を見て「既存のどれか / 新規 / 捨てる / 重複 / 決められない」に分ける
//   2. allocateNew — 新規のうち実際に書くものだけに、開始時刻 → 取得元 URL の順で seq を振る
// 書かれない興行（取りこぼし・検証落ち）は seq を取らない。欠番を作らないため。
//
// 突き合わせに使うのは公式の識別子だけ: 取得元 URL・会場・開始時刻・大会名。
// ファイル I/O もネットワークも呼ばない純関数。
import { normalize, resolve as resolveName } from './aliases.mjs';
import { isExternalName } from './external.mjs';

const norm = (s) => (s?.trim() ? normalize(s) : null);

/**
 * 突き合わせ用の識別子（アダプタの RawEvent 由来）。
 * 会場は「解決できた slug」と「公式の表記」の両方を鍵にする。片方だけだと、
 * 後から会場を登録して slug に変わったときに同じ会場が別物に見える。
 */
export function identityOf(rawEvent, { url, kind, venueIndex }) {
  const rawVenue = rawEvent.venueName?.trim() || null;
  const slug = rawVenue ? resolveName(rawVenue, venueIndex) : null;
  return {
    name: norm(rawEvent.name),
    bellTime: rawEvent.bellTime ?? null,
    venueKeys: [slug, rawVenue ? `name:${norm(rawVenue)}` : null].filter(Boolean),
    urls: url ? [url] : [],
    // 結果ページ由来か。結果の大会名は確定した公式の表記なので、名前の違いを別興行の根拠にできる。
    final: kind === 'result',
    // 他団体参戦の印。同日の本興行より後ろに番号を振る（本興行が -0 を失わないため）。
    external: rawEvent.externalEvent === true || isExternalName(rawEvent.name),
  };
}

// 既存ファイルの興行 → 識別子。結果（勝敗）が入っているものは結果由来とみなす。
function identityOfExisting(e) {
  return {
    eventId: e.eventId,
    name: norm(e.name),
    bellTime: e.bellTime ?? null,
    venueKeys: [e.venueSlug, e.venueName ? `name:${norm(e.venueName)}` : null].filter(Boolean),
    urls: (e.sources ?? []).map((s) => s.url),
    final: (e.matches ?? []).some((m) => m.result),
    // 印を付ける前に収集した既存（大会名が【他団体参戦】で始まるもの）も他団体参戦として扱う
    external: e.externalEvent === true || isExternalName(e.name),
  };
}

/** 対称な比較（compare(a, b) === compare(b, a)）。 @returns {'same' | 'different' | 'unknown'} */
function compare(a, b) {
  // 公式の見出しの印（他団体参戦）が違う 2 ページは別の興行。本興行と他団体への参戦が
  // 同じ日にあっても、会場・時刻・大会名が読めないからといって合体も保留もしない。
  // 取得元 URL より先に見る: 印を付ける前の収集で、他団体参戦のページが同日の本興行の
  // sources に混ざっている既存がある（その URL で本興行と「同じ」にしない）。
  if (a.external !== b.external) return 'different';
  if (a.urls.some((u) => b.urls.includes(u))) return 'same';
  const venueKnown = a.venueKeys.length > 0 && b.venueKeys.length > 0;
  const venueSame = venueKnown && a.venueKeys.some((k) => b.venueKeys.includes(k));
  if (venueKnown && !venueSame) return 'different';
  if (a.bellTime && b.bellTime && a.bellTime !== b.bellTime) return 'different';
  if (a.name && b.name) {
    if (a.name === b.name) return 'same';
    // 結果ページ同士の大会名は確定した表記。違えば別の興行。
    // どちらかが開催前の暫定なら、名前が後から変わっただけかもしれないので決めない。
    if (a.final && b.final) return 'different';
  }
  if (venueSame && a.bellTime && a.bellTime === b.bellTime) return 'same';
  return 'unknown';
}

const seqOf = (eventId) => Number(/-(\d+)$/.exec(eventId)?.[1] ?? -1);
const dayPrefix = (promotionSlug, date) => `${promotionSlug}-${date.replaceAll('-', '')}-`;

// 決定的な並び: 結果 → スケジュール、本興行 → 他団体参戦、開始時刻の早い順（不明は後ろ）、取得元 URL、key。
// 入力の順は使わない。
function byStableOrder(a, b) {
  const t = (x) => x.identity.bellTime ?? '￿';
  const u = (x) => x.identity.urls[0] ?? '￿';
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return Number(b.identity.final) - Number(a.identity.final)
    || Number(a.identity.external) - Number(b.identity.external)
    || cmp(t(a), t(b))
    || cmp(u(a), u(b))
    || cmp(String(a.key), String(b.key));
}

/**
 * 1 日分（同じ団体・同じ日）の興行をまとめて分類する。結果は入力の順に依存しない。
 *
 * @param {object} args
 * @param {string} args.promotionSlug
 * @param {string} args.date  YYYY-MM-DD
 * @param {{key: string, identity: ReturnType<typeof identityOf>}[]} args.items  今回取り込む興行（その日の全件）
 * @param {object[]} args.existing  data/ にある同じ団体・同じ日の興行ファイルの中身
 * @returns {Map<string,
 *     {action: 'existing', eventId: string}     // 既存の興行。その ID に書く
 *   | {action: 'new'}                           // 新しい興行。書くなら allocateNew で seq を取る
 *   | {action: 'skip', of: string}              // 同じ興行の結果がある開催前スケジュール。捨てる
 *   | {action: 'duplicate', of: string}         // 同じ興行の結果ページが別にある。of は採った側
 *   | {action: 'ambiguous', message: string}>}  // 決められない。書かずにレポートへ
 */
export function planDay({ promotionSlug, date, items, existing }) {
  const prefix = dayPrefix(promotionSlug, date);
  const cands = existing.filter((e) => e.eventId.startsWith(prefix)).map(identityOfExisting);
  const sorted = [...items].sort(byStableOrder);
  const out = new Map();
  const label = (it) => it.identity.urls[0] ?? it.key;

  // 1. 既存の興行との突き合わせ。今回の他の興行は見ないので、順序が効かない。
  //    strong: 既存と「同じ」と言える / weak: 区別できない既存の開催前の興行が 1 件だけ
  const target = new Map(); // key -> { eventId: string | null（新規）, strong: boolean }
  for (const it of sorted) {
    const rel = cands.map((c) => ({ c, r: compare(it.identity, c) }));
    const sames = rel.filter((x) => x.r === 'same').map((x) => x.c);
    const unknowns = rel.filter((x) => x.r === 'unknown').map((x) => x.c);
    if (sames.length > 1) {
      out.set(it.key, ambiguous(promotionSlug, date, sames.map((c) => c.eventId), '複数の既存の興行に同じ程度に当てはまる'));
    } else if (sames.length === 1) {
      target.set(it.key, { eventId: sames[0].eventId, strong: true });
    } else if (unknowns.length === 0) {
      target.set(it.key, { eventId: null, strong: true });
    } else if (unknowns.length === 1 && !unknowns[0].final) {
      // 別とも同じとも言えない既存が 1 件だけで、それが結果の入っていない開催前の興行なら
      // 従来どおり同じ興行とみなす（大会名が直った程度で別 ID にしない）。
      // 食い違いは merge が conflict として上げるので、黙って上書きはしない。
      target.set(it.key, { eventId: unknowns[0].eventId, strong: false });
    } else {
      out.set(it.key, ambiguous(promotionSlug, date, unknowns.map((c) => c.eventId), '会場・開始時刻・大会名で区別できない'));
    }
  }

  // 1.5 weak に既存へ当たったページが、同じ既存に strong に当たったページと「別」なら、
  //     その既存はもう埋まっている。weak 側は既存のどれとも別、つまり新規。
  const live = sorted.filter((it) => target.has(it.key));
  for (const w of live) {
    const tw = target.get(w.key);
    if (tw.strong || !tw.eventId) continue;
    const owners = live.filter((s) => target.get(s.key).strong && target.get(s.key).eventId === tw.eventId);
    if (owners.some((s) => compare(w.identity, s.identity) === 'different')) {
      target.set(w.key, { eventId: null, strong: true });
    }
  }

  // 2. 今回のページどうしの突き合わせ。同じ既存に当たった組と、新規どうしを見る。
  //    「同じ」は 1 つにまとめ、決められない組は**両方**を決められないにする（片側だけ報告しない）。
  //    結果とスケジュールで決められない組は、従来どおりスケジュール側を捨てる（結果のほうが情報が多い）。
  const idOf = (it) => target.get(it.key).eventId;
  const parent = new Map(live.map((it) => [it.key, it.key]));
  const find = (k) => (parent.get(k) === k ? k : find(parent.get(k)));
  const union = (a, b) => parent.set(find(a), find(b));
  const blockedWith = new Map(); // key -> 区別できない相手の label[]
  for (let i = 0; i < live.length; i++) {
    for (let j = i + 1; j < live.length; j++) {
      const [a, b] = [live[i], live[j]];
      // 別々の既存に当たったもの同士は別の興行（既存の ID は付け替えない）
      if (idOf(a) && idOf(b) && idOf(a) !== idOf(b)) continue;
      let r = compare(a.identity, b.identity);
      // 同じ既存に当たったのに互いに別、は矛盾。どちらがその既存か決められない。
      if (idOf(a) && idOf(a) === idOf(b)) r = r === 'different' ? 'unknown' : 'same';
      if (r === 'different') continue;
      if (r === 'same' || a.identity.final !== b.identity.final) { union(a.key, b.key); continue; }
      for (const [x, y] of [[a, b], [b, a]]) {
        blockedWith.set(x.key, [...(blockedWith.get(x.key) ?? []), label(y)]);
      }
    }
  }

  // 3. まとまりごとに代表を 1 つ決める（並びの先頭 = 結果が先、時刻・URL 順）
  const groups = new Map();
  for (const it of live) {
    const g = find(it.key);
    groups.set(g, [...(groups.get(g) ?? []), it]);
  }
  for (const members of groups.values()) {
    const ids = [...new Set(members.map(idOf).filter(Boolean))];
    const stuck = members.filter((m) => blockedWith.has(m.key));
    if (ids.length > 1 || stuck.length) {
      // まとまりの中に区別できない組がある、または複数の既存にまたがる。どれも書かない。
      const why = ids.length > 1
        ? `同じ興行とみられるページが既存の別々の興行に当たる`
        : `同じ日の別ページ（${[...new Set(stuck.flatMap((m) => blockedWith.get(m.key)))].join(', ')}）と会場・開始時刻・大会名で区別できない`;
      for (const m of members) out.set(m.key, ambiguous(promotionSlug, date, ids, why));
      continue;
    }
    const [rep, ...rest] = members; // members は sorted の順のまま
    out.set(rep.key, ids[0] ? { action: 'existing', eventId: ids[0] } : { action: 'new' });
    for (const m of rest) {
      const of = ids[0] ?? label(rep);
      out.set(m.key, m.identity.final ? { action: 'duplicate', of } : { action: 'skip', of });
    }
  }
  return out;
}

/**
 * planDay で new になった興行のうち、実際に書くものだけに seq を振る。
 * 既存の最大 seq の次から、開始時刻 → 取得元 URL の順（昼が -0、夜が -1）。
 * 入力の順には依存しない。
 *
 * @param {object} args
 * @param {string} args.promotionSlug
 * @param {string} args.date
 * @param {{key: string, identity: ReturnType<typeof identityOf>}[]} args.items  書く新規の興行だけ
 * @param {object[]} args.existing  data/ にある同じ団体・同じ日の興行ファイルの中身
 * @returns {Map<string, string>} key -> eventId
 */
export function allocateNew({ promotionSlug, date, items, existing }) {
  const prefix = dayPrefix(promotionSlug, date);
  let next = Math.max(-1, ...existing.filter((e) => e.eventId.startsWith(prefix)).map((e) => seqOf(e.eventId))) + 1;
  const out = new Map();
  for (const it of [...items].sort(byStableOrder)) out.set(it.key, `${prefix}${next++}`);
  return out;
}

function ambiguous(promotion, date, ids, why) {
  const with_ = ids.length ? `同じ日の興行（${ids.join(', ')}）があり、` : '';
  return {
    action: 'ambiguous',
    message: `${promotion} の ${date} に${with_}どれと同じか決められない（${why}）。書かずに人間の判断に回す`,
  };
}
