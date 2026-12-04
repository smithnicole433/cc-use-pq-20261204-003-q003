import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, files, wrong } from '../examples/scenario.mjs';
import { readState } from '../views/status.mjs';
import { fixture } from './fixture.mjs';

const north = { site: 'north', channel: 'starter' };
const south = { site: 'south', channel: 'starter' };

function incidentBody(overrides = {}) {
  return {
    incident: 'lost-custody', site: 'north', channel: 'starter', key: 'northkey',
    start: at(4), end: at(7), note: '签收设备在此时段无人保管', ...overrides,
  };
}

test('filing an incident holds only the affected qualification and observation window', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  f.publish();
  f.record('north', 1, 4);
  f.record('south', 1, 5);
  assert.equal(f.query('station', north, 6).status, 'ready');
  const opened = f.submit('incident', 9, 'supervisor', 'incident-open', incidentBody());
  assert.equal(opened.state, 'open');
  assert.equal(opened.affected.length, 1);
  assert.equal(opened.affected[0].original, 'confirmed');
  assert.equal(opened.affected[0].review, 'under_review');

  // The affected proof stops being current proof, but its confirmation record,
  // digest and measured inventory given at the time remain queryable.
  const held = f.query('station', north, 9);
  assert.equal(held.status, 'under_review');
  const proof = f.query('receipt', { ...north, sequence: 1 }, 9);
  assert.equal(proof.status, 'under_review');
  assert.equal(proof.recorded, 'confirmed');
  assert.equal(proof.outcome.status, 'confirmed');
  assert.equal(proof.digest, opened.affected[0].digest);
  assert.deepEqual(proof.body.files, files);

  // Unrelated stations and the adjacent period keep their own evidence.
  assert.equal(f.query('station', south, 9).status, 'ready');
  const coverage = f.query('coverage', { ...north, start: 1, end: 3 }, 9);
  assert.equal(coverage.status, 'under_review');
  assert.equal(coverage.totals.review, 1);
  assert.equal(coverage.examples[0].sequence, 1);
  assert.deepEqual(coverage.examples[0].custody.unresolved, ['lost-custody']);
});

test('a late receipt on the held qualification enters review instead of booking onward', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  f.publish();
  f.record('north', 1, 4);
  assert.equal(f.query('station', north, 4).status, 'ready');
  f.submit('incident', 9, 'supervisor', 'incident-open', incidentBody());
  // Observed inside the custody gap but only received afterwards. Its sequence
  // drains and decides normally, yet it must not become an effective receipt.
  const late = f.record('north', 2, 6, 10, 'primer-one', files);
  assert.equal(late.status, 'confirmed');
  assert.deepEqual(late.applied.map((row) => row.status), ['confirmed']);
  assert.deepEqual(late.review, 'under_review');
  assert.deepEqual(late.incidents, ['lost-custody']);
  const station = f.query('station', north, 10);
  assert.equal(station.status, 'under_review');
  assert.equal(station.through, 2);
  assert.equal(station.last.status, 'under_review');
  const timeline = f.query('delivery-history', north, 10);
  assert.equal(timeline.items.at(-1).status, 'under_review');
  assert.equal(timeline.items.at(-1).conclusion.status, 'confirmed');
  assert.deepEqual(timeline.items.at(-1).custody.unresolved, ['lost-custody']);
});

