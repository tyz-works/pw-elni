#!/usr/bin/env node
/**
 * validate.mjs が「壊れたデータをちゃんと落とすか」を検証する。
 *
 * data/ を一時ディレクトリに複製し、1 箇所だけ壊してから validate.mjs を回す。
 * exit 1 になり、かつ意図したルールのメッセージが出ることを確認する。
 *
 * 検証器そのものが壊れると CI がザルになるので、これも CI で回す。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openSync, closeSync, cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync, rmSync, renameSync, mkdirSync } from 'node:fs';
import { basename, join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_DATA = join(ROOT, 'data');
const VALIDATE = join(ROOT, 'tools', 'validate.mjs');

const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const writeJson = (p, o) => writeFileSync(p, JSON.stringify(o, null, 2) + '\n', 'utf8');

/**
 * validate.mjs を実行する。stdout / stderr は一時ファイルの fd に向ける。
 * パイプだと容量 (64KB) を超えた出力が読み手次第で欠けるため、テストをその影響から切り離す。
 */
function runValidate(dataDir, workDir) {
  const outPath = join(workDir, 'validate.out');
  const fd = openSync(outPath, 'w');
  try {
    const r = spawnSync(process.execPath, [VALIDATE, '--data', dataDir], { stdio: ['ignore', fd, fd] });
    return { code: r.status, out: readFileSync(outPath, 'utf8') };
  } finally {
    closeSync(fd);
  }
}

