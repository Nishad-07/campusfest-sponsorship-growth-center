// Tools the AI analyst can call. Each returns JSON computed live from the database,
// so answers always reflect the current (possibly edited or re-imported) data.
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, all, one, run, nowIso, getSetting } from './db.js';
import * as M from './metrics.js';

const S = (type, description, extra = {}) => ({ type, description, ...extra });

export const TOOL_DEFS = [
  { name: 'get_overview', description: 'Headline KPIs as of a date: signed deals/value, cash collected (ledger), projected cash, pipeline, targets vs actuals, bottleneck, data limits. Call this first for broad questions.', parameters: { type: 'object', properties: { as_of: S('string', 'Snapshot date YYYY-MM-DD (end of day IST). Omit for the app\'s current as-of date.') } } },
  { name: 'get_funnel', description: 'Funnel prospects -> reached -> responded -> conversations -> qualified -> opportunities -> proposals -> signed -> cash, with stage conversion %. Optional filters.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD'), campaign: S('string', 'Campaign name, id (SC01) or channel'), owner: S('string', 'Team member name'), industry: S('string', 'Brand industry') } } },
  { name: 'get_campaign_scorecard', description: 'Per-campaign KPIs: touches, positive response rate, opt-outs, conversations, qualified brands, opportunities, proposals, signed deals/value, win rate, avg deal, days to close, open & weighted pipeline, cash collected, budget/spend/ROI, and a rule-based health call (Scale / Change / Stop / Keep & watch) with reasons.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD') } } },
  { name: 'get_owner_scorecard', description: 'Per team-member workload and results: brands owned, dormant share, opportunities, stalled deals, signed value, open/overdue tasks, overload flag.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD') } } },
  { name: 'list_opportunities', description: 'List opportunities (latest stage as of date) with filters. stage can be a stage name, "open" or "closed".', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD'), stage: S('string', 'prospecting|contacted|proposal_sent|negotiating|partner_confirmed|lost|withdrawn|open|closed'), campaign: S('string', 'Campaign name or id'), owner: S('string', 'Owner name'), support_type: S('string', 'cash or in_kind'), brand: S('string', 'Brand name contains'), min_value: S('number', 'Minimum proposed value INR'), stalled_only: S('boolean', 'Only open deals unchanged for more than the stalled threshold'), sort: S('string', 'Field to sort desc, e.g. proposed_value_inr, days_in_stage'), limit: S('number', 'Max rows (<=200)') } } },
  { name: 'get_entity_details', description: 'Drill into one brand or opportunity: qualification history, contacts (with opt-outs), opportunity stage history, interaction timeline, collections, activations, tasks.', parameters: { type: 'object', properties: { name: S('string', 'Brand name, brand id, opportunity name or opportunity id'), as_of: S('string', 'YYYY-MM-DD') }, required: ['name'] } },
  { name: 'get_weekly_trend', description: 'Week-by-week touches, positive responses, conversations, new opportunities, confirmations, confirmed value and cash received, with cumulative totals.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD') } } },
  { name: 'get_targets', description: 'Active target version and history (qualified brands goal, confirmed partnerships goal, optional cash target), actual vs target, gap, days to event.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD') } } },
  { name: 'get_projection', description: 'Projected signed value and cash collected before the event using empirical stage win probabilities, time-to-event feasibility and a collection-rate assumption. Optionally override the collection rate.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD'), collection_rate_before_event: S('number', 'Override 0-1') } } },
  { name: 'get_recommendations', description: 'Rule-based recommendations (scale/change/stop/fix) with evidence and a suggested task for each.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD') } } },
  { name: 'get_collections', description: 'Collections ledger as of date: invoices, receipts, overdue, outstanding; flags simulated receipts.', parameters: { type: 'object', properties: { as_of: S('string', 'YYYY-MM-DD') } } },
  { name: 'list_tasks', description: 'Tasks/action items with owner, due date, status, priority, links.', parameters: { type: 'object', properties: { status: S('string', 'todo|in_progress|blocked|done|open'), owner: S('string', 'Owner name'), overdue_only: S('boolean', 'Only tasks past due as of the app date') } } },
  { name: 'query_data', description: 'Run ONE read-only SQL SELECT for questions the other tools do not cover. Raw history tables contain ALL versions: to get current state use the provided views (opp_latest, brand_qual_latest) which already pick the latest version (all-time, not as-of). Max 200 rows returned.', parameters: { type: 'object', properties: { sql: S('string', 'A single SELECT statement (SQLite dialect).') }, required: ['sql'] } },
  { name: 'calculate', description: 'Evaluate an arithmetic expression exactly (numbers, + - * / ( ) % and Math functions like round, min, max). Use for any derived numbers you quote.', parameters: { type: 'object', properties: { expression: S('string', 'e.g. (2240000-2000000)/2240000*100') }, required: ['expression'] } },
  { name: 'propose_action', description: 'Propose a change to the management tool. It is NOT executed: the user sees a confirmation card and must click Confirm. Use for create_task, update_task, update_campaign (status/budget/spend/targets/owner), create_campaign, update_opportunity (stage/value/owner), create_opportunity, record_payment.', parameters: { type: 'object', properties: { type: S('string', 'create_task|update_task|update_campaign|create_campaign|update_opportunity|create_opportunity|record_payment'), payload_json: S('string', 'JSON object with the fields for that action. create_task: {title, description, owner_name, due_date YYYY-MM-DD, priority high|medium|low, campaign, opportunity, brand}. update_task: {id, status, owner_name, due_date, ...}. update_campaign: {campaign, status active|scale|change|paused|stopped, budget_inr, spend_inr, target_deals, target_value_inr, notes, owner_name}. update_opportunity: {opportunity, stage, proposed_value_inr, confirmed_value_inr, owner_name, effective_date}. create_opportunity: {brand, campaign, support_type, proposed_value_inr, owner_name, stage}. record_payment: {collection_id or opportunity, amount_received, received_date}.'), rationale: S('string', 'One sentence: the evidence behind this action.') }, required: ['type', 'payload_json', 'rationale'] } },
];

