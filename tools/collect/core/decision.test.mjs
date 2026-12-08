import { test } from 'node:test';
import assert from 'node:assert/strict';

import { decisionFrom } from './decision.mjs';

test('フォール系は pinfall', () => {
  assert.equal(decisionFrom('片エビ固め'), 'pinfall');
  assert.equal(decisionFrom('ジャーマンスープレックスホールド'), 'pinfall');
});

test('ギブアップは submission', () => {
  assert.equal(decisionFrom('ギブアップ'), 'submission');
});

test('リングアウトは countout', () => {
  assert.equal(decisionFrom('リングアウト'), 'countout');
});

// 「両者リングアウト」は引き分け。先に「リングアウト」を拾うと勝者のいない
// countout になり、検証器に落とされる。
test('両者〜は決着なしとして draw', () => {
  assert.equal(decisionFrom('両者リングアウト'), 'draw');
  assert.equal(decisionFrom('両者反則'), 'draw');
});

test('時間切れ引き分けは time-limit-draw', () => {
  assert.equal(decisionFrom('15分時間切れ引き分け'), 'time-limit-draw');
});

test('判断できないものは unknown', () => {
  assert.equal(decisionFrom('タイガーリリー'), 'unknown');
  assert.equal(decisionFrom(null), 'unknown');
});

// 「無効試合」は勝者がいない。unknown のままだと検証器が
// 「decision が unknown なのに winnerSideIndex が null」で興行ごと落とす。
test('無効試合は no-contest', () => {
  assert.equal(decisionFrom('無効試合'), 'no-contest');
  assert.equal(decisionFrom('ノーコンテスト'), 'no-contest');
});

// 関節技・絞め技の名前は「固め」「ホールド」で終わる。フォール系の語で
// 先に拾うと pinfall になり、data/ の手入力（submission）と毎回食い違う。
test('関節技・絞め技は「固め」「ホールド」で終わっても submission', () => {
  for (const t of ['腕ひしぎ逆十字固め', 'サソリ固め', '脇固め',
    'スリーパーホールド・ウィズ・アナル', 'クロス式アンクルホールド']) {
    assert.equal(decisionFrom(t), 'submission', t);
  }
});

test('片エビ固め・横入り式エビ固めはフォールのまま pinfall', () => {
  assert.equal(decisionFrom('片エビ固め'), 'pinfall');
  assert.equal(decisionFrom('横入り式エビ固め'), 'pinfall');
  assert.equal(decisionFrom('外道クラッチ'), 'pinfall');
});

// レフェリーが止めたあとフォールで決まる表記。先頭の TKO で拾うと knockout。
test('→ で連なるときは最後の決着を採る', () => {
  assert.equal(decisionFrom('TKO→片エビ固め'), 'pinfall');
  assert.equal(decisionFrom('腕ひしぎ逆十字固め→レフェリーストップ'), 'knockout');
});

test('→ があっても決着なしの語が優先', () => {
  assert.equal(decisionFrom('両者リングアウト→試合続行'), 'draw');
});

// 関節技で止められた TKO は knockout。関節技の語を先に見ると submission に悪化する。
test('胴締めスリーパーホールドによりTKO → knockout', () => {
  assert.equal(decisionFrom('胴締めスリーパーホールドによりTKO'), 'knockout');
  assert.equal(decisionFrom('アームロックによりレフェリーストップ'), 'knockout');
});

// 逆エビ固めはボストンクラブ系の関節技。矢印でつながる場合は末尾を採る既存規則のまま。
test('逆エビ固めは submission', () => {
  assert.equal(decisionFrom('逆エビ固め'), 'submission');
  assert.equal(decisionFrom('逆エビ固め→体固め'), 'pinfall');
});

// 全角数字は NFKC で半角に揃えてから判定する。
test('足４の字固め（全角数字）は submission', () => {
  assert.equal(decisionFrom('足４の字固め'), 'submission');
  assert.equal(decisionFrom('足4の字固め'), 'submission');
});
