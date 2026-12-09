// daily.sh の「作業ツリーが綺麗か」の判定が、収集と無関係な未追跡で
// 止まらず、関係する変更では止まることを確かめる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const LIB = resolve(import.meta.dirname, 'daily-lib.sh');

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'daily-lib-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  mkdirSync(join(dir, 'data/events'), { recursive: true });
  writeFileSync(join(dir, 'data/events/a.json'), '{}\n');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return dir;
}

function blocking(dir) {
  return execFileSync('bash', ['-c', `. "${LIB}"; collect_blocking_changes`], {
    cwd: dir,
    encoding: 'utf8',
  }).trim();
}

test('綺麗なら何も出ない', () => {
  const dir = makeRepo();
  try {
    assert.equal(blocking(dir), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('data/ 外の未追跡（.claude/ など）では止まらない', () => {
  const dir = makeRepo();
  try {
    mkdirSync(join(dir, '.claude'));
    writeFileSync(join(dir, '.claude/settings.local.json'), '{}\n');
    writeFileSync(join(dir, 'scratch.txt'), 'x\n');
    assert.equal(blocking(dir), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tracked ファイルの変更は止める', () => {
  const dir = makeRepo();
  try {
    writeFileSync(join(dir, 'README.md'), 'changed\n');
    assert.match(blocking(dir), /README\.md/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('data/ 配下の未追跡は止める（ディレクトリ単位に畳まれず個別に出る）', () => {
  const dir = makeRepo();
  try {
    mkdirSync(join(dir, 'data/wrestlers'), { recursive: true });
    writeFileSync(join(dir, 'data/wrestlers/new.json'), '{}\n');
    assert.match(blocking(dir), /data\/wrestlers\/new\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
