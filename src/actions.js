// All writes go through here — used by the UI's REST endpoints and by AI-proposed actions after the user confirms.
// Opportunity edits append a new full-state history version (never overwrite), so as-of analytics stay correct.
import { getDb, all, one, run, nowIso, audit } from './db.js';
import { ensureCollectionSchedules } from './collections.js';
import { resolveAsOf, STAGES, CLOSED_LOST } from './metrics.js';

const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
const isDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const TASK_STATUS = ['todo', 'in_progress', 'blocked', 'done'];
const PRIORITY = ['high', 'medium', 'low'];
const PLAN_STATUS = ['active', 'scale', 'change', 'paused', 'stopped'];

function resolveOpp(ref) {
  if (!ref) return null;
  return one('SELECT * FROM opportunities WHERE opportunity_id = ?', ref)
    || one('SELECT * FROM opportunities WHERE lower(opportunity_name) = lower(?)', ref)
    || one('SELECT * FROM opportunities WHERE lower(opportunity_name) LIKE lower(?)', `%${ref}%`);
}
function resolveCampaign(ref) {
  if (!ref) return null;
  return one('SELECT * FROM sponsor_campaigns WHERE sponsor_campaign_id = ?', ref)
    || one('SELECT * FROM sponsor_campaigns WHERE lower(campaign_name) = lower(?)', ref)
    || one('SELECT * FROM sponsor_campaigns WHERE lower(campaign_name) LIKE lower(?)', `%${ref}%`);
}
function resolveBrand(ref) {
  if (!ref) return null;
  return one('SELECT * FROM brands WHERE brand_id = ?', ref) || one('SELECT * FROM brands WHERE lower(brand_name) = lower(?)', ref);
}

