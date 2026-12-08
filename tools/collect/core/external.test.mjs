import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isExternalName } from './external.mjs';

test('公式の大会名が他団体参戦の角括弧で始まるものだけ true', () => {
  for (const t of ['他団体参戦', '他団体', '他団体出場', '海外遠征', 'JTO']) {
    assert.equal(isExternalName(`【${t}】サンプル`), true, t);
  }
  assert.equal(isExternalName(' 【他団体参戦】前に空白'), true);
});

test('角括弧が先頭に無い・別の語・文字列でないものは false', () => {
  assert.equal(isExternalName('STARDOM【他団体参戦】'), false);
  assert.equal(isExternalName('【王者】サンプル'), false);
  assert.equal(isExternalName(null), false);
  assert.equal(isExternalName(undefined), false);
});
