// 決まり手の文字列 -> schema の decision。団体をまたいで同じ語彙を使うので
// アダプタから切り出してある。判断できないものは 'unknown'。
// 推測で埋めるより unknown のまま人間に回すほうがよい。
// 決着なしのパターンを先に見る。「両者リングアウト」を「リングアウト」で
// 拾うと勝者のいない countout になり、検証器に落とされる。
const DECISION = [
  [/無効試合|ノーコンテスト/, 'no-contest'],
  [/時間切れ/, 'time-limit-draw'],
  [/両者/, 'draw'],
  [/オーバー・ザ・トップロープ/, 'over-the-top-rope'],
  [/ギブアップ|ギブ/, 'submission'],
  // 明示の TKO/KO/レフェリーストップは関節技の語より先。「胴締めスリーパーホールドによりTKO」
  // は関節技で止められた TKO で、決着は knockout（submission にしない）。
  [/レフェリーストップ|TKO|KO/, 'knockout'],
  // 関節技・絞め技の名前は「固め」「ホールド」で終わるので、フォール系より先に見る。
  // 後ろに回すと「腕ひしぎ逆十字固め」「サソリ固め」が pinfall になる。
  // 列挙に無い技は従来どおり pinfall。「逆エビ固め」は入れていない: data/ の
  // 既存値が 17 件 pinfall で、入れると毎回 conflict になる（どちらが正しいかは
  // データ側の判断）。
  [/腕ひしぎ|逆十字|脇固め|腕固め|アームロック|アームバー|アンクルホールド|ヒールホールド|アキレス腱固め|サソリ固め|ボストンクラブ|STF|ストレッチ|スリーパー|チョークスリーパー|コブラツイスト|クロスフェイス|フェイスロック|ロメロスペシャル|卍固め|足4の字固め|四の字固め|キャメルクラッチ|ハーフボストン/, 'submission'],
  [/リングアウト/, 'countout'],
  [/反則/, 'disqualification'],
  [/固め|押さえ込み|丸め込み|クラッチ|フォール|ホールド/, 'pinfall'],
];

// 「TKO→片エビ固め」のように → で技が連なるときの決着は最後の技。先頭の語で
// 判定すると、レフェリーが止めた後にフォールで決まった試合が knockout になる。
// ただし決着なしの語（無効試合・時間切れ・両者）は → の前後どちらにあっても優先する。
const NO_RESULT = /無効試合|ノーコンテスト|時間切れ|両者/;

/** @param {string} text @returns {string} schema の decision */
export function decisionFrom(text) {
  const t = text ?? '';
  const tail = NO_RESULT.test(t) ? t : (t.split(/[→⇒]/).at(-1) ?? t);
  return DECISION.find(([re]) => re.test(tail))?.[1] ?? 'unknown';
}