// ---------- tasks ----------
export function createTask(p, actor = 'user') {
  if (!p?.title || !String(p.title).trim()) throw bad('Task title is required.');
  if (p.due_date && !isDate(p.due_date)) throw bad('due_date must be YYYY-MM-DD.');
  const status = p.status || 'todo'; const priority = p.priority || 'medium';
  if (!TASK_STATUS.includes(status)) throw bad(`status must be one of ${TASK_STATUS.join(', ')}`);
  if (!PRIORITY.includes(priority)) throw bad(`priority must be one of ${PRIORITY.join(', ')}`);
  const camp = p.sponsor_campaign_id || p.campaign ? resolveCampaign(p.sponsor_campaign_id || p.campaign) : null;
  const opp = p.opportunity_id || p.opportunity ? resolveOpp(p.opportunity_id || p.opportunity) : null;
  const brand = p.brand_id || p.brand ? resolveBrand(p.brand_id || p.brand) : (opp ? { brand_id: opp.brand_id } : null);
  const r = run(`INSERT INTO tasks (title, description, owner_name, due_date, status, priority, sponsor_campaign_id, opportunity_id, brand_id, created_by, created_at, updated_at)
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
  String(p.title).trim(), p.description || null, p.owner_name || null, p.due_date || null, status, priority,
  camp?.sponsor_campaign_id || null, opp?.opportunity_id || null, brand?.brand_id || null, actor === 'ai' ? 'ai' : 'user', nowIso(), nowIso());
  const task = one('SELECT * FROM tasks WHERE id = ?', r.lastInsertRowid);
  audit(actor, 'create_task', 'task', task.id, task);
  return task;
}

export function updateTask(id, p, actor = 'user') {
  const t = one('SELECT * FROM tasks WHERE id = ?', id);
  if (!t) throw bad(`Task ${id} not found.`);
  const fields = ['title', 'description', 'owner_name', 'due_date', 'status', 'priority', 'sponsor_campaign_id', 'opportunity_id', 'brand_id'];
  const next = { ...t };
  for (const f of fields) if (p[f] !== undefined) next[f] = p[f] === '' ? null : p[f];
  if (!TASK_STATUS.includes(next.status)) throw bad(`status must be one of ${TASK_STATUS.join(', ')}`);
  if (!PRIORITY.includes(next.priority)) throw bad(`priority must be one of ${PRIORITY.join(', ')}`);
  if (next.due_date && !isDate(next.due_date)) throw bad('due_date must be YYYY-MM-DD.');
  run(`UPDATE tasks SET title=?, description=?, owner_name=?, due_date=?, status=?, priority=?, sponsor_campaign_id=?, opportunity_id=?, brand_id=?, updated_at=? WHERE id=?`,
    next.title, next.description, next.owner_name, next.due_date, next.status, next.priority, next.sponsor_campaign_id, next.opportunity_id, next.brand_id, nowIso(), id);
  audit(actor, 'update_task', 'task', id, p);
  return one('SELECT * FROM tasks WHERE id = ?', id);
}

export function deleteTask(id, actor = 'user') {
  const r = run('DELETE FROM tasks WHERE id = ?', id);
  if (!r.changes) throw bad(`Task ${id} not found.`);
  audit(actor, 'delete_task', 'task', id, {});
  return { deleted: id };
}

// ---------- campaigns ----------
export function updateCampaign(ref, p, actor = 'user') {
  const c = resolveCampaign(ref);
  if (!c) throw bad(`Campaign "${ref}" not found.`);
  const plan = one('SELECT * FROM campaign_plans WHERE sponsor_campaign_id = ?', c.sponsor_campaign_id) || {};
  const num = (v, name) => {
    if (v === undefined) return undefined;
    if (v === null || v === '') return null;
    const n = Number(v); if (!Number.isFinite(n) || n < 0) throw bad(`${name} must be a non-negative number.`); return n;
  };
  const next = {
    status: p.status ?? plan.status ?? 'active',
    budget_inr: num(p.budget_inr, 'budget_inr') !== undefined ? num(p.budget_inr, 'budget_inr') : plan.budget_inr ?? null,
    spend_inr: num(p.spend_inr, 'spend_inr') !== undefined ? num(p.spend_inr, 'spend_inr') : plan.spend_inr ?? null,
    target_deals: num(p.target_deals, 'target_deals') !== undefined ? num(p.target_deals, 'target_deals') : plan.target_deals ?? null,
    target_value_inr: num(p.target_value_inr, 'target_value_inr') !== undefined ? num(p.target_value_inr, 'target_value_inr') : plan.target_value_inr ?? null,
    notes: p.notes !== undefined ? p.notes : plan.notes ?? null,
  };
  if (!PLAN_STATUS.includes(next.status)) throw bad(`status must be one of ${PLAN_STATUS.join(', ')}`);
  run(`INSERT INTO campaign_plans (sponsor_campaign_id, status, budget_inr, spend_inr, target_deals, target_value_inr, notes, updated_at) VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(sponsor_campaign_id) DO UPDATE SET status=excluded.status, budget_inr=excluded.budget_inr, spend_inr=excluded.spend_inr,
       target_deals=excluded.target_deals, target_value_inr=excluded.target_value_inr, notes=excluded.notes, updated_at=excluded.updated_at`,
  c.sponsor_campaign_id, next.status, next.budget_inr, next.spend_inr, next.target_deals, next.target_value_inr, next.notes, nowIso());
  if (p.owner_name) run('UPDATE sponsor_campaigns SET owner_name = ? WHERE sponsor_campaign_id = ?', p.owner_name, c.sponsor_campaign_id);
  audit(actor, 'update_campaign', 'campaign', c.sponsor_campaign_id, p);
  return { ...one('SELECT * FROM sponsor_campaigns WHERE sponsor_campaign_id = ?', c.sponsor_campaign_id), plan: one('SELECT * FROM campaign_plans WHERE sponsor_campaign_id = ?', c.sponsor_campaign_id) };
}

export function createCampaign(p, actor = 'user') {
  if (!p?.campaign_name) throw bad('campaign_name is required.');
  const channels = ['email', 'linkedin', 'introduction', 'web_inbound', 'event', 'referral', 'other'];
  if (p.channel && !channels.includes(p.channel)) throw bad(`channel must be one of ${channels.join(', ')}`);
  if (resolveCampaign(p.campaign_name)?.campaign_name?.toLowerCase() === p.campaign_name.toLowerCase()) throw bad('A campaign with that name already exists.');
  const n = (one("SELECT COUNT(*) AS n FROM sponsor_campaigns").n || 0) + 1;
  let id = `SC${String(n).padStart(2, '0')}`;
  while (one('SELECT 1 AS x FROM sponsor_campaigns WHERE sponsor_campaign_id = ?', id)) id = `SC${String(Math.floor(Math.random() * 900) + 100)}`;
  const { date } = resolveAsOf();
  run(`INSERT INTO sponsor_campaigns (campaign_name, channel, objective, audience, owner_name, planned_start_at, planned_end_at, created_at, sponsor_campaign_id, owner_id, origin)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'app')`, p.campaign_name, p.channel || 'other', p.objective || null, p.audience || null, p.owner_name || null,
  p.planned_start_at || `${date}T09:00:00+05:30`, p.planned_end_at || null, `${date}T09:00:00+05:30`, id, null);
  updateCampaign(id, { status: 'active', budget_inr: p.budget_inr ?? null, spend_inr: p.spend_inr ?? null, target_deals: p.target_deals ?? null, target_value_inr: p.target_value_inr ?? null, notes: p.notes ?? null }, actor);
  audit(actor, 'create_campaign', 'campaign', id, p);
  return one('SELECT * FROM sponsor_campaigns WHERE sponsor_campaign_id = ?', id);
}

// ---------- opportunities ----------
export function updateOpportunityStage(ref, p, actor = 'user') {
  const o = resolveOpp(ref);
  if (!o) throw bad(`Opportunity "${ref}" not found.`);
  const latest = one('SELECT * FROM opportunity_history WHERE opportunity_id = ? ORDER BY effective_at DESC, seq DESC LIMIT 1', o.opportunity_id);
  const stage = p.stage || latest?.stage;
  if (![...STAGES, ...CLOSED_LOST].includes(stage)) throw bad(`stage must be one of ${[...STAGES, ...CLOSED_LOST].join(', ')}`);
  const proposed = p.proposed_value_inr !== undefined && p.proposed_value_inr !== '' ? Number(p.proposed_value_inr) : latest?.proposed_value_inr ?? 0;
  if (!Number.isFinite(proposed) || proposed < 0) throw bad('proposed_value_inr must be a non-negative number.');
  let confirmed = 0;
  if (stage === 'partner_confirmed') {
    confirmed = p.confirmed_value_inr !== undefined && p.confirmed_value_inr !== '' ? Number(p.confirmed_value_inr) : (latest?.stage === 'partner_confirmed' ? latest.confirmed_value_inr : proposed);
    if (!Number.isFinite(confirmed) || confirmed < 0) throw bad('confirmed_value_inr must be a non-negative number.');
  }
  const owner = p.owner_name || latest?.owner_name || null;
  // Effective time: end of the chosen day (default = the app's as-of date), never before the latest existing version.
  const day = p.effective_date && isDate(p.effective_date) ? p.effective_date : resolveAsOf().date;
  let eff = `${day}T23:59:00+05:30`;
  if (latest && latest.effective_at >= eff) {
    const d = new Date(new Date(latest.effective_at).getTime() + 60000 + 330 * 60000);
    eff = `${d.toISOString().slice(0, 19)}+05:30`;
  }
  const hid = `APP-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  run(`INSERT INTO opportunity_history (opportunity_name, brand_name, stage, proposed_value_inr, confirmed_value_inr, owner_name, effective_at, history_id, opportunity_id, brand_id, owner_id, origin)
       VALUES (?,?,?,?,?,?,?,?,?,?,?, 'app')`, o.opportunity_name, o.brand_name, stage, proposed, confirmed, owner, eff, hid, o.opportunity_id, o.brand_id, latest?.owner_id || null);
  ensureCollectionSchedules();
  audit(actor, 'update_opportunity', 'opportunity', o.opportunity_id, { from: latest?.stage, to: stage, proposed, confirmed, owner, effective_at: eff });
  return { opportunity_id: o.opportunity_id, opportunity_name: o.opportunity_name, previous_stage: latest?.stage, stage, proposed_value_inr: proposed, confirmed_value_inr: confirmed, owner_name: owner, effective_at: eff };
}