export const SQL_SCHEMA = `
SQLite tables (source tables are de-duplicated; column "origin" = 'source' or 'app'):
- event(event_name, history_start, history_end, event_starts_at, event_ends_at, timezone, currency)
- targets(effective_at, qualified_brands_goal, confirmed_partnerships_goal, target_version)
- brands(brand_id, brand_name, industry, owner_name, owner_id, created_at)
- contacts(contact_id, contact_name, job_title, brand_id, brand_name, created_at)
- sponsor_campaigns(sponsor_campaign_id, campaign_name, channel, objective, audience, owner_name, planned_start_at, planned_end_at)
- campaign_plans(sponsor_campaign_id, status, budget_inr, spend_inr, target_deals, target_value_inr, notes)  -- app-entered; NULL = not set
- interactions(interaction_id, attempt_id, origin_interaction_id, brand_id, brand_name, contact_id, contact_name, sponsor_campaign_id, campaign_name, channel, event_type, outcome, summary, occurred_at)
    event_type: outreach_sent, delivered, replied, meeting_booked, meeting_held, opt_out, introduction_received, web_inbound
    outcome: sent, delivered, positive, neutral, not_interested, wrong_contact, scheduled, attended, do_not_contact, introduced, interest_submitted
    Root touches (one per attempt) = outreach_sent, introduction_received, web_inbound.
- brand_qualification(history_id, brand_id, brand_name, qualification_status, reason, source_campaign_name, sponsor_campaign_id, effective_at) -- FULL-STATE HISTORY
- opportunities(opportunity_id, opportunity_name, brand_id, brand_name, primary_contact_id, primary_contact_name, originating_campaign_name, sponsor_campaign_id, support_type cash|in_kind, created_at)
- opportunity_history(history_id, opportunity_id, opportunity_name, brand_id, brand_name, stage, proposed_value_inr, confirmed_value_inr, owner_name, owner_id, effective_at) -- FULL-STATE HISTORY
- activations(activation_id, brand_id, opportunity_id, attendee_campaign_id, attendee_campaign_name, activation_note, linked_at)
- collections(id, opportunity_id, milestone advance|balance|full, amount_due, due_date, amount_received, received_date, simulated 0|1, notes)
- tasks(id, title, description, owner_name, due_date, status, priority, sponsor_campaign_id, opportunity_id, brand_id, created_by, created_at)
Views: opp_latest (latest opportunity_history row per opportunity joined with support_type, sponsor_campaign_id, created_at);
       brand_qual_latest (latest brand_qualification row per brand).
Timestamps are ISO text with +05:30, so string comparison works (e.g. effective_at <= '2025-03-15T23:59:59+05:30').`;

let ro;
function readOnlyDb() {
  if (!ro) {
    ro = new DatabaseSync(DB_PATH, { readOnly: true });
  }
  return ro;
}

export function ensureViews(db) {
  db.exec(`
  DROP VIEW IF EXISTS opp_latest;
  CREATE VIEW opp_latest AS
    SELECT h.*, o.support_type, o.sponsor_campaign_id, o.originating_campaign_name, o.created_at AS opportunity_created_at
    FROM opportunity_history h JOIN opportunities o ON o.opportunity_id = h.opportunity_id
    WHERE h.seq = (SELECT h2.seq FROM opportunity_history h2 WHERE h2.opportunity_id = h.opportunity_id ORDER BY h2.effective_at DESC, h2.seq DESC LIMIT 1);
  DROP VIEW IF EXISTS brand_qual_latest;
  CREATE VIEW brand_qual_latest AS
    SELECT q.* FROM brand_qualification q
    WHERE q.seq = (SELECT q2.seq FROM brand_qualification q2 WHERE q2.brand_id = q.brand_id ORDER BY q2.effective_at DESC, q2.seq DESC LIMIT 1);`);
}

