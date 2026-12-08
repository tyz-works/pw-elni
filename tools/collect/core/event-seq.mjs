// 興行 ID の連番（{promotion}-{YYYYMMDD}-{seq}）を決める。連番を決める場所はここ 1 か所。
// アダプタが返す eventId の seq は暫定（常に 0）で、run.mjs が assignEventId の結果で上書きする。
//
// 同じ団体・同じ日に複数の興行があるとき、既存の興行と突き合わせて
//   - 同じ興行なら同じ ID（再実行しても入れ替わらない）
//   - 別の興行なら新しい seq（既存の ID は付け替えない。昼夜の昼が -0 のまま、夜が -1）
// にする。決められないときは推測で合体も分割もせず、書かずに理由を返す。
//
// 突き合わせに使うのは公式の識別子だけ: 取得元 URL・会場・開始時刻・大会名。
// ファイル I/O もネットワークも呼ばない純関数。
import { normalize, resolve as resolveName } from './aliases.mjs';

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
    claimed: false,
  };
}

/** 同じ eventId の既存と今回の取り込みは 1 つの候補にまとめる（今回の公式の値を優先） */
function candidatesOf(existing, claimed) {
  const byId = new Map(existing.map((e) => [e.eventId, identityOfExisting(e)]));
  for (const c of claimed) {
    const prev = byId.get(c.eventId);
    byId.set(c.eventId, {
      ...c,
      urls: [...new Set([...(prev?.urls ?? []), ...c.urls])],
      final: c.final || (prev?.final ?? false),
      claimed: true,
    });
  }
  return [...byId.values()];
}

/** @returns {'same' | 'different' | 'unknown'} */
function compare(inc, cand) {
  if (inc.urls.some((u) => cand.urls.includes(u))) return 'same';
  const venueKnown = inc.venueKeys.length > 0 && cand.venueKeys.length > 0;
  const venueSame = venueKnown && inc.venueKeys.some((k) => cand.venueKeys.includes(k));
  if (venueKnown && !venueSame) return 'different';
  if (inc.bellTime && cand.bellTime && inc.bellTime !== cand.bellTime) return 'different';
  if (inc.name && cand.name) {
    if (inc.name === cand.name) return 'same';
    // 結果ページ同士の大会名は確定した表記。違えば別の興行。
    // どちらかが開催前の暫定なら、名前が後から変わっただけかもしれないので決めない。
    if (inc.final && cand.final) return 'different';
  }
  if (venueSame && inc.bellTime && inc.bellTime === cand.bellTime) return 'same';
  return 'unknown';
}

const seqOf = (eventId) => Number(/-(\d+)$/.exec(eventId)?.[1] ?? -1);

/**
 * @param {object} args
 * @param {{promotionSlug: string, date: string|null}} args.rawEvent
 * @param {ReturnType<typeof identityOf>} args.identity  この興行の識別子（kind は identity.final）
 * @param {object[]} args.existing  data/ にある同じ団体・同じ日の興行ファイルの中身
 * @param {(ReturnType<typeof identityOf> & {eventId: string})[]} args.claimed  今回の実行で既に ID を決めた興行
 * @returns {{action: 'assign', eventId: string}
 *   | {action: 'skip', eventId: string}        // 同じ興行を取り込み済みの開催前スケジュール。捨てる
 *   | {action: 'duplicate', eventId: string}   // 同じ興行の結果ページが既にある
 *   | {action: 'ambiguous', message: string}}  // 決められない。書かずにレポートへ
 */
export function assignEventId({ rawEvent, identity, existing, claimed }) {
  const { promotionSlug, date } = rawEvent;
  if (!date) return { action: 'ambiguous', message: '日付が取れず eventId を決められない' };

  // 候補は同じ団体・同じ日の興行だけ（claimed は今回の実行の全日付分が入っている）
  const prefix = `${promotionSlug}-${date.replaceAll('-', '')}-`;
  const sameDay = (e) => e.eventId.startsWith(prefix);
  const cands = candidatesOf(existing.filter(sameDay), claimed.filter(sameDay));
  const rel = cands.map((c) => ({ c, r: compare(identity, c) }));
  const sames = rel.filter((x) => x.r === 'same').map((x) => x.c);
  const unknowns = rel.filter((x) => x.r === 'unknown').map((x) => x.c);
  const isSchedule = !identity.final;

  const taken = (c) => {
    // 今回の実行で取り込み済みの興行に当たったとき。スケジュールは結果より情報が少ないので捨てる。
    // 結果が同じ興行に 2 つあるなら、別 ID に分けずに重複として上げる。
    if (!c.claimed) return { action: 'assign', eventId: c.eventId };
    return isSchedule
      ? { action: 'skip', eventId: c.eventId }
      : { action: 'duplicate', eventId: c.eventId };
  };

  if (sames.length === 1) return taken(sames[0]);
  if (sames.length > 1) {
    return ambiguous(promotionSlug, date, sames, '複数の既存の興行に同じ程度に当てはまる');
  }

  if (unknowns.length === 0) {
    // どれとも別の興行（または、その日の最初の興行）。既存の ID は動かさず、いちばん後ろに足す。
    const next = Math.max(-1, ...cands.map((c) => seqOf(c.eventId))) + 1;
    return { action: 'assign', eventId: `${promotionSlug}-${date.replaceAll('-', '')}-${next}` };
  }

  // 別とも同じとも言えない候補が 1 つだけなら、従来どおり同じ興行として扱う。
  // 数えるのは「別と判定済みでない」候補だけ。別会場の興行が先に取り込まれて
  // 候補に入っていても（different）、処理順で結果が変わってはいけない。
  // 食い違いは merge が conflict として上げるので、黙って上書きはしない。
  if (unknowns.length === 1) {
    const [only] = unknowns;
    // 今回取り込み済みのものに対するスケジュールは、従来どおり捨てる
    if (only.claimed) {
      return isSchedule
        ? { action: 'skip', eventId: only.eventId }
        : ambiguous(promotionSlug, date, unknowns, '会場・開始時刻・大会名で区別できない');
    }
    // 未取り込みで結果の入っていない既存（開催前の興行）が 1 件だけのときに限る。
    // 結果が入っている既存の興行に別の結果ページが来たのは、別の興行かもしれない。
    if (!only.final) return { action: 'assign', eventId: only.eventId };
  }
  return ambiguous(promotionSlug, date, unknowns, '会場・開始時刻・大会名で区別できない');
}

function ambiguous(promotion, date, cands, why) {
  const ids = cands.map((c) => c.eventId).join(', ');
  return {
    action: 'ambiguous',
    message: `${promotion} の ${date} に同じ日の興行（${ids}）があり、どれと同じか決められない（${why}）。書かずに人間の判断に回す`,
  };
}
