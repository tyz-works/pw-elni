import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mergeLlmMatch, findCardFor, pairWithCards, fillWinners } from './llm-merge.mjs';

const CARD = {
  order: 1,
  timeLimitMinutes: 30,
  subtitle: null,
  names: ['ウルフアロン', 'HENARE'],
  durationSeconds: 541,
  finishText: 'リバースアングルスラム→片エビ固め',
};
const LLM = {
  order: 1,
  sides: [{ names: ['ウルフアロン'] }, { names: ['HENARE'] }],
  winnerSideIndex: 0,
  decision: 'unknown',
};

test('陣営は LLM、時間と決まり手はカードから取る', () => {
  const { match, problems } = mergeLlmMatch(LLM, CARD);
  assert.deepEqual(problems, []);
  assert.deepEqual(match.sides, [
    { names: ['ウルフアロン'], teamName: null },
    { names: ['HENARE'], teamName: null },
  ]);
  assert.equal(match.timeLimitMinutes, 30);
  assert.equal(match.result.durationSeconds, 541);
  assert.equal(match.result.finishText, 'リバースアングルスラム→片エビ固め');
  assert.equal(match.result.winnerSideIndex, 0);
});

// 新日本の「第0試合」はカード側で dark に振る。その区別を落とさない。
test('カードの segment を引き継ぐ', () => {
  const { match } = mergeLlmMatch(LLM, { ...CARD, segment: 'dark' });
  assert.equal(match.segment, 'dark');
});

// 決まり手はカードに書かれている。LLM の判断より公式の文字列を優先する。
test('決着はカードの決まり手から決める', () => {
  const { match } = mergeLlmMatch({ ...LLM, decision: 'submission' }, CARD);
  assert.equal(match.result.decision, 'pinfall', '片エビ固めなので pinfall');
});

test('カードの決まり手から決められなければ LLM の判断を使う', () => {
  const card = { ...CARD, finishText: 'レフェリーストップ' };
  const { match } = mergeLlmMatch({ ...LLM, decision: 'pinfall' }, card);
  assert.equal(match.result.decision, 'knockout', 'カードから決まる場合はそちら');

  const card2 = { ...CARD, finishText: null };
  const { match: m2 } = mergeLlmMatch({ ...LLM, decision: 'submission' }, card2);
  assert.equal(m2.result.decision, 'submission');
});

// ここが LLM の出力を非 LLM で検算する部分。
test('カードに無い選手名を返してきたら採らない', () => {
  const bad = { ...LLM, sides: [{ names: ['ウルフアロン'] }, { names: ['実在しない選手'] }] };
  const { match, problems } = mergeLlmMatch(bad, CARD);
  assert.equal(match, null);
  assert.match(problems[0], /実在しない選手/);
});

test('カードにいる選手を落としていたら採らない', () => {
  const missing = { ...LLM, sides: [{ names: ['ウルフアロン'] }] };
  const { match, problems } = mergeLlmMatch(missing, CARD);
  assert.equal(match, null);
  assert.match(problems[0], /HENARE/);
});

test('表記のゆれは同じ名前として扱う', () => {
  const card = { ...CARD, names: ['鷹木 信悟', 'ジェイク・リー'] };
  const llm = { ...LLM, sides: [{ names: ['鷹木信悟'] }, { names: ['ジェイクリー'] }] };
  const { match, problems } = mergeLlmMatch(llm, card);
  assert.deepEqual(problems, []);
  assert.ok(match);
});

test('カードに無い試合順は採らない', () => {
  const { match, problems } = mergeLlmMatch({ ...LLM, order: 99 }, undefined);
  assert.equal(match, null);
  assert.match(problems[0], /99/);
});

test('王座戦の副題から王座名を取る', () => {
  const card = { ...CARD, subtitle: '『サンプル王座』選手権試合' };
  const { match } = mergeLlmMatch(LLM, card);
  assert.equal(match.titleName, 'サンプル王座');
});

