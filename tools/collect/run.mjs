// 収集パイプラインのエントリ。git は触らない。
// 書くのは data/ と .cache/report.md の 2 つだけ。PR 作成は CI の仕事。
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync, rmSync, cpSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { createFetcher } from './fetch.mjs';
import {
  writeSnapshot, readSnapshot, listSnapshots, writeSnapshotUrl, readSnapshotUrl,
  writeSnapshotKind, readSnapshotKind,
  writeExtraction, readExtraction,
} from './core/snapshot.mjs';
import { buildIndex, resolve as resolveName } from './core/aliases.mjs';
import { resolveEvent, canWrite } from './core/resolve-event.mjs';
import { allocateNew, identityOf, planDay } from './core/event-seq.mjs';
import { merge } from './core/merge.mjs';
import { renderReport } from './core/report.mjs';
import { buildVenueIndex } from './core/venues.mjs';
import { sinceFromEnv } from './core/since.mjs';
import { conflictKey, filterAcknowledged } from './core/acknowledged.mjs';
import { matchKey, matchLabel } from './core/match-label.mjs';
import { createExtractor, PROMPT_VERSION } from './core/llm.mjs';
import { mergeLlmMatch, pairWithCards, fillWinners } from './core/llm-merge.mjs';
import * as ddt from './adapters/ddt.mjs';
import * as stardom from './adapters/stardom.mjs';
import * as njpw from './adapters/njpw.mjs';
import * as ajpw from './adapters/ajpw.mjs';
import * as noah from './adapters/noah.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DATA = join(ROOT, 'data');
const STAGING = join(ROOT, '.cache', 'data-staging');
const REPORT = join(ROOT, '.cache', 'report.md');
// 人間が一度見た食い違いの記録。data/ ではなくツール側に置く（サイトの
// 内容ではなくパイプラインの運用情報なので）。
const ACKNOWLEDGED = join(ROOT, 'tools', 'collect', 'acknowledged-conflicts.json');
// 通知用の 1 行要約。レポート全文は長すぎて通知に載らない。
const SUMMARY = join(ROOT, '.cache', 'summary.txt');

const ADAPTERS = { ddt, stardom, njpw, ajpw, noah };

let extractor = null;

function parseArgs(argv) {
  const get = (flag) => {
    const i = argv.indexOf(flag);
    return i === -1 ? null : argv[i + 1];
  };
  return {
    // カンマ区切りで複数指定できる（--promotion ddt,stardom）
    promotion: get('--promotion')?.split(',').map((x) => x.trim()).filter(Boolean) ?? null,
    step: get('--step'),
    noLlm: argv.includes('--no-llm'),
    dryRun: argv.includes('--dry-run'),
    acknowledge: argv.includes('--acknowledge'),
  };
}

const today = () => new Date().toISOString().slice(0, 10);

function loadAcknowledged() {
  if (!existsSync(ACKNOWLEDGED)) return [];
  return JSON.parse(readFileSync(ACKNOWLEDGED, 'utf8'));
}

function loadEntities(dir) {
  return readdirSync(join(DATA, dir))
    .filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(DATA, dir, f), 'utf8')));
}

// 技には aliases が無い。英語表記を alias 相当として索引に入れる。
function buildMoveIndex() {
  return buildIndex(loadEntities('moves').map((m) => ({
    slug: m.slug,
    name: m.name,
    aliases: m.nameEn ? [m.nameEn] : [],
  }))).index;
}

function eventPath(base, promotion, eventId) {
  const year = eventId.split('-')[1].slice(0, 4);
  return join(base, 'events', promotion, year, `${eventId}.json`);
}