export function createOpportunity(p, actor = 'user') {
  const b = resolveBrand(p.brand_id || p.brand);
  if (!b) throw bad(`Brand "${p.brand_id || p.brand}" not found.`);
  const c = resolveCampaign(p.sponsor_campaign_id || p.campaign);
  if (!c) throw bad('A valid originating campaign is required.');
  const support = p.support_type || 'cash';
  if (!['cash', 'in_kind'].includes(support)) throw bad('support_type must be cash or in_kind.');
  const n = one('SELECT COUNT(*) AS n FROM opportunities').n + 1;
  let id = `O${String(n).padStart(3, '0')}`;
  while (one('SELECT 1 AS x FROM opportunities WHERE opportunity_id = ?', id)) id = `O${Math.floor(Math.random() * 9000) + 1000}`;
  const name = p.opportunity_name || `${b.brand_name} festival partnership ${n}`;
  const { date } = resolveAsOf();
  const day = p.effective_date && isDate(p.effective_date) ? p.effective_date : date;
  const contact = one('SELECT * FROM contacts WHERE brand_id = ? ORDER BY seq LIMIT 1', b.brand_id);
  run(`INSERT INTO opportunities (opportunity_name, brand_name, primary_contact_name, originating_campaign_name, support_type, created_at, opportunity_id, brand_id, primary_contact_id, sponsor_campaign_id, origin)
       VALUES (?,?,?,?,?,?,?,?,?,?, 'app')`, name, b.brand_name, contact?.contact_name || null, c.campaign_name, support, `${day}T09:00:00+05:30`, id, b.brand_id, contact?.contact_id || null, c.sponsor_campaign_id);
  updateOpportunityStage(id, { stage: p.stage || 'prospecting', proposed_value_inr: p.proposed_value_inr ?? 0, owner_name: p.owner_name || b.owner_name, effective_date: day }, actor);
  audit(actor, 'create_opportunity', 'opportunity', id, p);
  return one('SELECT * FROM opportunities WHERE opportunity_id = ?', id);
}

