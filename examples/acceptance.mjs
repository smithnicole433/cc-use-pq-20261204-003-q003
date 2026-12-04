import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { at, draft, files, observed, scenario, withFolder, wrong } from './scenario.mjs';

const entry = fileURLToPath(new URL('../bin/lesson-receipts.mjs', import.meta.url));

withFolder((folder) => {
  const { signed, roster } = scenario();
  const db = join(folder, 'sessions.sqlite');
  function invoke(args, input) {
    const child = spawnSync(process.execPath, [entry, ...args],
      { input: input === undefined ? undefined : JSON.stringify(input), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  }
  const operation = (verb, request, minute, input) => invoke([db, verb, request, at(minute), '-'], input);
  const submission = (request, received, key, kind, captured, body) =>
    operation('submit', request, received, signed(key, kind, captured, body));
  const current = (site, minute) => invoke([db, 'query', 'station', at(minute), '-'], { site, channel: 'starter' });

  operation('init', 'initialize', 0, roster);
  const proposed = submission('proposal', 1, 'writer', 'proposal', 1, draft());
  submission('approval', 2, 'reviewer', 'approval', 2,
    { release: 'primer-one', digest: proposed.digest, starts: at(3) });
  const late = submission('late', 8, 'northkey', 'receipt', 7, observed('north', 2, 'primer-one', wrong));
  assert.equal(late.status, 'awaiting_prior_receipt');
  const openedGap = current('north', 8);
  assert.deepEqual(openedGap.missing, [{ start: 1, end: 1 }]);
  const drained = submission('first', 9, 'northkey', 'receipt', 6, observed('north', 1, 'primer-one'));
  assert.deepEqual(drained.applied.map((item) => item.status), ['confirmed', 'inventory_mismatch']);
  submission('incident', 10, 'supervisor', 'case-open', 10,
    { case: 'wrong-copy', site: 'north', channel: 'starter', sequence: 2, note: '现场核对目录与已发布件不同' });
  submission('south', 11, 'southkey', 'receipt', 7, observed('south', 1, 'primer-one'));
  submission('recovered', 12, 'northkey', 'receipt', 12, observed('north', 3, 'primer-one', files));
  const closure = submission('close', 13, 'supervisor', 'case-close', 13,
    { case: 'wrong-copy', sequence: 3, note: '从已批准包重新复制并完成实测' });
  assert.equal(closure.state, 'closed');
  assert.equal(current('north', 13).status, 'ready');
  submission('suspend', 14, 'custodian', 'suspension', 14, { release: 'primer-one', reason: '资料停止用于现场课' });
  const stopped = current('north', 14);
  assert.equal(stopped.status, 'suspended');
  const history = invoke([db, 'as-known', String(closure.position), 'station', at(13), '-'],
    { site: 'north', channel: 'starter' });
  assert.equal(history.result.status, 'ready');
  const audit = invoke([db, 'audit']);
  assert.equal(audit.projection, 'verified');
  assert.equal(audit.through, 10);
  console.log(JSON.stringify({
    pending: late.status, drained: drained.applied.length,
    discrepancy: drained.applied.at(-1).status, recovered: closure.state,
    suspended: stopped.status, verified: audit.through,
  }));
});

withFolder((folder) => {
  const { signed, roster } = scenario();
  const db = join(folder, 'custody.sqlite');
  function invoke(args, input) {
    const child = spawnSync(process.execPath, [entry, ...args],
      { input: input === undefined ? undefined : JSON.stringify(input), encoding: 'utf8' });
    assert.equal(child.status, 0, child.stderr);
    return JSON.parse(child.stdout);
  }
  const operation = (verb, request, minute, input) => invoke([db, verb, request, at(minute), '-'], input);
  const submission = (request, received, key, kind, captured, body) =>
    operation('submit', request, received, signed(key, kind, captured, body));

  operation('init', 'initialize', 0, roster);
  const proposed = submission('proposal', 1, 'writer', 'proposal', 1, draft());
  submission('approval', 2, 'reviewer', 'approval', 2,
    { release: 'primer-one', digest: proposed.digest, starts: at(3) });
  submission('trusted', 4, 'northkey', 'receipt', 4, observed('north', 1, 'primer-one'));
  const unrelated = submission('unrelated', 5, 'southkey', 'receipt', 5, observed('south', 1, 'primer-one'));
  assert.equal(invoke([db, 'query', 'station', at(5), '-'], { site: 'north', channel: 'starter' }).status, 'ready');
  const filed = submission('custody', 8, 'supervisor', 'incident-open', 8,
    { incident: 'unattended', site: 'north', channel: 'starter', key: 'northkey',
      start: at(4), end: at(7), note: '签收设备在此时段无人保管' });
  assert.equal(filed.state, 'open');
  assert.deepEqual(filed.affected.map((row) => row.review), ['under_review']);
  const held = invoke([db, 'query', 'receipt', at(8), '-'], { site: 'north', channel: 'starter', sequence: 1 });
  assert.equal(held.status, 'under_review');
  assert.equal(held.recorded, 'confirmed');
  const late = submission('late-held', 9, 'northkey', 'receipt', 6, observed('north', 2, 'primer-one'));
  assert.equal(late.review, 'under_review');
  assert.equal(invoke([db, 'query', 'station', at(9), '-'], { site: 'south', channel: 'starter' }).status, 'ready');
  const check = submission('check', 10, 'deputy', 'incident-check', 10,
    { incident: 'unattended', sequence: 1, digest: held.digest,
      files, note: '独立核对实际课件' });
  assert.equal(check.status, 'restored');
  assert.equal(invoke([db, 'query', 'receipt', at(10), '-'],
    { site: 'north', channel: 'starter', sequence: 1 }).status, 'confirmed');
  assert.equal(invoke([db, 'query', 'station', at(10), '-'], { site: 'north', channel: 'starter' }).status,
    'under_review');
  const audit = invoke([db, 'audit']);
  assert.equal(audit.projection, 'verified');
  const view = invoke([db, 'query', 'incident', at(10), '-'], { incident: 'unattended' });
  console.log(JSON.stringify({
    filed: filed.state, held: held.status, late: late.review,
    unrelated: unrelated.status, checked: check.status, incident: view.status,
    verified: audit.through,
  }));
});
