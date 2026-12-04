// A custody incident names one station qualification and one observation window.
// Receipts signed with that qualification and observed inside the half-open
// window [start, end) are held out of current use, but their recorded
// conclusion and the evidence given at the time are never rewritten.

export function inWindow(record, observed) {
  return record.start <= observed && observed < record.end;
}

function eligible(frame) {
  // Only a material installation attestation that was, or would become,
  // effective proof depends on custody. A receipt already recorded as
  // discrepant is unusable for other reasons and needs no custody hold.
  return frame.body.state === 'installed' &&
    (frame.outcome === null || frame.outcome.status === 'confirmed');
}

export function holdsFor(state, site, channel, frame) {
  const incidents = state.incidents ?? {};
  const matches = [];
  for (const record of Object.values(incidents)) {
    if (record.site !== site || record.channel !== channel) continue;
    if (record.key !== frame.key || !inWindow(record, frame.observed)) continue;
    if (!eligible(frame)) continue;
    matches.push(record);
  }
  return matches;
}

function fieldCheck(record, sequence) {
  return record.checks?.[String(sequence)] ?? null;
}

export function custodyStatus(state, frame) {
  const holds = holdsFor(state, frame.body.site, frame.body.channel, frame);
  const restored = [];
  const unresolved = [];
  for (const record of holds) {
    const check = fieldCheck(record, frame.body.sequence);
    if (check) restored.push({ incident: record.id, check });
    else unresolved.push(record.id);
  }
  return {
    held: holds.length > 0, incidents: holds.map((record) => record.id),
    restored, unresolved,
  };
}

// Current use of a receipt. Recorded outcomes below stay in the frame for
// history; this only decides what the present flow may rely on.
export function effectiveStatus(state, frame) {
  if (!frame) return 'awaiting_prior_receipt';
  const base = frame.outcome ? frame.outcome.status : 'awaiting_prior_receipt';
  const custody = custodyStatus(state, frame);
  if (!custody.held) return base;
  // A receipt remains held until new field evidence names it specifically and
  // shows the actual materials agree with the targeted release again. That
  // evidence lifts only the custody doubt; the recorded conclusion stands.
  if (custody.unresolved.length) return 'under_review';
  return custody.restored.every(({ check }) => check.matched) ? base : 'under_review';
}

export function incidentFrames(state, record) {
  const lane = state.lanes?.[record.site + '/' + record.channel];
  if (!lane) return [];
  return Object.values(lane.frames)
    .filter((frame) => frame.key === record.key && eligible(frame) &&
      inWindow(record, frame.observed))
    .sort((left, right) => left.body.sequence - right.body.sequence);
}