/** data/ を複製して mutate を適用し、validate.mjs を実行した結果を返す。 */
function runWithMutation(mutate) {
  const dir = mkdtempSync(join(tmpdir(), 'pw-elni-test-'));
  try {
    cpSync(SRC_DATA, join(dir, 'data'), { recursive: true });
    mutate(join(dir, 'data'));
    return runValidate(join(dir, 'data'), dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 壊していない状態では通ること。ここが落ちたら他のテストは意味を持たない。 */
test('無改変の data/ は検証を通る', () => {
  const { code, out } = runWithMutation(() => {});
  assert.equal(code, 0, `想定外の失敗:\n${out}`);
});

/**
 * 条件を満たす興行 / 選手のファイルを data/ から 1 件選ぶ。
 * 特定のサンプルデータのファイル名に依存すると、データ差し替えのたびに
 * 検証器のテストが巻き添えで落ちるため、ここで動的に解決する。
 */
function pickJson(dir, pred = () => true) {
  const hit = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => join(dir, f))
    .find((p) => pred(readJson(p)));
  assert.ok(hit, `条件に合うファイルが ${dir} にない`);
  return hit;
}

/**
 * どの興行・ニュースからも参照されていない選手のファイルを 1 件選ぶ。
 * 壊しても孤立参照などの二次エラーが出ず、出力が 1 件に絞れる。
 */
function pickUnreferencedWrestler(d) {
  const refs = new Set();
  const walk = (v) => {
    if (typeof v === 'string') refs.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const dir of ['events', 'news', 'promotions']) {
    for (const f of readdirSync(join(d, dir), { recursive: true }).map(String)) {
      if (f.endsWith('.json')) walk(readJson(join(d, dir, f)));
    }
  }
  const hit = readdirSync(join(d, 'wrestlers')).sort().find((f) => f.endsWith('.json') && !refs.has(f.replace(/\.json$/, '')));
  assert.ok(hit, 'どこからも参照されていない選手が data/wrestlers にない');
  return join(d, 'wrestlers', hit);
}

const CASES = [
  {
    name: 'スキーマ違反: slug に大文字',
    expect: 'スキーマ違反',
    mutate: (d) => {
      const p = pickUnreferencedWrestler(d);
      const w = readJson(p);
      w.slug = 'MAO';
      writeJson(p, w);
    },
  },
  {
    name: 'スキーマ違反: 未知のフィールド',
    expect: 'スキーマ違反',
    mutate: (d) => {
      const p = join(d, 'venues', 'tokyo-korakuen-hall.json');
      const v = readJson(p);
      v.nickname = 'メッカ';
      writeJson(p, v);
    },
  },
  {
    name: 'スキーマ違反: 必須フィールド欠落',
    expect: 'スキーマ違反',
    mutate: (d) => {
      const p = join(d, 'promotions', 'ddt.json');
      const o = readJson(p);
      delete o.officialUrl;
      writeJson(p, o);
    },
  },
  {
    name: '必須出典: birthDate があるのに sources[] が空',
    expect: '必須出典',
    mutate: (d) => {
      const p = join(d, 'wrestlers', 'yuki-ueno.json');
      const w = readJson(p);
      w.birthDate = '1995-01-01';
      w.sources = [];
      writeJson(p, w);
    },
  },
  {
    name: '孤立参照: 存在しない選手を指す試合',
    expect: '孤立参照',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.length > 0);
      const e = readJson(p);
      e.matches[0].sides[0].wrestlerIds = ['nonexistent-wrestler'];
      writeJson(p, e);
    },
  },
  {
    name: '孤立参照: 存在しない会場を指す興行',
    expect: '孤立参照',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'));
      const e = readJson(p);
      e.venueSlug = 'nowhere-arena';
      writeJson(p, e);
    },
  },
  {
    name: '孤立参照: 存在しない技を finishingMoveSlugs に持つ選手',
    expect: '孤立参照',
    mutate: (d) => {
      const p = pickJson(join(d, 'wrestlers'));
      const w = readJson(p);
      w.finishingMoveSlugs = ['imaginary-move'];
      writeJson(p, w);
    },
  },
  {
    name: '重複: 同一 eventId が 2 ファイルに存在',
    expect: '重複',
    mutate: (d) => {
      const src = pickJson(join(d, 'events'));
      const year = Number(basename(dirname(src)));
      const dst = join(dirname(dirname(src)), String(year - 1), basename(src));
      mkdirSync(dirname(dst), { recursive: true });
      cpSync(src, dst);
    },
  },
  {
    name: '日付整合: doorsOpen が bellTime 以降',
    expect: '日付整合',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'));
      const e = readJson(p);
      e.doorsOpen = '18:00';
      e.bellTime = '17:00';
      writeJson(p, e);
    },
  },
  {
    name: '日付整合: debutDate が birthDate 以前',
    expect: '日付整合',
    mutate: (d) => {
      const p = pickUnreferencedWrestler(d);
      const w = readJson(p);
      w.birthDate = '1994-05-05';
      w.debutDate = '1990-01-01';
      w.sources = [{ url: 'https://example.com/', title: 'ダミー出典', retrievedAt: '2026-08-16' }];
      writeJson(p, w);
    },
  },
  {
    name: 'ファイル名不一致',
    expect: 'ファイル名',
    mutate: (d) => {
      renameSync(join(d, 'moves', 'destino.json'), join(d, 'moves', 'destino-x.json'));
    },
  },
  {
    name: '配置規約違反: 興行が誤った年ディレクトリにある',
    expect: '配置',
    mutate: (d) => {
      const src = pickJson(join(d, 'events'));
      const year = Number(basename(dirname(src)));
      const dst = join(dirname(dirname(src)), String(year - 1), basename(src));
      mkdirSync(dirname(dst), { recursive: true });
      renameSync(src, dst);
    },
  },
  {
    name: 'eventId の日付部分が date と食い違う',
    expect: 'eventId の日付部分',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'));
      const e = readJson(p);
      // 日だけ差し替える。eventId の日付部分は元のまま。
      // 年月を動かさないので events/{YYYY}/ の配置規約には引っかからない
      const [y, m, dd] = e.date.split('-');
      e.date = `${y}-${m}-${dd === '01' ? '02' : '01'}`;
      writeJson(p, e);
    },
  },
  {
    name: 'singles なのに 3 人',
    expect: 'singles',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.some((x) => x.matchType === 'singles'));
      const e = readJson(p);
      const m = e.matches.find((x) => x.matchType === 'singles');
      // この興行に出ていない選手を足す。両陣営重複など別ルールを巻き込まないようにする。
      const used = new Set(e.matches.flatMap((x) => x.sides.flatMap((s) => s.wrestlerIds)));
      const spare = readdirSync(join(d, 'wrestlers'))
        .map((f) => basename(String(f), '.json'))
        .find((slug) => !used.has(slug));
      assert.ok(spare, '興行に出ていない選手が data/wrestlers にない');
      m.sides[0].wrestlerIds = [m.sides[0].wrestlerIds[0], spare];
      writeJson(p, e);
    },
  },
  {
    name: '同一選手が両陣営に含まれる',
    expect: '複数の陣営',
    mutate: (d) => {
      const hasTwoSides = (e) =>
        e.matches.some((m) => m.sides.length >= 2 && m.sides.every((s) => s.wrestlerIds.length > 0));
      const p = pickJson(join(d, 'events'), hasTwoSides);
      const e = readJson(p);
      const m = e.matches.find((x) => x.sides.length >= 2 && x.sides.every((s) => s.wrestlerIds.length > 0));
      m.sides[1].wrestlerIds[0] = m.sides[0].wrestlerIds[0];
      writeJson(p, e);
    },
  },
  {
    name: 'result があるのに confirmed が false',
    expect: 'confirmed が false',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.length > 0);
      const e = readJson(p);
      e.matches[0].confirmed = false;
      e.matches[0].result = {
        winnerSideIndex: 0,
        decision: 'pinfall',
        finishMoveSlug: null,
        durationSeconds: 600,
      };
      writeJson(p, e);
    },
  },
  {
    name: '引き分けなのに勝者がいる',
    expect: 'winnerSideIndex が null でない',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.length > 0);
      const e = readJson(p);
      e.matches[0].confirmed = true;
      e.matches[0].result = {
        winnerSideIndex: 0,
        decision: 'time-limit-draw',
        finishMoveSlug: null,
        durationSeconds: 1800,
      };
      writeJson(p, e);
    },
  },
  {
    name: 'CRLF の混入',
    expect: 'CRLF',
    mutate: (d) => {
      const p = join(d, 'promotions', 'njpw.json');
      writeFileSync(p, readFileSync(p, 'utf8').replaceAll('\n', '\r\n'), 'utf8');
    },
  },
  {
    name: '壊れた JSON',
    expect: 'JSON パース失敗',
    mutate: (d) => {
      writeFileSync(join(d, 'moves', 'rainmaker.json'), '{ "slug": ', 'utf8');
    },
  },
  {
    name: 'ニュースが存在しない興行を参照',
    expect: '孤立参照',
    mutate: (d) => {
      const p = join(d, 'news', '2026-08', 'sample-phase-b-launch.json');
      const n = readJson(p);
      n.relatedEventIds = ['njpw-19990101-0'];
      writeJson(p, n);
    },
  },
  {
    name: 'aliases の正規化キーが他の選手と衝突',
    expect: '正規化キーが衝突',
    mutate: (d) => {
      const [aPath, bPath] = readdirSync(join(d, 'wrestlers'))
        .filter((f) => f.endsWith('.json'))
        .sort()
        .slice(0, 2)
        .map((f) => join(d, 'wrestlers', f));
      // b の aliases に a の name を入れ、別 slug が同じ正規化キーを持つ状態を作る
      const b = readJson(bPath);
      b.aliases = [...b.aliases, readJson(aPath).name];
      writeJson(bPath, b);
    },
  },
  {
    // order は segment ごとの連番なので、同じ segment の中でだけ重複を見る。
    name: '同じ segment の中で order が重複',
    expect: 'order が重複している',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.length > 1);
      const e = readJson(p);
      e.matches[1].order = e.matches[0].order;
      e.matches[1].segment = e.matches[0].segment;
      writeJson(p, e);
    },
  },
  {
    name: '未登録の選手の name が空白だけ',
    expect: 'スキーマ違反',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.length > 0);
      const e = readJson(p);
      e.matches[0].sides[0].wrestlerIds.push({ name: '   ' });
      writeJson(p, e);
    },
  },
  {
    name: '未登録の選手が両陣営にいる（表記ゆれでも）',
    expect: '複数の陣営',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.some((m) => m.sides.length >= 2));
      const e = readJson(p);
      const m = e.matches.find((x) => x.sides.length >= 2);
      m.sides[0].wrestlerIds.push({ name: '謎 選手' });
      m.sides[1].wrestlerIds.push({ name: '謎選手' });
      writeJson(p, e);
    },
  },
  {
    name: 'singles の陣営に未登録の名前を足して 2 名にする',
    expect: 'singles',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.some((m) => m.matchType === 'singles'));
      const e = readJson(p);
      e.matches.find((x) => x.matchType === 'singles').sides[0].wrestlerIds.push({ name: '謎の選手' });
      writeJson(p, e);
    },
  },
  {
    name: '未登録の名前に余計なキー',
    expect: 'スキーマ違反',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.matches.length > 0);
      const e = readJson(p);
      e.matches[0].sides[0].wrestlerIds.push({ name: '謎の選手', slug: 'x' });
      writeJson(p, e);
    },
  },
  {
    name: 'venueSlug が null なのに venueName が無い',
    expect: 'venueName が無い',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.externalEvent !== true && e.venueSlug !== null);
      const e = readJson(p);
      e.venueSlug = null;
      writeJson(p, e);
    },
  },
  {
    name: 'externalEvent が true 以外（false は置かない。本興行はキーごと無い）',
    expect: 'スキーマ違反',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'));
      const e = readJson(p);
      e.externalEvent = false;
      writeJson(p, e);
    },
  },
  {
    name: 'venueSlug と venueName の両方がある',
    expect: 'どちらか一方',
    mutate: (d) => {
      const p = pickJson(join(d, 'events'), (e) => e.venueSlug !== null);
      const e = readJson(p);
      e.venueName = '未登録アリーナ';
      writeJson(p, e);
    },
  },
];

