// 追記マージ。既存値は上書きせず conflict として返す純関数。
// ファイル I/O・ネットワーク・git は一切呼ばない。
import { isDeepStrictEqual } from 'node:util';

import { memberKey } from './aliases.mjs';
import { matchKey, matchRank } from './match-label.mjs';

const isEmpty = (v) => v === undefined || v === null || (Array.isArray(v) && v.length === 0);
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * @param {object} existing 既存の JSON（読み取り専用として扱う）
 * @param {object} incoming 抽出した部分 JSON
 * @param {{ sourceUrl?: string|null }} opts
 * @returns {{ merged: object, conflicts: Conflict[] }}
 */
export function merge(existing, incoming, { sourceUrl = null } = {}) {
  const conflicts = [];
  const merged = mergeValue(existing, incoming, '', conflicts, sourceUrl, null);
  // 会場は slug か名前のどちらか一方（スキーマの約束）。slug が決まったら名前は要らない。
  // 未登録だった会場を足した翌日に venueSlug へ置き換わるのも、登録済みの会場を
  // 名前に戻さないのも、conflict にしない。
  if (isPlainObject(merged) && merged.venueSlug && 'venueName' in merged) {
    delete merged.venueName;
  }
  return { merged, conflicts };
}

function mergeValue(existing, incoming, path, conflicts, sourceUrl, key) {
  if (isEmpty(incoming)) return existing;
  if (isEmpty(existing)) return incoming;

  if (isPlainObject(existing) && isPlainObject(incoming)) {
    const out = { ...existing };
    for (const k of Object.keys(incoming)) {
      out[k] = mergeValue(existing[k], incoming[k], path ? `${path}.${k}` : k, conflicts, sourceUrl, k);
    }
    return out;
  }

  if (Array.isArray(existing) && Array.isArray(incoming)) {
    return mergeArray(existing, incoming, path, conflicts, sourceUrl, key);
  }

  if (isDeepStrictEqual(existing, incoming)) return existing;

  // 唯一の特別扱い: 未発表 → 発表済みの単調な遷移だけ許可する
  if (key === 'confirmed' && existing === false && incoming === true) return true;

  conflicts.push({ path, existing, incoming, sourceUrl });
  return existing;
}

function mergeArray(existing, incoming, path, conflicts, sourceUrl, key) {
  // sources: URL で重複排除して追記。既存エントリには触らない
  if (key === 'sources') {
    const out = existing.slice();
    const seen = new Set(out.map((s) => s.url));
    for (const s of incoming) {
      if (!seen.has(s.url)) { out.push(s); seen.add(s.url); }
    }
    return out;
  }

  // matches: segment + order を identity にする。ダークマッチは本戦と
  // 別の連番なので、order だけで突き合わせると別の試合に上書きしてしまう。
  if (key === 'matches') {
    // 結果がまだ 1 つも入っていない興行のカードは暫定。公式が差し替えたら
    // そのまま入れ替える。試合ごとに突き合わせると、番号がずれたときに
    // 古い試合が残ってしまう（開催前のカードには第N試合の番号が無く、
    // 結果ページの番号と一致する保証がない）。
    // 1 つでも結果が入っていれば、以降は下の突き合わせに戻る。
    // result を持たないレコードは対象にしない。スキーマ上 match は必ず
    // result を持つ（未確定なら null）ので、キーが無いものは match 以外の
    // 何かか、組み立て途中のもの。黙って消さないほうを既定にする。
    const provisional = (m) => isPlainObject(m) && 'result' in m && m.result === null;
    // 手で固定した null（manualNulls）を持つ試合がある興行は対象にしない。
    // 丸ごと差し替えると固定した試合と印が消える。
    const pinned = (m) => isPlainObject(m) && Array.isArray(m.manualNulls) && m.manualNulls.length > 0;
    if (existing.length && existing.every(provisional) && !existing.some(pinned)) return incoming;

    const out = existing.slice();
    const indexByKey = new Map(out.map((m, i) => [matchKey(m), i]));
    for (const m of incoming) {
      const i = indexByKey.get(matchKey(m));
      if (i === undefined) {
        // key が違っても、既存に同じ試合（同じ顔ぶれ・同じ試合時間）が別の
        // order / segment で入っていれば、番号体系のずれによる重複の疑い。
        // 足さずに人間に上げる（足すと同じ試合が 2 度入り、validate も通る）。
        const dup = existing.find((e) => sameMatch(e, m));
        if (dup) {
          conflicts.push({
            path: `${path}[${conflictPath(m)}]`,
            existing: `${conflictPath(dup)} に同じ顔ぶれ・同じ試合時間の試合がある`,
            incoming: '別の番号で抽出された同じ試合の疑い（番号のずれ）。足していない',
            sourceUrl,
          });
          continue;
        }
        out.push(m);
        continue;
      }
      const where = `${path}[${conflictPath(m)}]`;
      out[i] = mergeValue(out[i], withoutPinned(out[i], m, where, conflicts, sourceUrl), where, conflicts, sourceUrl, null);
    }
    // ダークマッチは本戦の前に行われるので先に並べる。
    return out.sort((a, b) => matchRank(a) - matchRank(b));
  }

  // sides: 位置を identity にする。要素数が違えば conflict
  if (key === 'sides') {
    if (existing.length !== incoming.length) {
      conflicts.push({ path, existing, incoming, sourceUrl });
      return existing;
    }
    return existing.map((s, i) =>
      mergeValue(s, incoming[i], `${path}[${i}]`, conflicts, sourceUrl, null));
  }

  // wrestlerIds は集合。並び順に意味は無く、公式の並びは記事ごとに変わる。
  // 順序違いを食い違いにすると毎回同じ conflict が出続ける。
  // 要素は slug か未登録の { name }。後で wrestler を足すと、既存の { name } が
  // 抽出側では slug になる。これは conflict ではなく置き換え。逆（既存の slug が
  // 抽出側で name に戻る）は置き換えず conflict にする。
  if (key === 'wrestlerIds') {
    const restE = [...existing];
    const restI = [];
    for (const m of incoming) {
      const i = restE.findIndex((e) => memberKey(e) === memberKey(m));
      if (i === -1) restI.push(m); else restE.splice(i, 1);
    }
    if (!restE.length && !restI.length) return existing;
    const upgrade = restE.length === restI.length
      && restE.every((e) => typeof e !== 'string')
      && restI.every((m) => typeof m === 'string');
    if (upgrade) return incoming;
    conflicts.push({ path, existing, incoming, sourceUrl });
    return existing;
  }

  // その他のスカラー配列は全体で比較する
  if (isDeepStrictEqual(existing, incoming)) return existing;
  conflicts.push({ path, existing, incoming, sourceUrl });
  return existing;
}

