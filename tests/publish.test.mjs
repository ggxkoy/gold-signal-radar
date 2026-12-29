// Use disposable local remotes. Never read credentials or touch the working repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(
  new URL('../scripts/publish-ledger.sh', import.meta.url),
);
const names = ['data.json', 'history.json', 'quant-state.json'];

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gold-publish-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const output = join(root, 'outputs');
  const remote = join(root, 'remote.git'),
    folder = join(root, 'build');
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid',
    GITHUB_ACTIONS: 'true',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_OUTPUT: output,
  };
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim();
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'init', '-q', '-b', 'main', folder);
  git(folder, 'remote', 'add', 'origin', remote);
  mkdirSync(join(folder, 'mirror-site'));
  const change = (dir, value) => {
    for (const name of names)
      writeFileSync(join(dir, 'mirror-site', name), JSON.stringify(value));
  };
  change(folder, 1);
  git(folder, 'add', '.');
  git(folder, 'commit', '-qm', 'initial');
  git(folder, 'push', '-q', 'origin', 'HEAD:main');
  const current = () => git(remote, 'rev-parse', 'main');
  const initial = current();
  const competitor = join(root, 'competitor');
  git(root, 'clone', '-q', remote, competitor);
  change(competitor, 3);
  git(competitor, 'commit', '-qam', 'new main');
  const advance = () => git(competitor, 'push', '-q', 'origin', 'HEAD:main');
  const run = (event = 'workflow_dispatch', extras = {}) => {
    writeFileSync(output, '');
    const result = spawnSync('bash', [script], {
      cwd: folder,
      encoding: 'utf8',
      env: { ...env, GITHUB_EVENT_NAME: event, ...extras },
    });
    return { ...result, output: readFileSync(output, 'utf8').trim() };
  };
  change(folder, 2);
  return {
    root,
    remote,
    git,
    competitor,
    folder,
    run,
    current,
    advance,
    initial,
  };
}

test('push deploys the checked revision, updates publish only three JSON files, repeat is idempotent', (t) => {
  const { run, git, folder, remote, current, initial } = fixture(t);
  const push = run('push');
  assert.equal(push.status, 0, push.stderr);
  assert.equal(push.output, 'revision=' + initial);
  writeFileSync(join(folder, 'other.txt'), 'must not publish');
  git(folder, 'add', 'other.txt');
  const first = run('schedule');
  assert.equal(first.status, 0, first.stderr);
  assert.notEqual(current(), initial);
  assert.equal(first.output, 'revision=' + current());
  assert.equal(git(remote, 'rev-parse', 'main^'), initial);
  assert.equal(
    git(remote, 'diff', '--name-only', initial, 'main'),
    names.map((n) => 'mirror-site/' + n).join('\n'),
  );
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.equal(second.output, first.output);
});
test('a delayed job based on the wrong commit cannot publish or overwrite newer data', (t) => {
  const { run, advance, current } = fixture(t);
  advance();
  const newer = current();
  for (const event of ['push', 'schedule', 'workflow_dispatch']) {
    const result = run(event);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /obsolete/);
    assert.equal(result.output, '');
    assert.equal(current(), newer);
  }
});
test('a real non-fast-forward rejection after the first check suppresses the artifact', (t) => {
  const { run, competitor, git, folder, current } = fixture(t);
  const hook = join(folder, '.git', 'hooks', 'pre-commit');
  writeFileSync(
    hook,
    '#!/bin/sh\nunset GIT_INDEX_FILE GIT_DIR GIT_WORK_TREE GIT_PREFIX\ngit -C "$COMPETITOR" push -q origin HEAD:main\n',
    { mode: 0o755 },
  );
  const result = run('workflow_dispatch', { COMPETITOR: competitor });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /\[rejected\]/);
  assert.match(result.stdout, /obsolete/);
  assert.equal(result.output, '');
  assert.equal(current(), git(competitor, 'rev-parse', 'HEAD'));
});
test('refusal, an unreachable main and a non-main run fail without a revision', (t) => {
  const { run, git, folder, remote, initial, current } = fixture(t);
  writeFileSync(join(remote, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', {
    mode: 0o755,
  });
  const denied = run();
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /hook declined/);
  assert.equal(denied.output, '');
  assert.equal(current(), initial);
  assert.notEqual(
    run('workflow_dispatch', { GITHUB_REF: 'refs/heads/other' }).status,
    0,
  );
  git(folder, 'remote', 'remove', 'origin');
  const offline = run();
  assert.notEqual(offline.status, 0);
  assert.equal(offline.output, '');
});