// ダークマッチは公式の試合番号の外にあり、本戦とは別の連番。同じ興行に
// dark:1 と card:1 が並ぶのは正しい状態で、重複として落としてはいけない。
test('通るべき: segment が違えば同じ order が並んでよい', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'), (e) => e.matches.length > 1);
    const e = readJson(p);
    e.matches[0].segment = 'dark';
    e.matches[0].order = e.matches[1].order;
    writeJson(p, e);
  });
  assert.equal(code, 0, `重複でないものが落ちている:\n${out}`);
});

for (const c of CASES) {
  test(`落ちるべき: ${c.name}`, () => {
    const { code, out } = runWithMutation(c.mutate);
    assert.equal(code, 1, `検証が通ってしまった (このデータは落ちるべき):\n${out}`);
    assert.ok(
      out.includes(c.expect),
      `期待したメッセージ "${c.expect}" が出力に無い:\n${out}`,
    );
  });
}

// 未登録の選手・会場は名前のまま置ける（落とさない）。登録済みの slug と同じ陣営に混在してよい。
test('通るべき: 未登録の選手と会場を名前で持つ興行', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'), (e) => e.matches.some((m) => m.matchType !== 'singles'));
    const e = readJson(p);
    e.matches.find((m) => m.matchType !== 'singles').sides[0].wrestlerIds.push({ name: '謎の来日選手' });
    e.venueSlug = null;
    e.venueName = '未登録アリーナ';
    writeJson(p, e);
  });
  assert.equal(code, 0, `未登録の名前が落ちている:\n${out}`);
});