// 手で「記録しない」と決めた null。match.manualNulls に欄のパス（"result" /
// "result.durationSeconds" / "titleName" など）を持つ。null には「まだ分からない」と
// 「分かったうえで記録しない」があり、前者だけを抽出で埋める。区別は notes の文言で
// 推測せず、この印で行う。印のある欄に抽出値が来たら埋めず、conflict として出す
// （抽出が正しくなったのか、パーサの誤りなのかは人間が決める）。
function withoutPinned(existingMatch, incomingMatch, where, conflicts, sourceUrl) {
  const pinned = existingMatch?.manualNulls;
  if (!Array.isArray(pinned) || !pinned.length) return incomingMatch;
  const out = { ...incomingMatch };
  for (const field of pinned) {
    const [top, sub] = field.split('.');
    if (sub === undefined) {
      if (isEmpty(out[top])) continue;
      conflicts.push({ path: `${where}.${field}`, existing: null, incoming: out[top], sourceUrl, pinned: true });
      delete out[top];
    } else if (isPlainObject(out[top]) && !isEmpty(out[top][sub])) {
      conflicts.push({ path: `${where}.${field}`, existing: null, incoming: out[top][sub], sourceUrl, pinned: true });
      out[top] = { ...out[top] };
      delete out[top][sub];
    }
  }
  return out;
}

// 同じ試合か。顔ぶれ（陣営の集合）が同じで、試合時間が同じ（null 同士は
// 判断できないので別の試合とみなす）。正当な再試合は試合時間が違う。
const lineup = (m) => (m.sides ?? [])
  .map((s) => (s.wrestlerIds ?? []).map(memberKey).sort().join(','))
  .sort()
  .join('|');

function sameMatch(a, b) {
  const da = a?.result?.durationSeconds;
  const db = b?.result?.durationSeconds;
  if (da == null || db == null || da !== db) return false;
  const la = lineup(a);
  return la !== '' && la === lineup(b);
}

// conflict のパス表記。**`acknowledged-conflicts.json` の鍵の一部**なので、
// 本戦側は `order=N` のまま変えない（変えると記録済みの食い違いが全件
// やり直しになる）。ダークマッチは新設なので既存の記録と衝突しない。
function conflictPath(m) {
  return (m.segment ?? 'card') === 'dark' ? `dark=${m.order}` : `order=${m.order}`;
}
