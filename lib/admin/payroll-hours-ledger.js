// Independent, pure first slice. No hosted route, persistence, payroll or billing write.
// Callers must authenticate actor/role and bind staff/visit identities to trusted records.
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const minute = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const positive = n => Number.isSafeInteger(n) && n > 0;
const nonnegative = n => Number.isSafeInteger(n) && n >= 0;
const fail = code => { throw Object.assign(new Error(code), {code}); };
const copy = value => structuredClone(value);
const MAX_MINUTES = 24 * 60;

function interval(start, end) {
  if (!minute(start) || !minute(end)) fail('invalid_interval');
  const length = (Date.parse(end) - Date.parse(start)) / 60000;
  if (!positive(length) || length > MAX_MINUTES) fail('invalid_interval');
  return length;
}
function actorId(actor) {
  if (!uuid(actor?.id) || !['staff','manager','owner'].includes(actor.role)) fail('forbidden');
}
function current(entry) { return entry.versions.at(-1); }
function checkRecord(entry) {
  if (!entry || !uuid(entry.id) || !uuid(entry.staffId) || !uuid(entry.visitId) ||
      !Array.isArray(entry.versions) || !entry.versions.length || !Array.isArray(entry.events)) fail('invalid_record');
}
function uniqueOperation(entry, operationId) {
  if (!uuid(operationId) || entry.events.some(event => event.operationId === operationId)) fail('duplicate_operation');
}
function text(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || /[\x00-\x1f]/.test(value)) fail('reason_required');
  return value.trim();
}
// Construct new evidence only from the authenticated worker. Scheduled/billed units are not inputs.
export function submitWorkedHours(actor, input, prior = null) {
  actorId(actor);
  if (actor.role !== 'staff' || actor.id !== input?.staffId || !uuid(input.id) || !uuid(input.visitId) ||
      !uuid(input.operationId) || !minute(input.submittedAt)) fail('forbidden');
  const workedMinutes = interval(input.actualStart, input.actualEnd);
  if (Date.parse(input.submittedAt) < Date.parse(input.actualEnd) || Date.parse(input.submittedAt) > Date.now()) fail('future_work');
  if (!nonnegative(input.unpaidBreakMinutes) || input.unpaidBreakMinutes >= workedMinutes) fail('invalid_break');
  let version = 1;
  if (prior) {
    checkRecord(prior);
    if (prior.id !== input.id || prior.staffId !== input.staffId || prior.visitId !== input.visitId) fail('identity_changed');
    uniqueOperation(prior,input.operationId);
    if (current(prior).status !== 'returned') fail('correction_required');
    if (input.expectedVersion !== current(prior).version) fail('stale_version');
    if (Date.parse(input.submittedAt) < Date.parse(prior.events.at(-1).at)) fail('invalid_decision_time');
    text(input.reason);
    version = input.expectedVersion + 1;
  } else if (input.expectedVersion !== 0) fail('stale_version');
  const saved = prior ? copy(prior) : {id:input.id,staffId:input.staffId,visitId:input.visitId,versions:[],events:[]};
  saved.versions.push({version,status:'submitted',actualStart:input.actualStart,actualEnd:input.actualEnd,
    workedMinutes,unpaidBreakMinutes:input.unpaidBreakMinutes,submittedAt:input.submittedAt,
    submitterId:actor.id,reason:prior?text(input.reason):null,approvedPayableMinutes:null});
  saved.events.push({operationId:input.operationId,kind:'submit',version,actorId:actor.id,at:input.submittedAt});
  return saved;
}
export function decideWorkedHours(actor, entry, input) {
  actorId(actor);checkRecord(entry);
  if (!['manager','owner'].includes(actor.role) || actor.id === entry.staffId) fail('forbidden');
  uniqueOperation(entry,input?.operationId);
  const latest = current(entry);
  if (input?.expectedVersion !== latest.version || latest.status !== 'submitted') fail('stale_version');
  if (!minute(input.decidedAt) || Date.parse(input.decidedAt) < Date.parse(latest.submittedAt) ||
      Date.parse(input.decidedAt) > Date.now()) fail('invalid_decision_time');
  if (!['approve','return'].includes(input.decision)) fail('invalid_decision');
  if (input.decision === 'approve') {
    // Approved payable units are a separate explicit decision, not billed units or elapsed time.
    if (!nonnegative(input.approvedPayableMinutes) ||
        input.approvedPayableMinutes > latest.workedMinutes - latest.unpaidBreakMinutes) fail('payable_unverified');
  } else if (input.approvedPayableMinutes !== undefined) fail('payable_unverified');
  const reason = input.decision === 'return' ? text(input.reason) : null;
  const saved = copy(entry), target = current(saved);
  target.status = input.decision === 'approve' ? 'approved' : 'returned';
  target.approvedPayableMinutes = input.decision === 'approve' ? input.approvedPayableMinutes : null;
  saved.events.push({operationId:input.operationId,kind:input.decision,version:latest.version,
    actorId:actor.id,at:input.decidedAt,reason});
  return saved;
}
// Approved evidence stays frozen. A signed correction is a separate record linked to it,
// never a revision or silent alteration of exported/approved evidence.
export function submitCorrection(actor, original, input) {
  actorId(actor);checkRecord(original);
  if (actor.role !== 'staff' || actor.id !== original.staffId || current(original).status !== 'approved' ||
      input?.originalId !== original.id || !uuid(input.id) || input.id === original.id) fail('forbidden');
  const reason = text(input.reason);
  if (!minute(input.submittedAt) || Date.parse(input.submittedAt) < Date.parse(original.events.at(-1).at)) fail('invalid_decision_time');
  const correction = submitWorkedHours(actor,{...input,staffId:original.staffId,visitId:original.visitId,
    expectedVersion:0});
  correction.correctionOf = {id:original.id,version:current(original).version};
  correction.versions[0].reason = reason;
  return correction;
}
const zonedDate = (formatter, at) => {
  const parts = Object.fromEntries(formatter.formatToParts(at).map(part=>[part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
};
const add = (row, kind, minutes) => { if (row[kind] !== null) row[kind] += minutes; };
// Explicit billing ledger is optional, independently sourced and NEVER inferred from time.
// When absent, billedMinutes stays null. A mismatch does not suppress hours reporting.
export function summarizeHours(actor, entries, {timeZone, billed = []} = {}) {
  actorId(actor);
  if (!['manager','owner'].includes(actor.role)) fail('forbidden');
  let formatter;
  try { formatter = new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
    formatter.format(new Date()); } catch { fail('invalid_time_zone'); }
  if (!Array.isArray(entries) || !Array.isArray(billed) || entries.length > 500 || billed.length > 500) fail('invalid_scope');
  const rows = new Map(), seen = new Set(), billing = new Set();
  const corrections = new Map();
  for (const entry of entries) {
    checkRecord(entry);
    if (!entry.correctionOf) continue;
    if (!uuid(entry.correctionOf.id) || !positive(entry.correctionOf.version) ||
        !entries.some(original => original.id === entry.correctionOf.id && original.staffId === entry.staffId &&
          original.visitId === entry.visitId && original.versions.some(v => v.version === entry.correctionOf.version && v.status === 'approved')))
      fail('correction_reconciliation_required');
    corrections.set(entry.correctionOf.id,[...(corrections.get(entry.correctionOf.id)||[]),entry.id]);
  }
  const get = (staffId,date) => {
    const key = staffId+':'+date;
    if (!rows.has(key)) rows.set(key,{staffId,date,workedMinutes:0,approvedPayableMinutes:0,
      billedMinutes:null,exceptions:[]});
    return rows.get(key);
  };
  for (const entry of entries) {
    checkRecord(entry);
    if (seen.has(entry.id)) fail('duplicate_record'); seen.add(entry.id);
    if (entry.correctionOf) continue; // Never count replacement evidence as additional work.
    const version=current(entry);
    if (!positive(version.version) || !['submitted','returned','approved'].includes(version.status) ||
        interval(version.actualStart,version.actualEnd)!==version.workedMinutes ||
        !nonnegative(version.unpaidBreakMinutes) || version.unpaidBreakMinutes>=version.workedMinutes ||
        (version.status==='approved' && (!nonnegative(version.approvedPayableMinutes) ||
          version.approvedPayableMinutes>version.workedMinutes-version.unpaidBreakMinutes)) ||
        (version.status!=='approved' && version.approvedPayableMinutes!==null)) fail('invalid_record');
    const perDay = new Map();
    for (let at=Date.parse(version.actualStart);at<Date.parse(version.actualEnd);at+=60000) {
      const date=zonedDate(formatter,new Date(at));
      perDay.set(date,(perDay.get(date)||0)+1);
    }
    // Break allocation across a day boundary requires actual break interval evidence.
    // Keep the hours visible, but hold payable attribution rather than guess.
    for (const [date,worked] of perDay) {
      const row=get(entry.staffId,date); add(row,'workedMinutes',worked);
      if (corrections.has(entry.id)) row.exceptions.push('correction_reconciliation_required:'+entry.id);
      if (version.status==='approved' && perDay.size===1) add(row,'approvedPayableMinutes',version.approvedPayableMinutes);
      else if (version.status==='approved') { row.approvedPayableMinutes=null; row.exceptions.push('payable_day_split_unverified:'+entry.id); }
      else row.exceptions.push('hours_not_approved:'+entry.id);
    }
  }
  for (const item of billed) {
    if (!uuid(item?.id) || billing.has(item.id) || !uuid(item.staffId) ||
        !/^\d{4}-\d\d-\d\d$/.test(item.date) ||
        !Number.isFinite(Date.parse(item.date+'T00:00:00.000Z')) ||
        new Date(item.date+'T00:00:00.000Z').toISOString().slice(0,10)!==item.date ||
        !nonnegative(item.minutes)) fail('invalid_billing_evidence');
    billing.add(item.id);
    const row=get(item.staffId,item.date);
    row.billedMinutes=(row.billedMinutes??0)+item.minutes;
    if (!Number.isSafeInteger(row.billedMinutes)) fail('invalid_billing_evidence');
  }
  const daily=[...rows.values()].sort((a,b)=>a.staffId.localeCompare(b.staffId)||a.date.localeCompare(b.date));
  const aggregate = (period) => {
    const sums=new Map();
    for (const row of daily) {
      const key=period==='month'?row.date.slice(0,7):(()=>{
        const d=new Date(row.date+'T00:00:00.000Z');
        d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
        return d.toISOString().slice(0,10);
      })();
      const id=row.staffId+':'+key;
      if (!sums.has(id)) sums.set(id,{staffId:row.staffId,periodStart:key,workedMinutes:0,
        approvedPayableMinutes:0,billedMinutes:null,exceptions:[]});
      const target=sums.get(id);
      target.workedMinutes+=row.workedMinutes;
      target.approvedPayableMinutes=target.approvedPayableMinutes===null||row.approvedPayableMinutes===null
        ? null : target.approvedPayableMinutes+row.approvedPayableMinutes;
      if (row.billedMinutes!==null) target.billedMinutes=(target.billedMinutes??0)+row.billedMinutes;
      target.exceptions.push(...row.exceptions);
    }
    return [...sums.values()].sort((a,b)=>a.staffId.localeCompare(b.staffId)||a.periodStart.localeCompare(b.periodStart));
  };
  return {schema:1,timeZone,daily,weekly:aggregate('week'),monthly:aggregate('month'),
    amountOwed:null,amountStatus:'confirmed_ech_pay_rules_missing',
    note:'Hours summary only; no payroll amount, payment, export or billing authority.'};
}