// 勝者が分からない試合はスキーマ上「決着なし」としか表せない。
// 推測で勝者を作らず、結果ごと未確定にする。
test('勝者が分からなければ結果を未確定にする', () => {
  const { match } = mergeLlmMatch({ ...LLM, winnerSideIndex: -1 }, { ...CARD, finishText: null });
  assert.equal(match.result, null);
});

test('引き分けは勝者なしのまま結果を残す', () => {
  const card = { ...CARD, finishText: '時間切れ引き分け' };
  const { match } = mergeLlmMatch({ ...LLM, winnerSideIndex: -1 }, card);
  assert.equal(match.result.decision, 'time-limit-draw');
  assert.equal(match.result.winnerSideIndex, null);
});

// 記事本文の数え方と公式カードの番号が一致しない興行がある
// （AEW との共催興行で LLM が 12 試合と数え、カードは 9 試合だった）。
// 番号ではなく選手名の集合で突き合わせる。
test('選手名の集合でカードを引き当てる', () => {
  const cards = [
    { ...CARD, order: 1, names: ['A', 'B'] },
    { ...CARD, order: 2, names: ['ウルフアロン', 'HENARE'] },
  ];
  const { match, problems } = mergeLlmMatch({ ...LLM, order: 99 }, findCardFor(LLM, cards));
  assert.deepEqual(problems, []);
  assert.equal(match.order, 2, 'カード側の試合順を採る');
});

test('表記のゆれがあっても引き当てる', () => {
  const cards = [{ ...CARD, order: 3, names: ['鷹木 信悟', 'ジェイク・リー'] }];
  const llm = { ...LLM, sides: [{ names: ['鷹木信悟'] }, { names: ['ジェイク・リー'] }] };
  assert.equal(findCardFor(llm, cards)?.order, 3);
});

test('どのカードとも合わなければ引き当てない', () => {
  const cards = [{ ...CARD, order: 1, names: ['A', 'B'] }];
  assert.equal(findCardFor(LLM, cards), undefined);
});

test('同じ顔合わせが 2 試合あれば引き当てない', () => {
  const cards = [{ ...CARD, order: 1 }, { ...CARD, order: 5 }];
  assert.equal(findCardFor(LLM, cards), undefined, 'どちらか決められないなら採らない');
});

// 同じ顔合わせが 2 度組まれることがある（引き分け後の延長戦など）。
// どちらも本物の試合なので、出現順で対応付ける。
test('同じ顔合わせが複数あれば出現順で対応付ける', () => {
  const cards = [
    { ...CARD, order: 7, durationSeconds: 300, finishText: '時間切れ引き分け' },
    { ...CARD, order: 7, durationSeconds: 18, finishText: 'タイガースープレックスホールド' },
  ];
  const llms = [
    { ...LLM, order: 7, winnerSideIndex: -1 },
    { ...LLM, order: 7, winnerSideIndex: 0 },
  ];
  const pairs = pairWithCards(llms, cards);
  assert.equal(pairs.length, 2);
  assert.equal(pairs[0].card.durationSeconds, 300);
  assert.equal(pairs[1].card.durationSeconds, 18);
});

test('カードより多く返してきた分は対応付かない', () => {
  const pairs = pairWithCards([LLM, LLM], [CARD]);
  assert.ok(pairs[0].card);
  assert.equal(pairs[1].card, undefined);
});

// --- fillWinners: DOM で陣営が分かっている試合の勝者だけを LLM から取る ---

const target = (order, sides, extra = {}) => ({
  order, segment: 'card', names: sides.flat(), sides,
  pending: { decision: 'pinfall', finishText: '体固め', durationSeconds: 600 }, ...extra,
});
const rawMatch = (order, sides) => ({
  order, segment: 'card', sides: sides.map((names) => ({ names, teamName: null })), result: null,
});
const llmOf = (order, sides, winnerSideIndex, decision = 'pinfall') => ({
  order, sides: sides.map((names) => ({ names })), winnerSideIndex, decision,
});