test('通るべき: 他団体参戦の印（externalEvent: true）がある興行', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'));
    const e = readJson(p);
    e.externalEvent = true;
    writeJson(p, e);
  });
  assert.equal(code, 0, `他団体参戦の印が落ちている:\n${out}`);
});

// 他団体参戦の興行は、公式のページに会場が載らないことがある（海外のテレビ収録など）。
// そのときだけ venueSlug: null かつ venueName なしを許す（サイトは「不明」と出す）。
test('通るべき: 他団体参戦の興行は会場が不明（venueSlug: null で venueName なし）でもよい', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'), (e) => e.venueSlug !== null);
    const e = readJson(p);
    e.externalEvent = true;
    e.venueSlug = null;
    delete e.venueName;
    writeJson(p, e);
  });
  assert.equal(code, 0, `会場不明の他団体参戦が落ちている:\n${out}`);
});

test('落ちるべき: 他団体参戦でない興行は会場が不明のままでは通らない', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'), (e) => e.externalEvent !== true && e.venueSlug !== null);
    const e = readJson(p);
    e.venueSlug = null;
    delete e.venueName;
    writeJson(p, e);
  });
  assert.equal(code, 1);
  assert.ok(out.includes('venueName が無い'), out);
});

test('落ちるべき: 会場不明の他団体参戦でも venueName が空白だけなら落とす', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'), (e) => e.venueSlug !== null);
    const e = readJson(p);
    e.externalEvent = true;
    e.venueSlug = null;
    e.venueName = '  ';
    writeJson(p, e);
  });
  assert.equal(code, 1);
  assert.ok(out.includes('スキーマ違反') || out.includes('venueName'), out);
});