test('field review must be independent, name the material and restores that use only', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  f.publish();
  f.record('north', 1, 4);
  f.submit('incident', 9, 'supervisor', 'incident-open', incidentBody());
  f.record('north', 2, 6, 10, 'primer-one', files);
  const first = f.query('receipt', { ...north, sequence: 1 }, 10);
  const second = f.query('receipt', { ...north, sequence: 2 }, 10);
  assert.equal(second.status, 'under_review');

  const check = (sequence, digest, minute, key = 'deputy', measured = files) => ({
    incident: 'lost-custody', sequence, digest, files: measured, note: '现场核对实际课件',
  });
  assert.throws(() => f.submit('station-check', 11, 'northkey', 'incident-check',
    check(1, first.digest, 11)), { code: 'role_scope' });
  assert.throws(() => f.submit('owner-check', 11, 'supervisor', 'incident-check',
    check(1, first.digest, 11)), { code: 'check_independence' });
  assert.throws(() => f.submit('unnamed', 11, 'deputy', 'incident-check',
    { incident: 'lost-custody', sequence: 1, files, note: '未指明所核材料' }), { code: 'check_digest' });
  assert.throws(() => f.submit('misnamed', 11, 'deputy', 'incident-check',
    check(1, second.digest, 11)), { code: 'check_digest' });
  assert.throws(() => f.submit('wrong-window', 11, 'deputy', 'incident-check',
    check(3, first.digest, 11)), { code: 'check_target' });
  // Re-inspection is an observation made after the interruption window and it
  // cannot be backdated inside it.
  assert.throws(() => f.submit('inside-window', 10, 'deputy', 'incident-check',
    check(1, first.digest), 6), { code: 'check_time' });

  const restored = f.submit('check-one', 11, 'deputy', 'incident-check',
    check(1, first.digest, 11));
  assert.equal(restored.status, 'restored');
  assert.equal(f.query('receipt', { ...north, sequence: 1 }, 11).status, 'confirmed');
  // Only the named material is restored; the other held receipt remains under
  // review, so the station cannot fall back into current use yet.
  assert.equal(f.query('receipt', { ...north, sequence: 2 }, 11).status, 'under_review');
  assert.equal(f.query('station', north, 11).status, 'under_review');

  const mismatch = f.submit('check-two-wrong', 12, 'deputy', 'incident-check',
    check(2, second.digest, 12, 'deputy', wrong));
  assert.equal(mismatch.status, 'still_held');
  assert.equal(mismatch.check.matched, false);
  assert.equal(f.query('receipt', { ...north, sequence: 2 }, 12).status, 'under_review');
  // Re-signing a revision of the check replaces it; a changed record cannot
  // be smuggled in under the original signed request number.
  assert.throws(() => f.submit('check-two-wrong', 12, 'deputy', 'incident-check',
    check(2, second.digest, 12)), { code: 'request_conflict' });
  // A later check may not claim an observation earlier than the one it
  // replaces.
  assert.throws(() => f.submit('backdated-check', 13, 'deputy', 'incident-check',
    check(2, second.digest, 13), 11), { code: 'check_order' });

  f.submit('check-two', 13, 'deputy', 'incident-check', check(2, second.digest, 13));
  assert.equal(f.query('station', north, 13).status, 'ready');
  const closed = f.query('incident', { incident: 'lost-custody' }, 13);
  assert.equal(closed.status, 'resolved');
  assert.equal(closed.held, 0);
  assert.deepEqual(closed.affected.map((row) => row.sequence), [1, 2]);
  assert.equal(closed.affected[0].checked.by, 'deputy-person');
  assert.equal(closed.affected[0].original, 'confirmed');
  // The original conclusions and the basis recorded at the time stay intact.
  assert.equal(f.query('receipt', { ...north, sequence: 1 }, 13).recorded, 'confirmed');
  assert.deepEqual(f.query('receipt', { ...north, sequence: 1 }, 13).body.files, files);
  assert.equal(f.register.audit().projection, 'verified');
});

test('adjacent period evidence stays usable and the incident remains on record', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  f.publish();
  const first = f.record('north', 1, 4);
  f.submit('incident', 9, 'supervisor', 'incident-open', incidentBody());
  // Observed exactly at the end of the custody window: outside the affected
  // period, so it is decided on its own evidence and never held.
  const adjacent = f.record('north', 2, 7, 10, 'primer-one', files);
  assert.equal(adjacent.status, 'confirmed');
  const second = f.query('receipt', { ...north, sequence: 2 }, 10);
  assert.equal(second.custody, undefined);
  assert.equal(f.query('station', north, 10).status, 'ready');
  const after = f.query('incident', { incident: 'lost-custody' }, 10);
  assert.deepEqual(after.affected.map((row) => row.sequence), [1]);
  assert.equal(after.status, 'reviewing');

  // The same person and qualification outside the window is untouched, and
  // a check cannot reach material outside the incident's affected period.
  const outside = { incident: 'lost-custody', sequence: 2, digest: second.digest, files, note: '核对' };
  assert.throws(() => f.submit('adjacent-next', 11, 'deputy', 'incident-check',
    outside), { code: 'check_target' });
  const list = f.query('incidents', { site: 'north' }, 10);
  assert.equal(list.total, 1);
  assert.equal(list.items[0].status, 'reviewing');

  // Historical replay at the moment of the original receipt still shows the
  // earlier conclusion, because filing never rewrites the past. The incident
  // itself was not yet known at that position.
  const snapshot = f.register.history(first.position);
  assert.equal(readState(snapshot.state, 'station', north, at(4)).status, 'ready');
  assert.throws(() => readState(snapshot.state, 'incident', { incident: 'lost-custody' }, at(4)),
    { code: 'unknown_incident' });
});

test('incident filing validates the boundary, target qualification and overlap', (t) => {
  const f = fixture();
  t.after(() => f.register.close());
  f.publish();
  f.record('north', 1, 4);
  const open = (request, body, minute = 9, key = 'supervisor') =>
    f.submit(request, minute, key, 'incident-open', body);
  assert.throws(() => open('backwards', incidentBody({ start: at(7), end: at(4) })), { code: 'incident_window' });
  assert.throws(() => open('future', incidentBody({ start: at(4), end: at(10) })), { code: 'incident_window' });
  assert.throws(() => open('bad-key', incidentBody({ key: 'writer' })), { code: 'incident_key' });
  assert.throws(() => open('south-key', incidentBody({ key: 'southkey' })), { code: 'incident_key' });
  assert.throws(() => open('station-filer', incidentBody(), 9, 'northkey'), { code: 'role_scope' });
  open('first', incidentBody());
  assert.equal(f.query('incident', { incident: 'lost-custody' }, 9).status, 'reviewing');
  assert.throws(() => open('same-id', incidentBody(), 13), { code: 'incident_exists' });
  assert.throws(() => open('overlap', incidentBody({ incident: 'again', start: at(5), end: at(8) }),
    13, 'supervisor'), { code: 'incident_overlap' });
  // Adjacent windows on the same qualification are separate matters.
  assert.equal(open('adjacent-filing', incidentBody({ incident: 'later', start: at(7), end: at(10) }), 11)
    .state, 'open');
});