// ---------- collections ----------
export function recordPayment(collectionId, p, actor = 'user') {
  const c = one('SELECT * FROM collections WHERE id = ?', collectionId);
  if (!c) throw bad(`Collection line ${collectionId} not found.`);
  const amount = p.amount_received === undefined ? c.amount_due : Number(p.amount_received);
  if (!Number.isFinite(amount) || amount < 0) throw bad('amount_received must be a non-negative number.');
  if (amount > c.amount_due * 1.5) throw bad('amount_received is far above the invoice amount; check the figure.');
  const date = p.received_date || resolveAsOf().date;
  if (!isDate(date)) throw bad('received_date must be YYYY-MM-DD.');
  run('UPDATE collections SET amount_received = ?, received_date = ?, simulated = 0, notes = COALESCE(?, notes) WHERE id = ?', amount, amount ? date : null, p.notes || null, collectionId);
  audit(actor, 'record_payment', 'collection', collectionId, { amount, date });
  return one('SELECT * FROM collections WHERE id = ?', collectionId);
}

export function findCollection(ref) {
  if (ref === undefined || ref === null) return null;
  if (/^\d+$/.test(String(ref))) return one('SELECT * FROM collections WHERE id = ?', Number(ref));
  const o = resolveOpp(ref);
  return o ? one("SELECT * FROM collections WHERE opportunity_id = ? AND (amount_received IS NULL OR amount_received < amount_due) ORDER BY due_date LIMIT 1", o.opportunity_id) : null;
}

// ---------- dispatcher for confirmed AI actions ----------
export function executeAction(type, payload, actor = 'ai') {
  switch (type) {
    case 'create_task': return createTask(payload, actor);
    case 'update_task': return updateTask(payload.id, payload, actor);
    case 'update_campaign': return updateCampaign(payload.campaign || payload.sponsor_campaign_id, payload, actor);
    case 'create_campaign': return createCampaign(payload, actor);
    case 'update_opportunity': return updateOpportunityStage(payload.opportunity || payload.opportunity_id, payload, actor);
    case 'create_opportunity': return createOpportunity(payload, actor);
    case 'record_payment': {
      const c = findCollection(payload.collection_id ?? payload.opportunity ?? payload.opportunity_id);
      if (!c) throw bad('No open collection line found for that reference.');
      return recordPayment(c.id, payload, actor);
    }
    default: throw bad(`Unknown action type "${type}".`);
  }
}

export function listAudit(limit = 100) { return all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit); }
export { getDb };