test('落ちるべき: 登録済み slug の孤立参照は名前が使えるようになっても落とす', () => {
  const { code, out } = runWithMutation((d) => {
    const p = pickJson(join(d, 'events'), (e) => e.matches.length > 0);
    const e = readJson(p);
    e.matches[0].sides[0].wrestlerIds.push('nonexistent-wrestler');
    writeJson(p, e);
  });
  assert.equal(code, 1);
  assert.ok(out.includes('孤立参照'), out);
});

// --- manualNulls（手で「記録しない」と決めた null）---
const withFirstMatch = (d, fn) => {
  const p = pickJson(join(d, 'events'), (e) => e.matches.some((m) => m.result));
  const e = readJson(p);
  const m = e.matches.find((x) => x.result);
  fn(m);
  writeJson(p, e);
};

test('通るべき: result を null にして manualNulls と notes（理由）を持つ試合', () => {
  const { code, out } = runWithMutation((d) => withFirstMatch(d, (m) => {
    m.result = null; m.manualNulls = ['result']; m.notes = '公式は2名の勝利表示で、単一の勝者は記録しない。';
  }));
  assert.equal(code, 0, `落ちている:\n${out}`);
});

test('落ちるべき: manualNulls に挙げた欄に値が入っている', () => {
  const { code, out } = runWithMutation((d) => withFirstMatch(d, (m) => {
    m.manualNulls = ['result']; m.notes = '理由';
  }));
  assert.equal(code, 1);
  assert.ok(out.includes('manualNulls'), out);
});

test('落ちるべき: manualNulls があるのに notes（理由）が無い', () => {
  const { code, out } = runWithMutation((d) => withFirstMatch(d, (m) => {
    m.result = null; m.manualNulls = ['result']; m.notes = null;
  }));
  assert.equal(code, 1);
  assert.ok(out.includes('notes'), out);
});

test('落ちるべき: manualNulls が未知の欄名（スキーマ）', () => {
  const { code } = runWithMutation((d) => withFirstMatch(d, (m) => {
    m.manualNulls = ['sides']; m.notes = '理由';
  }));
  assert.equal(code, 1);
});

/**
 * 回帰: 失敗の出力が 64KB (パイプ容量) を超え、読み手が遅れても、最後のファイルの行まで出る。
 * 以前は console.error の直後に process.exit(1) していて、詰まったパイプの残りが捨てられた。
 * ここだけは意図的にパイプで受ける (fd に逃がすと再現しない)。
 */
test('出力が 64KB を超えて読み手が遅れても、最後のファイルの行まで出る', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pw-elni-test-'));
  try {
    cpSync(SRC_DATA, join(dir, 'data'), { recursive: true });
    const wdir = join(dir, 'data', 'wrestlers');
    const bad = [];
    // スキーマに通る選手を、ファイル名と slug が食い違う形で大量に複製する (1 ファイルにつき 1 件以上の失敗が出る)
    const base = readJson(pickJson(wdir));
    for (let i = 0; i < 800; i++) {
      const slug = `zz-bad-${String(i).padStart(4, '0')}`;
      writeJson(join(wdir, `${slug}.json`), base);
      bad.push(slug);
    }
    const child = spawn(process.execPath, [VALIDATE, '--data', join(dir, 'data')], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stderr.pause();
    const chunks = [];
    child.stderr.on('data', (c) => chunks.push(c));
    const closed = new Promise((res) => child.on('close', res));
    await new Promise((r) => setTimeout(r, 1000)); // 子が詰まったパイプに書き続ける時間
    child.stderr.resume();
    const code = await closed;
    const out = Buffer.concat(chunks).toString('utf8');
    assert.ok(Buffer.byteLength(out) > 64 * 1024, `出力が 64KB を超えていない (${Buffer.byteLength(out)}B): テストの前提が崩れた`);
    assert.equal(code, 1);
    assert.ok(out.includes(`${bad.at(-1)}.json`), `最後のファイル ${bad.at(-1)} の行が出力に無い (出力が途中で切れた)`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