test('fillWinners: 陣営が DOM と一致すれば、LLM の勝者を DOM 側の index で結果に入れる', () => {
  const sides = [['A', 'B'], ['C', 'D']];
  const matches = [rawMatch(1, sides)];
  // LLM は陣営を逆順に返してもよい。DOM の index に直す
  const { filled, problems } = fillWinners(matches, [llmOf(1, [['C', 'D'], ['A', 'B']], 0)], [target(1, sides)]);
  assert.deepEqual(problems, []);
  assert.equal(filled, 1);
  assert.deepEqual(matches[0].result, {
    winnerSideIndex: 1, decision: 'pinfall', finishText: '体固め', durationSeconds: 600,
  });
});

test('fillWinners: 陣営分けが DOM と合わなければ採らない', () => {
  const sides = [['A', 'B'], ['C', 'D']];
  const matches = [rawMatch(1, sides)];
  const { filled, problems } = fillWinners(matches, [llmOf(1, [['A', 'C'], ['B', 'D']], 0)], [target(1, sides)]);
  assert.equal(filled, 0);
  assert.equal(matches[0].result, null);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /陣営/);
});

test('fillWinners: カードに無い名前・抜けがあれば採らない', () => {
  const sides = [['A'], ['B']];
  for (const bad of [[['A'], ['Z']], [['A'], []], [['A', 'B'], ['A']]]) {
    const matches = [rawMatch(1, sides)];
    const { filled, problems } = fillWinners(matches, [llmOf(1, bad, 0)], [target(1, sides)]);
    assert.equal(filled, 0);
    assert.equal(matches[0].result, null);
    assert.equal(problems.length, 1);
  }
});

test('fillWinners: 勝者が読み取れない（-1・範囲外）なら結果を作らない', () => {
  const sides = [['A'], ['B']];
  for (const w of [-1, 2, null]) {
    const matches = [rawMatch(1, sides)];
    const { filled, problems } = fillWinners(matches, [llmOf(1, sides, w)], [target(1, sides)]);
    assert.equal(filled, 0);
    assert.equal(matches[0].result, null);
    assert.equal(problems.length, 1);
  }
});

test('fillWinners: LLM が引き分け・無効と言うのに公式の決まり手は決着なら採らない（食い違い）', () => {
  const sides = [['A'], ['B']];
  const matches = [rawMatch(1, sides)];
  const { filled, problems } = fillWinners(matches, [llmOf(1, sides, 0, 'draw')], [target(1, sides)]);
  assert.equal(filled, 0);
  assert.equal(problems.length, 1);
});

test('fillWinners: 対象に無い顔合わせ・同じ試合を 2 度返したものは採らない', () => {
  const sides = [['A'], ['B']];
  const matches = [rawMatch(1, sides)];
  const { filled, problems } = fillWinners(matches,
    [llmOf(1, sides, 0), llmOf(1, sides, 1), llmOf(2, [['X'], ['Y']], 0)], [target(1, sides)]);
  assert.equal(filled, 1);
  assert.equal(matches[0].result.winnerSideIndex, 0, '最初の 1 件だけ');
  assert.equal(problems.length, 2);
});

test('fillWinners: 同じ顔合わせが対象に 2 試合あれば決められないので採らない', () => {
  const sides = [['A'], ['B']];
  const matches = [rawMatch(1, sides), rawMatch(2, sides)];
  const { filled } = fillWinners(matches, [llmOf(1, sides, 0)], [target(1, sides), target(2, sides)]);
  assert.equal(filled, 0);
});

test('fillWinners: 名前は名寄せと同じ正規化で比べる（空白・全半角）', () => {
  const sides = [['ザイオン'], ['オ デッセイ']];
  const matches = [rawMatch(1, sides)];
  const { filled } = fillWinners(matches, [llmOf(1, [['ザイオン'], ['オデッセイ']], 1)], [target(1, sides)]);
  assert.equal(filled, 1);
});
