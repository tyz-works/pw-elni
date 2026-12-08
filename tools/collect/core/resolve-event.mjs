// RawEvent（アダプタが返す表示名の形）→ 書き出し用の興行（スキーマの形）。
// ファイル I/O もネットワークも呼ばない純関数（run.mjs から切り出してテストできるようにした）。
import { memberKey, resolve as resolveName } from './aliases.mjs';
import { matchLabel } from './match-label.mjs';

const MATCH_TYPE_BY_SIZE = { 1: 'singles', 2: 'tag', 3: 'six-man-tag', 4: 'eight-man-tag' };

function inferMatchType(sideCount, sizeOfFirstSide, sizeOfSecondSide) {
  if (sideCount === 1) return 'battle-royal';
  if (sideCount > 2) return 'multi-man';
  // 1 対 N のハンディキャップ戦を singles にすると、検証（singles は 2 陣営 × 各 1 名）に
  // 落ちて興行ごと書けなくなる。シングルは相手も 1 名のときだけ。
  if (sizeOfFirstSide === 1 && sizeOfSecondSide !== 1) return 'multi-man';
  return MATCH_TYPE_BY_SIZE[sizeOfFirstSide] ?? 'multi-man';
}

// RawEvent（表示名）→ PartialEvent（slug）。解決できない選手名は試合を落とさず
// { name } のまま置く。会場も同様（venueName）。書かないのは会場の名前すら取れない興行だけ。
// 出力はスキーマの形ちょうどにする。アダプタ由来の余分なキー（finishText）を
// そのまま流すと additionalProperties で検証に落ちる。
export function resolveEvent(rawEvent, index, moveIndex, venueIndex, promotion, sourceUrl) {
  const unresolved = [];
  // 同じリングネームが 1 つの陣営に複数並ぶ試合。公式がそう書いていることが
  // あり（覆面・分身）、スキーマでは許している。ただし黙って通すと
  // こちらの取り違えを見逃すので、レポートに上げて人間に見せる。
  const duplicateNames = [];

  // 会場も選手と同じ。名寄せできなければ公式の表記のまま venueName に置く
  // （venueSlug は null。サイトではリンクしないテキスト）。venue は作らない。
  // 名前もまったく取れない興行だけは書けない（会場の手がかりが無い）。
  const rawVenue = rawEvent.venueName?.trim() || null;
  const venueSlug = rawVenue ? resolveName(rawVenue, venueIndex) : null;
  // 他団体参戦で会場の手がかりが無いものは、会場不明のまま書く。足せる会場も無いので
  // unresolved にも出さない（人間に上げても何もできない）。
  const venueUnknownOk = rawEvent.externalEvent === true && !rawVenue;
  if (!venueSlug && !venueUnknownOk) {
    unresolved.push({
      promotion,
      eventName: rawEvent.name,
      name: `会場: ${rawVenue ?? '(取得できず)'}`,
      sourceUrl,
    });
  }

  const matches = rawEvent.matches.map((m) => {
    const sides = m.sides.map((s) => {
      // 名寄せできた選手は slug、できなかった選手は公式の表記のまま { name } で置く
      // （サイトではリンクしないテキストで出る）。勝手に wrestler は作らない。
      // 名前はレポートの unresolved に出すので、人間が後で足せる。足せば次の収集で
      // slug に置き換わる（merge が name → slug を conflict にしない）。
      const wrestlerIds = [];
      for (const n of s.names) {
        const name = n.trim();
        if (!name) continue;
        const slug = resolveName(name, index);
        if (slug) { wrestlerIds.push(slug); continue; }
        unresolved.push({ promotion, eventName: rawEvent.name, name, sourceUrl });
        wrestlerIds.push({ name });
      }
      const keys = wrestlerIds.map(memberKey);
      const dupes = keys.filter((v, i) => keys.indexOf(v) !== i);
      if (dupes.length) {
        duplicateNames.push({
          promotion,
          eventId: rawEvent.eventId,
          label: matchLabel(m),
          names: [...new Set(dupes)].map((k) => k.replace(/^name:/, '')),
        });
      }
      return { wrestlerIds, teamName: s.teamName };
    });
    // 陣営が 3 つ以上なら人数に関係なく multi-man。1 人ずつの 3 way を
    // singles にすると検証器に落とされる。
    const size = sides[0]?.wrestlerIds.length ?? 0;
    const matchType = m.matchType ?? inferMatchType(sides.length, size, sides[1]?.wrestlerIds.length ?? 0);

    // 技名は完全一致だけで解決する。解決できなければ null。
    // 未登録の技を勝手に作らないのは選手と同じ方針（CLAUDE.md）。
    // ただし技は興行の書き出しを止めない（止めると 1 件も書けない）。
    const finishMoveSlug = m.result?.finishText
      ? resolveName(m.result.finishText, moveIndex)
      : null;

    return {
      order: m.order,
      // ダークマッチを区別するのは DDT と新日本（第0試合）だけ。他のアダプタは
      // 公式が番号を振った本戦しか返さないので card に倒す。
      segment: m.segment ?? 'card',
      matchType,
      sides,
      titleName: m.titleName,
      timeLimitMinutes: m.timeLimitMinutes,
      result: m.result
        ? {
          winnerSideIndex: m.result.winnerSideIndex,
          decision: m.result.decision,
          finishMoveSlug,
          durationSeconds: m.result.durationSeconds,
        }
        : null,
      confirmed: true,
      notes: m.notes,
    };
  });
  // 名前が全部空の陣営は書けない（スキーマ上 1 名以上）。黙って落とさず上げる。
  const written = matches.filter((m) => {
    const ok = m.sides.every((side) => side.wrestlerIds.length > 0);
    if (!ok) {
      unresolved.push({ promotion, eventName: rawEvent.name, name: `(空の出場者: ${matchLabel(m)})`, sourceUrl });
    }
    return ok;
  });
  // スキーマのキーだけを持つ形に組み直す。rawEvent を展開すると
  // アダプタ由来の venueName が混ざって additionalProperties で落ちる。
  const event = {
    eventId: rawEvent.eventId,
    promotionSlug: rawEvent.promotionSlug,
    name: rawEvent.name,
    series: rawEvent.series,
    date: rawEvent.date,
    doorsOpen: rawEvent.doorsOpen,
    bellTime: rawEvent.bellTime,
    venueSlug,
    // 未登録のときだけ置く（登録済みのファイルに余計なキーを足さない）
    ...(!venueSlug && rawVenue ? { venueName: rawVenue } : {}),
    attendance: rawEvent.attendance,
    confirmed: rawEvent.confirmed,
    // 他団体参戦の印。ある興行にだけ置く（他のファイルに余計なキーを足さない）
    ...(rawEvent.externalEvent === true ? { externalEvent: true } : {}),
    matches: written,
    officialUrl: rawEvent.officialUrl,
    sources: rawEvent.sources,
  };
  return { event, unresolved, duplicateNames };
}


/**
 * 書いてよい興行か。会場の名前すら取れない興行は書かない（会場の手がかりが無い）。
 * 例外は他団体参戦（externalEvent）で、公式のページに会場が載らないことがあるので
 * 会場不明のまま書く（venueSlug: null・venueName なし。サイトは「不明」と出す）。
 */
export function canWrite(event) {
  return Boolean(event.venueSlug || event.venueName || event.externalEvent === true);
}