// 同じ団体・同じ日の既存の興行ファイル（連番の突き合わせ用）。
function loadEventsOfDay(promotion, date) {
  const dir = join(DATA, 'events', promotion, date.slice(0, 4));
  if (!existsSync(dir)) return [];
  const prefix = `${promotion}-${date.replaceAll('-', '')}-`;
  return readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.json'))
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

async function fetchPromotion(promotion, result) {
  const adapter = ADAPTERS[promotion];
  let fetcher;
  try {
    fetcher = await createFetcher(adapter.fetcherOptions);
    const targets = await adapter.listTargets(fetcher);
    process.stdout.write(`${promotion}: 取得対象 ${targets.length} 件\n`);

    // 0 件を成功として扱うと「差分はありません」と見分けが付かない。
    // ページ構造が変わっても、アクセスを拒否されても、黙って何も
    // 取らなくなるだけになる。失敗として上げる。
    if (!targets.length) {
      result.failures.push({
        promotion, step: 'fetch',
        message: '一覧から対象が 1 件も取れなかった（ページ構造の変化か、アクセス拒否の可能性）',
      });
      return false;
    }

    for (const t of targets) {
      const raw = await adapter.fetchRaw(fetcher, t);
      writeSnapshot(promotion, t.id, raw);
      writeSnapshotUrl(promotion, t.id, t.url);
      writeSnapshotKind(promotion, t.id, t.kind);
    }
    return true;
  } catch (e) {
    result.failures.push({ promotion, step: 'fetch', message: e.message });
    return false;
  } finally {
    await fetcher?.close();
  }
}

// 1 興行ぶんのレポートを溜める入れ物。eventId の連番は全件を見てから決まるので、
// 決まるまでレポートを result に流さずに持っておく。
const newBuffer = () => ({ failures: [], unparsed: [], llmFilled: [], unresolved: [], duplicateNames: [] });

function flushBuffer(buf, result, from, to) {
  const fix = (e) => (e.eventId === from ? { ...e, eventId: to } : e);
  for (const k of ['unparsed', 'llmFilled', 'unresolved', 'duplicateNames']) result[k].push(...buf[k].map(fix));
  result.failures.push(...buf.failures.map((f) => (
    f.message.startsWith(`${from}: `) ? { ...f, message: `${to}${f.message.slice(from.length)}` } : f
  )));
}

/**
 * parse -> resolve -> merge。
 * @param {Set<string>} excluded  前の周回で検証に落ちたスナップショット（`${promotion}/${id}`）。書かない
 */
async function parsePromotion(promotion, opts, result, excluded) {
  const adapter = ADAPTERS[promotion];
  const wrestlerIndex = buildIndex(loadEntities('wrestlers')).index;
  const moveIndex = buildMoveIndex();
  const venueIndex = buildVenueIndex(loadEntities('venues'));

  // 一括収集（COLLECT_SINCE）の下限。これより前の興行は取り込まない。
  const since = sinceFromEnv();

  // --- 1. parse を全部済ませる ---
  // 連番（eventId の末尾）は core/event-seq.mjs が、同じ日の全ページを見てから決める。
  // 1 件ずつ決めると、どれが -0 になるかがスナップショットの列挙順で変わる。
  // 並びは結果 → スケジュール、同じ種類の中は id 順（レポートの並びを安定させるため）。
  const snapshots = listSnapshots(promotion)
    .map((id) => ({ id, kind: readSnapshotKind(promotion, id) }))
    .sort((a, b) => Number(a.kind === 'schedule') - Number(b.kind === 'schedule')
      || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const items = [];
  for (const { id, kind } of snapshots) {
    const url = readSnapshotUrl(promotion, id);
    // 出典 URL が無いスナップショットからは書けない（sources[] が埋まらない）。
    // 黙って飛ばさず失敗として上げる。
    if (!url) {
      result.failures.push({ promotion, step: 'parse', message: `${id}: 取得元 URL が記録されていない` });
      continue;
    }
    try {
      const raw = readSnapshot(promotion, id);
      const { event: rawEvent, unparsed, unknownCategory, skipped, winnerFill } = adapter.parse(raw, { id, url, kind });

      // 試合の無いページ（記者会見・ファンミーティングなど）。入れない。
      // 取りこぼしではないので失敗にはせず、数だけ報告する。
      if (!rawEvent && skipped === 'no-matches') {
        result.skippedPages.push({ promotion, id });
        continue;
      }

      // 公式がカテゴリの語彙を変えると、興行かどうかを判別できないまま
      // 黙って 1 件も取れなくなる。失敗として上げる。
      if (unknownCategory) {
        result.failures.push({
          promotion, step: 'parse',
          message: `${id}: 知らないカテゴリ「${unknownCategory}」。興行かどうか判別できない`,
        });
        continue;
      }

      // 興行ではないもの（イベント・誕生日）。取りこぼしではないので報告しない。
      if (!rawEvent) continue;

      // 一括収集（COLLECT_SINCE）の範囲外。一覧のページ境界で since より前の
      // 興行が混じるので、ここで落とす（取り込まない・報告もしない）。
      if (since && rawEvent.date < since) continue;

      // スケジュールから取るのは開催前の分だけ。過去の興行は結果ページ側で
      // 取れているし、そちらのほうが情報が多い。
      if (kind === 'schedule' && rawEvent.date < today()) continue;

      if (!rawEvent.eventId || !rawEvent.date) {
        result.failures.push({ promotion, step: 'parse', message: `${id}: 日付が取れず eventId を決められない` });
        continue;
      }
      items.push({ key: id, id, url, kind, rawEvent, unparsed, winnerFill, identity: identityOf(rawEvent, { url, kind, venueIndex }) });
    } catch (e) {
      result.failures.push({ promotion, step: 'parse', message: `${id}: ${e.message}` });
    }
  }

  // --- 2. 日ごとに、既存のどれか / 新規 / 捨てる / 重複 / 決められない を決める ---
  const days = new Map();
  for (const it of items) days.set(it.rawEvent.date, [...(days.get(it.rawEvent.date) ?? []), it]);
  const existingOfDay = new Map();
  const plan = new Map();
  for (const [date, its] of days) {
    const existing = loadEventsOfDay(promotion, date);
    existingOfDay.set(date, existing);
    for (const [k, v] of planDay({ promotionSlug: promotion, date, items: its, existing })) plan.set(k, v);
  }

  // --- 3. 興行を組み立てる（LLM・名寄せ）。新規の興行は仮の ID のまま ---
  const built = [];
  for (const it of items) {
    const { id, url, kind, rawEvent, unparsed, winnerFill } = it;
    const p = plan.get(id);
    if (p.action === 'skip') continue; // 同じ興行の結果を取り込む開催前スケジュール
    if (p.action === 'duplicate') {
      // 公式が同じ興行の結果ページを 2 つ持つことがある。片方を採るのは仕様どおりで、
      // 失敗ではない（失敗に混ぜると本物の失敗が埋もれる）。数と対応だけ報告する。
      result.duplicatePages.push({ promotion, id, of: p.of });
      continue;
    }
    if (p.action === 'ambiguous') {
      result.failures.push({ promotion, step: 'parse', message: `${id}: ${p.message}` });
      continue;
    }
    // 新規の興行の仮の ID。書けると分かった興行だけが後で seq を取る。
    // 書かれない興行のレポートは、この「{団体}-{日付}-?」のまま出る。
    const provisional = p.action === 'existing'
      ? p.eventId
      : `${promotion}-${rawEvent.date.replaceAll('-', '')}-?`;
    rawEvent.eventId = provisional;
    const buf = newBuffer();
    try {
      const b = await buildEvent({ promotion, opts, id, url, kind, rawEvent, unparsed, winnerFill, wrestlerIndex, moveIndex, venueIndex, buf });
      built.push({ ...it, ...b, provisional, isNew: p.action === 'new', buf,
        writable: b.writable && !excluded.has(`${promotion}/${id}`) });
    } catch (e) {
      flushBuffer(buf, result, provisional, provisional);
      result.failures.push({ promotion, step: 'parse', message: `${id}: ${e.message}` });
    }
  }

  // --- 4. 書く新規の興行だけに seq を振る（開始時刻 → 取得元 URL の順） ---
  const finalId = new Map();
  for (const [date] of days) {
    const fresh = built.filter((b) => b.isNew && b.writable && b.rawEvent.date === date);
    const ids = allocateNew({ promotionSlug: promotion, date, items: fresh, existing: existingOfDay.get(date) });
    for (const [k, v] of ids) finalId.set(k, v);
  }

  // --- 5. merge と書き出し ---
  for (const b of built) {
    const eventId = b.isNew ? (finalId.get(b.id) ?? b.provisional) : b.provisional;
    flushBuffer(b.buf, result, b.provisional, eventId);
    if (b.empty) continue; // 取りこぼしだけの興行は merge もしない（従来どおり）
    if (b.isNew && !finalId.has(b.id)) continue; // 書かない新規の興行（seq を取らない）
    const { event, url } = b;
    event.eventId = eventId;
    try {
      writeOrMerge({ promotion, event, url, writable: b.writable, meta: { snapshot: b.id, newSeq: b.isNew } }, result);
    } catch (e) {
      result.failures.push({ promotion, step: 'parse', message: `${b.id}: ${e.message}` });
    }
  }
}

// LLM の補完と名寄せ。レポートは buf に溜める。
async function buildEvent({ promotion, opts, id, url, kind, rawEvent, unparsed, winnerFill, wrestlerIndex, moveIndex, venueIndex, buf }) {
  let hasUnparsed = false;

  // 抽出結果を先に見る。記事は公開後に変わらないので、呼び直しても
  // 同じ結果に金を払うだけになる。取り込めたかどうかとは無関係に残す
  // （未解決の名前があって書けない興行こそ、毎日呼び直してしまう）。
  // LLM は検算できるときだけ使う。アダプタが公式カードを返さない団体
  // （＝突き合わせる材料が無い）では呼ばない。呼んでも必ず弾かれるうえ、
  // 課金だけが積み上がる。
  const verifiable = (rawEvent.cardMatches ?? []).length > 0;

  // 版が違うキャッシュは使わない。プロンプトを変えた後に古い結果を
  // 使い続けると、直したはずの誤りが残る。
  const stored = opts.noLlm || !verifiable ? null : readExtraction(promotion, id);
  const cached = stored?.promptVersion === PROMPT_VERSION ? stored : null;
  let llmMatches = cached?.matches ?? null;
  let usedModel = cached ? `${cached.model} (キャッシュ)` : null;

  if (!llmMatches && !opts.noLlm && verifiable && extractor && unparsed.length) {
    const filled = await extractor.extract(unparsed.join('\n\n'));
    if (filled?.length) {
      writeExtraction(promotion, id, { promptVersion: PROMPT_VERSION, model: extractor.model, matches: filled });
      llmMatches = filled;
      usedModel = extractor.model;
    }
  }

  let llmTaken = 0;
  if (llmMatches?.length) {
    // ここが検算。カードと突き合わせて合わない試合は採らない。
    let taken = 0;
    for (const { llm, card } of pairWithCards(llmMatches, rawEvent.cardMatches ?? [])) {
      const { match, problems } = mergeLlmMatch(llm, card);
      for (const message of problems) {
        buf.failures.push({ promotion, step: 'extract', message: `${rawEvent.eventId}: ${message}` });
      }
      if (match) {
        rawEvent.matches.push(match);
        taken += 1;
      }
    }
    llmTaken = taken;
    if (taken) {
      buf.llmFilled.push({ promotion, eventId: rawEvent.eventId, order: taken, model: usedModel });
    }
  }

  // 陣営は公式の DOM で決まっているが、詳報が勝者を文章でしか書かない試合（全日本）。
  // 戦評を LLM に読ませ、陣営分けが DOM と一致したものだけ勝者を採る（fillWinners が検算）。
  // 抽出結果は新日本と同じ入れ物にキャッシュする（記事は公開後に変わらない）。
  if (winnerFill?.targets?.length && !opts.noLlm) {
    const stored = readExtraction(promotion, id);
    const cached = stored?.promptVersion === PROMPT_VERSION ? stored : null;
    let matches = cached?.matches ?? null;
    let model = cached ? `${cached.model} (キャッシュ)` : null;
    if (!matches && extractor) {
      const got = await extractor.extract(winnerFill.text);
      if (got?.length) {
        writeExtraction(promotion, id, { promptVersion: PROMPT_VERSION, model: extractor.model, matches: got });
        matches = got;
        model = extractor.model;
      }
    }
    if (matches?.length) {
      const { filled, problems } = fillWinners(rawEvent.matches, matches, winnerFill.targets);
      for (const message of problems) {
        buf.failures.push({ promotion, step: 'extract', message: `${rawEvent.eventId}: ${message}` });
      }
      if (filled) buf.llmFilled.push({ promotion, eventId: rawEvent.eventId, order: filled, model });
    }
  }

  // 組み立てられなかった分は人間に上げる。黙って捨てない。
  // 判定は「LLM が実際に試合を組み立てたか」で行う。決定論的に取れた
  // 試合が別にあっても、取りこぼした断片は取りこぼしのまま報告する。
  if (!llmTaken) {
    for (const fragment of unparsed) {
      hasUnparsed = true;
      buf.unparsed.push({ promotion, eventId: rawEvent.eventId, text: fragment });
    }
  }

  const { event, unresolved, duplicateNames } = resolveEvent(rawEvent, wrestlerIndex, moveIndex, venueIndex, promotion, url);
  buf.unresolved.push(...unresolved);
  buf.duplicateNames.push(...duplicateNames);

  event.sources = [{ url, title: `${event.name} | ${promotion}`, retrievedAt: today() }];

  // 未登録の選手がいても試合は落とさない（resolveEvent が公式の表記のまま
  // { name } で置く）。名前は unresolved として報告済みで、wrestler を足せば
  // 次の収集で slug に置き換わる。
  // 会場も同じで、名前だけで書く（venue は作らない）。書かないのは会場の名前も
  // 取れなかった興行だけ。
  const blocked = !canWrite(event);

  // 試合が 1 つも取れず、取りこぼしが残っている興行は書かない（merge もしない）。
  // 空のカードで書くと「対戦カード未発表」と見分けが付かなくなる。
  // 実際には抽出に失敗しただけで、公式には結果が載っている。
  //
  // 開催前の興行は別。カードが 1 つも取れなくても日時・会場には値がある
  // （そもそもカードを取り始める前はこの形で書いていた）。ここで落とすと
  // 「今後の興行」が消える。
  const empty = kind !== 'schedule' && !event.matches.length && hasUnparsed;
  return { event, blocked, empty, writable: !blocked && !empty };
}

function writeOrMerge({ promotion, event, url, writable, meta }, result) {
  const p = eventPath(DATA, promotion, event.eventId);
  const existing = existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
  if (!existing) {
    if (writable) stage(promotion, event, null, result, meta);
    return;
  }

  // unresolved があっても merge は走らせる。conflict も併せてレポートに出すため（spec §4）。
  // 止めるのは書き出しだけ。
  const { merged, conflicts } = merge(existing, event, { sourceUrl: url });
  result.conflicts.push(...conflicts.map((c) => ({ ...c, promotion, eventId: event.eventId })));

  // 抽出側が 1 試合も取れていないときは「消えた」の判定をしない。
  // LLM が動かなかった等でカードが空になっただけで、既存の全試合が
  // 消えたと報告してしまう。
  //
  // 突き合わせは segment + order で行う。order だけで見ると、ダークマッチが
  // 公式から消えても本戦の同じ番号が残っているかぎり検知できない。
  if (event.matches.length) {
    const incoming = new Set(event.matches.map(matchKey));
    const dropped = existing.matches.filter((m) => !incoming.has(matchKey(m)));
    if (dropped.length) {
      result.droppedOrders.push({
        promotion, eventId: event.eventId, labels: dropped.map(matchLabel),
      });
    }
  }

  if (writable) stage(promotion, merged, existing, result, meta);
}

function stage(promotion, merged, existing, result, meta = {}) {
  if (existing && JSON.stringify(existing) === JSON.stringify(merged)) return;
  const p = eventPath(STAGING, promotion, merged.eventId);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
  const fields = existing
    ? Object.keys(merged).filter((k) => JSON.stringify(merged[k]) !== JSON.stringify(existing[k]))
    : ['(新規)'];
  result.changed.push({ promotion, eventId: merged.eventId, eventName: merged.name, fields, ...meta });
}

// 検証に落ちた興行を外して再検証する回数の上限。落ちるたびに 1 件ずつ
// 外れるので、無限に回らないための歯止め。
const MAX_DROP_ROUNDS = 10;

function summaryLine(result) {
  return [
    `取り込み ${result.changed.length}`,
    `conflict ${result.conflicts.length}`,
    `unresolved ${result.unresolved.length}`,
    `取りこぼし ${result.unparsed.length}`,
    `失敗 ${result.failures.length}`,
    ...(result.skippedPages?.length ? [`試合の無いページ ${result.skippedPages.length}（入れない）`] : []),
    ...(result.duplicatePages?.length ? [`重複ページ ${result.duplicatePages.length}（入れない）`] : []),
  ].join(' / ');
}

function validateStaging() {
  const v = spawnSync('node', [join(ROOT, 'tools', 'validate.mjs'), '--data', STAGING], { encoding: 'utf8' });
  return { ok: v.status === 0, out: (v.stdout ?? '') + (v.stderr ?? '') };
}

// 検証器はファイルごとに見出し行を出し、その下に「    - 理由」を並べる。
// 落ちた興行のパスと理由の両方を拾う。理由を捨てると、レポートを見た人間が
// 何を直せばいいのか分からないまま「反映しない」とだけ告げられる。
/** @returns {Map<string, string[]>} ファイルの絶対パス → 理由の配列 */
function failureReasons(out) {
  const byFile = new Map();
  let current = null;
  for (const line of out.split('\n')) {
    const file = /^ {2}(\/.*\.json)$/.exec(line)?.[1];
    if (file) { current = []; byFile.set(file, current); continue; }
    const reason = /^ {4}- (.+)$/.exec(line)?.[1];
    if (reason && current) current.push(reason);
  }
  return byFile;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  // 鍵が無ければ LLM 段は動かない。1 回の実行で呼ぶ上限を入れて、
  // 取りこぼしが急に増えても課金が跳ねないようにする。
  extractor = createExtractor({
    apiKey: process.env.GEMINI_API_KEY ?? '',
    ...(process.env.GEMINI_MODEL ? { model: process.env.GEMINI_MODEL } : {}),
    ...(process.env.LLM_MAX_CALLS ? { maxCalls: Number(process.env.LLM_MAX_CALLS) } : {}),
  });
  const promotions = opts.promotion ?? Object.keys(ADAPTERS);
  const fetchFailures = [];
  const fetched = new Set();
  for (const p of promotions) {
    if (!ADAPTERS[p]) continue;
    // 1 団体が落ちても他は止めない
    if (!opts.step || opts.step === 'fetch') {
      if (await fetchPromotion(p, { failures: fetchFailures })) fetched.add(p);
    } else {
      fetched.add(p);
    }
  }

  // 検証に落ちたスナップショット（`${promotion}/${id}` → 失敗）。周回をまたいで持つ。
  const excluded = new Map();
  let result;
  for (let round = 0; ; round++) {
    result = { changed: [], conflicts: [], unresolved: [], unparsed: [], failures: [...fetchFailures], llmFilled: [], droppedOrders: [], duplicateNames: [], skippedPages: [], duplicatePages: [] };

    // staging は毎回 data/ のコピーから作り直す
    rmSync(STAGING, { recursive: true, force: true });
    mkdirSync(dirname(STAGING), { recursive: true });
    cpSync(DATA, STAGING, { recursive: true });

    for (const p of promotions) {
      if (!ADAPTERS[p]) { result.failures.push({ promotion: p, step: 'setup', message: 'アダプタが無い' }); continue; }
      if (opts.step === 'fetch' || !fetched.has(p)) continue;
      await parsePromotion(p, opts, result, new Set(excluded.keys()));
    }

    // staging に対して既存の検証器を掛ける。門は 1 つのまま
    let droppedNew = false;
    if (result.changed.length) {
      let v = validateStaging();

      // 検証に落ちた興行だけを外して再検証する。1 興行の異常で他の興行まで
      // 止めない（部分失敗を許容する設計）。外した興行はレポートに載る。
      for (let i = 0; !v.ok && i < MAX_DROP_ROUNDS; i++) {
        const reasons = failureReasons(v.out);
        const dropped = result.changed.filter((c) => reasons.has(eventPath(STAGING, c.promotion, c.eventId)));
        // 興行と紐づかない失敗（孤立参照など）は切り分けられないので全体を止める
        if (!dropped.length) break;
        for (const c of dropped) {
          const staged = eventPath(STAGING, c.promotion, c.eventId);
          const original = eventPath(DATA, c.promotion, c.eventId);
          if (existsSync(original)) cpSync(original, staged);
          else rmSync(staged, { force: true });
          const why = reasons.get(staged) ?? [];
          // 新規の興行の seq は、落ちたら取り消す（下で parse からやり直す）。
          // そのため ID ではなく仮の ID とスナップショットで名指しする。
          const name = c.newSeq ? `${c.eventId.replace(/-\d+$/, '-?')}（${c.snapshot}）` : c.eventId;
          excluded.set(`${c.promotion}/${c.snapshot}`, {
            promotion: c.promotion, step: 'validate',
            message: `${name}: 検証に落ちたので反映しない — ${why.join(' / ') || '理由を取れなかった'}`,
          });
          if (c.newSeq) droppedNew = true;
        }
        const droppedIds = new Set(dropped.map((c) => c.eventId));
        result.changed = result.changed.filter((c) => !droppedIds.has(c.eventId));
        v = validateStaging();
      }

      if (!(droppedNew && round < MAX_DROP_ROUNDS)) {
        process.stdout.write(v.out);
        if (!v.ok) {
          result.failures.push({ promotion: '(all)', step: 'validate', message: '検証に失敗したため data/ に反映しない' });
          result.changed = [];
        }
      }
    }
    // 新規の興行が検証で落ちたら、その興行を書かないものとして連番を振り直す。
    // 落ちた興行が -0 を取ったままだと、同じ日の次の興行が -1 で書かれ -0 が欠番になる。
    // 落ちたスナップショットは毎周 1 件以上増えるので、周回は必ず止まる。
    if (droppedNew && round < MAX_DROP_ROUNDS) continue;
    break;
  }
  result.failures.push(...excluded.values());


  // 検証を通ったときだけ data/ に反映する
  if (result.changed.length && !opts.dryRun) {
    for (const c of result.changed) {
      const from = eventPath(STAGING, c.promotion, c.eventId);
      const to = eventPath(DATA, c.promotion, c.eventId);
      mkdirSync(dirname(to), { recursive: true });
      cpSync(from, to);
    }
  }

  // LLM の失敗理由をレポートに出す。握り潰すと「補えなかった」と
  // 「そもそも呼べていない」が区別できない。
  for (const message of new Set(extractor?.errors() ?? [])) {
    result.failures.push({ promotion: '(llm)', step: 'extract', message });
  }

  // 一度見た食い違いは黙らせる。--acknowledge を付けた実行で記録する。
  const acknowledged = loadAcknowledged();
  if (opts.acknowledge) {
    const known = new Set(acknowledged.map(conflictKey));
    const added = result.conflicts.filter((c) => !known.has(conflictKey(c)));
    if (added.length) {
      const next = [...acknowledged, ...added.map((c) => ({
        promotion: c.promotion, eventId: c.eventId, path: c.path,
        existing: c.existing, incoming: c.incoming,
      }))];
      writeFileSync(ACKNOWLEDGED, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
    }
    process.stdout.write(`既知の食い違いに ${added.length} 件を追記した: ${ACKNOWLEDGED}\n`);
  }
  const filtered = filterAcknowledged(result.conflicts, acknowledged.map(conflictKey));
  result.conflicts = filtered.conflicts;
  result.silencedConflicts = filtered.silenced;

  mkdirSync(dirname(REPORT), { recursive: true });
  writeFileSync(REPORT, renderReport(result), 'utf8');
  writeFileSync(SUMMARY, `${summaryLine(result)}\n`, 'utf8');
  process.stdout.write(`\nレポート: ${REPORT}\n`);
  process.exit(result.failures.length ? 1 : 0);
}

await main();
