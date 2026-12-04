import { authenticate, siteChannel } from '../domain/roster.mjs';
import { compareInventory } from '../domain/protocol.mjs';
import { effectiveStatus, incidentFrames, inWindow } from '../domain/custody.mjs';
import { targetedRelease } from './catalog.mjs';
import { findReceipt, laneFor } from './receipts.mjs';
import { day, own, requireThat, stamp } from '../domain/values.mjs';

const signingDelay = 2 * day;
const reviewRoles = ['supervisor', 'custodian'];

function signer(state, material, channel, sites, received, message) {
  const key = own(state.roster.keys, material.key);
  requireThat(key && reviewRoles.includes(key.role), 'role_scope', message);
  return authenticate(state, material, key.role, channel, sites, received, signingDelay);
}

function checkFor(record, sequence) {
  return own(record.checks, String(sequence)) ?? null;
}

function affectedSummary(state, record) {
  return incidentFrames(state, record).map((frame) => {
    const check = checkFor(record, frame.body.sequence);
    return {
      sequence: frame.body.sequence, observed: frame.observed, digest: frame.digest,
      original: frame.outcome?.status ?? 'awaiting_prior_receipt',
      review: effectiveStatus(state, frame),
      checked: check ? { at: check.at, by: check.by, matched: check.matched } : null,
      note: check?.note ?? null,
    };
  });
}

export function openIncident(state, material, received) {
  const body = material.body;
  const owner = signer(state, material, body.channel, [body.site], received,
    '事故立案须为独立获准的负责人或保管人员');
  siteChannel(state, body.site, body.channel);
  const key = own(state.roster.keys, body.key);
  requireThat(key && key.role === 'station' && key.sites.includes(body.site) &&
    key.channels.includes(body.channel), 'incident_key', '受影响资格须为覆盖此站点及渠道的签收资格');
  requireThat(body.start < body.end && body.end <= material.time,
    'incident_window', '保管中断时段须先后有序且已在签署前结束');
  requireThat(!own(state.incidents, body.incident), 'incident_exists', '事故号已登记');
  for (const other of Object.values(state.incidents)) {
    if (other.site !== body.site || other.channel !== body.channel || other.key !== body.key) continue;
    requireThat(!(body.start < other.end && other.start < body.end),
      'incident_overlap', '同资格已有同一时段的待核事故');
  }
  const record = {
    id: body.incident, site: body.site, channel: body.channel, key: body.key,
    start: body.start, end: body.end, note: body.note, owner: owner.person,
    openedAt: received, checks: {},
  };
  state.incidents[body.incident] = record;
  return {
    incident: record.id, state: 'open', site: record.site, channel: record.channel,
    key: record.key, start: stamp(record.start), end: stamp(record.end),
    affected: affectedSummary(state, record),
  };
}

export function checkIncident(state, material, received) {
  const body = material.body;
  const record = own(state.incidents, body.incident);
  requireThat(record, 'unknown_incident', '未登记此事故');
  const checker = signer(state, material, record.channel, [record.site], received,
    '现场复核须为独立获准的负责人或保管人员');
  const holder = own(state.roster.keys, record.key);
  requireThat(checker.person !== holder.person && checker.person !== record.owner,
    'check_independence', '复核人员须独立于受影响签收人和事故立案人');
  requireThat(material.time >= record.openedAt, 'check_time', '复核签署早于事故立案');
  const frame = findReceipt(state, record.site, record.channel, body.sequence);
  requireThat(frame && frame.key === record.key && inWindow(record, frame.observed) &&
    frame.body.state === 'installed', 'check_target', '所指材料不属于此事故的保管中断时段');
  requireThat(body.digest !== null && body.digest === frame.digest,
    'check_digest', '复核须指明本次所核材料的原回执摘要');
  requireThat(frame.outcome, 'check_pending', '所核材料尚未对上序号，不能参与复核');
  // The review is an observation after this incident was logged; it must
  // fall after the interruption window closes and cannot reuse a signing
  // moment already used by another record in this case.
  requireThat(material.time >= record.end, 'check_time', '复核须在保管中断时段结束后进行');
  for (const [sequence, prior] of Object.entries(record.checks)) {
    requireThat(Number(sequence) !== body.sequence || prior.observed <= material.time,
      'check_order', '同一材料的复核时刻不能后退');
  }
  const release = targetedRelease(state, frame.body.release, record.site, record.channel);
  const difference = compareInventory(release.files, body.files);
  const matched = !Object.values(difference).some((items) => items.length > 0);
  record.checks[String(body.sequence)] = {
    by: checker.person, at: received, observed: material.time, note: body.note,
    digest: frame.digest, release: frame.body.release, matched, difference,
  };
  return {
    incident: record.id, sequence: body.sequence, digest: frame.digest,
    status: matched ? 'restored' : 'still_held', check: record.checks[String(body.sequence)],
    affected: affectedSummary(state, record),
  };
}

export function incidentView(state, id) {
  const record = own(state.incidents, id);
  requireThat(record, 'unknown_incident', '未登记此事故');
  const affected = affectedSummary(state, record);
  const held = affected.filter((row) => row.review !== 'confirmed').length;
  const pending = affected.filter((row) => !row.checked).length;
  // Until every affected material has matching field evidence the incident
  // stays on the review list; with no material yet it remains open for any
  // receipt that later turns up inside the same window.
  const status = affected.length === 0 ? 'open' : held ? 'reviewing' : 'resolved';
  return { ...record, status, affected, held, pending };
}

export function incidentList(state, site, channel) {
  const records = Object.values(state.incidents)
    .filter((record) => (!site || record.site === site) && (!channel || record.channel === channel))
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  const items = records.map((record) => {
    const affected = affectedSummary(state, record);
    const held = affected.filter((row) => row.review !== 'confirmed').length;
    return {
      id: record.id, site: record.site, channel: record.channel, key: record.key,
      start: stamp(record.start), end: stamp(record.end), openedAt: record.openedAt,
      affected: affected.length, held,
      status: affected.length === 0 ? 'open' : held ? 'reviewing' : 'resolved',
    };
  });
  return { total: items.length, items };
}