function safeSelect(sql) {
  const s = String(sql || '').trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(s)) throw new Error('Only a single SELECT (or WITH ... SELECT) statement is allowed.');
  if (/;/.test(s)) throw new Error('Only one statement is allowed.');
  if (/\b(insert|update|delete|drop|alter|create|attach|detach|pragma|replace|vacuum|reindex)\b/i.test(s)) throw new Error('Write/DDL keywords are not allowed in query_data.');
  const rows = readOnlyDb().prepare(s).all();
  return { row_count: rows.length, rows: rows.slice(0, 200), truncated: rows.length > 200 };
}

function safeCalc(expr) {
  const e = String(expr || '');
  const stripped = e.replace(/\b(?:Math\.)?(?:round|min|max|abs|floor|ceil|sqrt|pow)\b/g, '');
  if (!/^[\d\s+\-*/().,%]*$/.test(stripped)) throw new Error('Expression may contain only numbers, operators, parentheses and round/min/max/abs/floor/ceil/sqrt/pow.');
  const js = e.replace(/(?<!Math\.)\b(round|min|max|abs|floor|ceil|sqrt|pow)\b/g, 'Math.$1');
  // eslint-disable-next-line no-new-func
  const v = Function(`"use strict"; return (${js});`)();
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('Expression did not produce a finite number.');
  return { expression: e, result: v };
}

export function runTool(name, args = {}, ctx = {}) {
  const a = args || {};
  switch (name) {
    case 'get_overview': return M.overview(a.as_of);
    case 'get_funnel': return M.funnel(a.as_of, a);
    case 'get_campaign_scorecard': return M.campaignScorecard(a.as_of);
    case 'get_owner_scorecard': return M.ownerScorecard(a.as_of);
    case 'list_opportunities': return M.listOpportunities(a.as_of, a);
    case 'get_entity_details': return M.entityDetails(a.as_of, a.name);
    case 'get_weekly_trend': return M.weeklyTrend(a.as_of);
    case 'get_targets': return M.targetsView(a.as_of);
    case 'get_projection': return M.projection(a.as_of, a.collection_rate_before_event !== undefined ? { collection_rate_before_event: a.collection_rate_before_event } : {});
    case 'get_recommendations': return M.recommendations(a.as_of);
    case 'get_collections': { const s = M.snapshot(a.as_of); const cv = M.collectionsView(s); return { as_of: s.date, ...cv, rows: cv.rows.map(({ created_at, ...r }) => r) }; }
    case 'list_tasks': {
      let rows = all('SELECT * FROM tasks ORDER BY due_date, id');
      const asOf = M.resolveAsOf().date;
      if (a.status) rows = rows.filter((t) => (a.status === 'open' ? t.status !== 'done' : t.status === a.status));
      if (a.owner) rows = rows.filter((t) => (t.owner_name || '').toLowerCase().includes(String(a.owner).toLowerCase()));
      if (a.overdue_only) rows = rows.filter((t) => t.status !== 'done' && t.due_date && t.due_date < asOf);
      return { app_as_of_date: asOf, total: rows.length, rows };
    }
    case 'query_data': return safeSelect(a.sql);
    case 'calculate': return safeCalc(a.expression);
    case 'propose_action': {
      let payload;
      try { payload = typeof a.payload_json === 'string' ? JSON.parse(a.payload_json) : (a.payload_json || a.payload || {}); } catch { throw new Error('payload_json is not valid JSON.'); }
      const types = ['create_task', 'update_task', 'update_campaign', 'create_campaign', 'update_opportunity', 'create_opportunity', 'record_payment'];
      if (!types.includes(a.type)) throw new Error(`type must be one of ${types.join(', ')}`);
      const r = run('INSERT INTO pending_actions (session_id, type, payload, rationale, created_at) VALUES (?,?,?,?,?)', ctx.sessionId || null, a.type, JSON.stringify(payload), a.rationale || '', nowIso());
      const id = Number(r.lastInsertRowid);
      ctx.proposed?.push(id);
      return { pending_action_id: id, status: 'awaiting_user_confirmation', note: 'NOT saved yet. Shown to the user as a card with Confirm / Dismiss. Tell the user you have PROPOSED it and that they must click Confirm; never say it was created.' };
    }
    default: throw new Error(`Unknown tool ${name}`);
  }
}

export function contextHeader() {
  const ev = M.eventInfo();
  const asOf = M.resolveAsOf().date;
  const camps = all('SELECT sponsor_campaign_id, campaign_name, channel, owner_name FROM sponsor_campaigns ORDER BY sponsor_campaign_id');
  const owners = all('SELECT DISTINCT owner_name FROM opportunity_history UNION SELECT DISTINCT owner_name FROM brands').map((r) => r.owner_name).filter(Boolean);
  const cashTarget = getSetting('cash_target_inr', null);
  const counts = one(`SELECT (SELECT COUNT(*) FROM brands) b, (SELECT COUNT(*) FROM opportunities) o, (SELECT COUNT(*) FROM interactions) i, (SELECT COUNT(*) FROM tasks) t, (SELECT COUNT(*) FROM collections WHERE amount_received > 0) r, (SELECT COUNT(*) FROM collections WHERE simulated = 1) sim`);
  return { ev, asOf, camps, owners, cashTarget, counts };
}
