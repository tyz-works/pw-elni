// 一括収集（過去へ遡る）のための共通の道具。
//
// 日次の収集は直近だけで足りるので、既定では何も変えない。環境変数
// COLLECT_SINCE=YYYY-MM-DD を指定したときだけ、
//   - 月で一覧を引く団体（ddt / stardom）がその月まで遡る
//   - run.mjs が、その日より前の興行を取り込まない
// ページ送りで遡る団体（njpw / ajpw）は *_RESULT_PAGES で明示する。

/** @returns {string | null} 'YYYY-MM-DD'。未指定は null。書式違反は失敗にする（黙って無視しない） */
export function sinceFromEnv(env = process.env) {
  const v = env.COLLECT_SINCE;
  if (v === undefined || v === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) {
    throw new Error(`COLLECT_SINCE は YYYY-MM-DD で指定する: ${v}`);
  }
  return v;
}

/**
 * since の月から today の月 + ahead か月先までの YYYYMM（昇順）。
 * since が today より先なら today の月から。
 */
export function monthsFrom(since, today, ahead = 0) {
  const [sy, sm] = since.split('-').map(Number);
  const [ty, tm] = today.split('-').map(Number);
  const start = sy * 12 + (sm - 1);
  const now = ty * 12 + (tm - 1);
  const end = now + ahead;
  const out = [];
  for (let i = Math.min(start, now); i <= end; i++) {
    out.push(`${Math.floor(i / 12)}${String((i % 12) + 1).padStart(2, '0')}`);
  }
  return out;
}

/** ページ数の環境変数。未指定・不正は fallback（既定 1 = 日次の既定） */
export function pagesFromEnv(name, env = process.env, fallback = 1) {
  const n = Number(env[name]);
  return Number.isInteger(n) && n >= 1 ? n : fallback;
}
