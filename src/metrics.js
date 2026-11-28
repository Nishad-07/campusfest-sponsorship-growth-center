// Metrics engine. Every number in the dashboard AND every number the AI analyst quotes comes from here,
// computed live from SQLite for a chosen "as-of" date (end of that day, India time).
// Rules enforced (from the dataset Read-me):
//  * full-state histories -> take the LATEST version <= cutoff per entity; never sum versions
//  * only events with occurred_at <= cutoff count (no leakage of later outcomes into earlier snapshots)
//  * outreach attempts, contacts, brands, qualified brands and confirmed partnerships are different populations
//  * confirmed partnership value is NOT cash collected; cash comes only from the collections ledger
import { all, one, getSetting } from './db.js';

export const STAGES = ['prospecting', 'contacted', 'proposal_sent', 'negotiating', 'partner_confirmed'];
export const CLOSED_LOST = ['lost', 'withdrawn'];
const RANK = { prospecting: 1, contacted: 2, proposal_sent: 3, negotiating: 4, partner_confirmed: 5, lost: 0, withdrawn: 0 };
const ROOT_EVENTS = ['outreach_sent', 'introduction_received', 'web_inbound'];

// Thresholds that drive Scale / Change / Stop calls. Same numbers as Slide 3 of the strategy.
export const THRESHOLDS = {
  scale_min_signed: 3,
  scale_min_win_rate: 0.6,
  stop_min_touches: 50,
  stop_max_positive_rate: 0.08,
  change_min_opps_no_win: 5,
  optout_change_rate: 0.02,
  stalled_days: 10,          // 2025 median cycle created->confirmed was 10 days
  overdue_grace_days: 0,
  owner_overload_ratio: 2,   // brands owned vs median owner
  min_sample_for_rate: 5,
};

export const DEFAULT_ASSUMPTIONS = {
  collection_rate_before_event: 0.85, // share of invoiced cash expected to land before the festival (assumption)
  fallback_stage_win_prob: { prospecting: 0.2, contacted: 0.3, proposal_sent: 0.45, negotiating: 0.6 },
};

const fmtDate = (d) => d.toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((new Date(b.slice(0, 10)) - new Date(a.slice(0, 10))) / 86400000);
const sum = (arr, f = (x) => x) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const round = (x, d = 1) => (x === null || x === undefined || Number.isNaN(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const pct = (n, d) => (d ? round((100 * n) / d, 1) : null);
const median = (arr) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b); const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function eventInfo() {
  const ev = one('SELECT * FROM event LIMIT 1') || {};
  return {
    event_name: ev.event_name, history_start: ev.history_start?.slice(0, 10), history_end: ev.history_end?.slice(0, 10),
    event_starts_at: ev.event_starts_at, event_ends_at: ev.event_ends_at, timezone: ev.timezone, currency: ev.currency,
  };
}

export function resolveAsOf(asOf) {
  const ev = eventInfo();
  let date = asOf || getSetting('as_of', null) || ev.history_end || fmtDate(new Date());
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw Object.assign(new Error(`as_of must be YYYY-MM-DD, got "${date}"`), { status: 400 });
  return { date, cutoff: `${date}T23:59:59+05:30` };
}

// ---------- snapshot: the as-of view of every entity ----------
export function snapshot(asOfArg) {
  const { date, cutoff } = resolveAsOf(asOfArg);
  const ev = eventInfo();
  const brands = all('SELECT * FROM brands WHERE created_at <= ? ORDER BY seq', cutoff);
  const campaigns = all(`SELECT c.*, p.status AS plan_status, p.budget_inr, p.spend_inr, p.target_deals, p.target_value_inr, p.notes AS plan_notes
                         FROM sponsor_campaigns c LEFT JOIN campaign_plans p ON p.sponsor_campaign_id = c.sponsor_campaign_id ORDER BY c.sponsor_campaign_id`);
  const interactions = all('SELECT * FROM interactions WHERE occurred_at <= ? ORDER BY occurred_at, seq', cutoff);

  const qualRows = all('SELECT * FROM brand_qualification WHERE effective_at <= ? ORDER BY effective_at, seq', cutoff);
  const qualLatest = new Map();
  for (const q of qualRows) qualLatest.set(q.brand_id, q);

  const opps = all('SELECT * FROM opportunities WHERE created_at <= ? ORDER BY seq', cutoff);
  const histRows = all('SELECT * FROM opportunity_history WHERE effective_at <= ? ORDER BY effective_at, seq', cutoff);
  const hist = new Map();
  for (const h of histRows) {
    const e = hist.get(h.opportunity_id) || { versions: [] };
    e.versions.push(h);
    hist.set(h.opportunity_id, e);
  }
  const oppView = [];
  for (const o of opps) {
    const e = hist.get(o.opportunity_id);
    if (!e) continue; // no stage recorded yet as of cutoff
    const latest = e.versions[e.versions.length - 1];
    const maxRank = Math.max(...e.versions.map((v) => RANK[v.stage] ?? 0));
    let confirmedAt = null;
    let prev = null;
    for (const v of e.versions) { if (v.stage === 'partner_confirmed' && prev !== 'partner_confirmed') confirmedAt = v.effective_at; prev = v.stage; }
    // the date the CURRENT stage started (for stalled detection)
    let stageSince = latest.effective_at;
    for (let i = e.versions.length - 1; i >= 0 && e.versions[i].stage === latest.stage; i--) stageSince = e.versions[i].effective_at;
    oppView.push({
      opportunity_id: o.opportunity_id, opportunity_name: o.opportunity_name, brand_id: o.brand_id, brand_name: o.brand_name,
      sponsor_campaign_id: o.sponsor_campaign_id, originating_campaign_name: o.originating_campaign_name, support_type: o.support_type,
      primary_contact_name: o.primary_contact_name, created_at: o.created_at,
      stage: latest.stage, owner_name: latest.owner_name, proposed_value_inr: latest.proposed_value_inr || 0,
      confirmed_value_inr: latest.stage === 'partner_confirmed' ? latest.confirmed_value_inr || 0 : 0,
      last_change_at: latest.effective_at, stage_since: stageSince, days_in_stage: daysBetween(stageSince, date),
      reached_proposal: maxRank >= 3, max_stage_rank: maxRank,
      ever_confirmed: e.versions.some((v) => v.stage === 'partner_confirmed'),
      confirmed_at: latest.stage === 'partner_confirmed' ? confirmedAt : null,
      first_confirmed_at: e.versions.find((v) => v.stage === 'partner_confirmed')?.effective_at || null,
      is_open: RANK[latest.stage] >= 1 && RANK[latest.stage] <= 4,
      versions: e.versions.length,
    });
  }
  const target = one('SELECT * FROM targets WHERE effective_at <= ? ORDER BY effective_at DESC, seq DESC LIMIT 1', cutoff) || null;
  const targetHistory = all('SELECT * FROM targets ORDER BY effective_at, seq');
  const collections = all(`SELECT c.*, o.opportunity_name, o.brand_name, o.sponsor_campaign_id FROM collections c
                           LEFT JOIN opportunities o ON o.opportunity_id = c.opportunity_id ORDER BY c.due_date, c.id`);
  const tasks = all('SELECT * FROM tasks ORDER BY CASE status WHEN \'done\' THEN 1 ELSE 0 END, due_date, id');
  return { date, cutoff, ev, brands, campaigns, interactions, qualLatest, oppView, target, targetHistory, collections, tasks };
}

// ---------- collections as of date ----------
export function collectionsView(s) {
  const confirmedNow = new Set(s.oppView.filter((o) => o.stage === 'partner_confirmed').map((o) => o.opportunity_id));
  const rows = s.collections.map((c) => {
    const received = c.received_date && c.received_date <= s.date ? c.amount_received || 0 : 0;
    const active = confirmedNow.has(c.opportunity_id);
    let status;
    if (!active && !received) status = 'cancelled_or_not_confirmed';
    else if (received >= c.amount_due) status = 'received';
    else if (c.due_date && c.due_date < s.date) status = 'overdue';
    else status = 'scheduled';
    return { ...c, received_as_of: received, outstanding: active ? Math.max(0, c.amount_due - received) : 0, status, deal_active: active };
  });
  const live = rows.filter((r) => r.status !== 'cancelled_or_not_confirmed');
  return {
    rows,
    invoiced_total: sum(live, (r) => r.amount_due),
    received_total: sum(rows, (r) => r.received_as_of),
    received_simulated: sum(rows.filter((r) => r.simulated), (r) => r.received_as_of),
    overdue_total: sum(rows.filter((r) => r.status === 'overdue'), (r) => r.outstanding),
    overdue_count: rows.filter((r) => r.status === 'overdue').length,
    outstanding_total: sum(live, (r) => r.outstanding),
    receipts_recorded: rows.filter((r) => r.received_as_of > 0).length,
  };
}

// ---------- funnel ----------
export function funnel(asOf, filters = {}) {
  const s = snapshot(asOf);
  let brandIds = new Set(s.brands.map((b) => b.brand_id));
  const { campaign, owner, industry } = filters;
  const campRow = campaign ? matchCampaign(s.campaigns, campaign) : null;
  if (campaign && !campRow) return { error: `No campaign matches "${campaign}". Known: ${s.campaigns.map((c) => c.campaign_name).join(', ')}` };
  if (industry) brandIds = new Set(s.brands.filter((b) => (b.industry || '').toLowerCase() === industry.toLowerCase()).map((b) => b.brand_id));
  if (owner) brandIds = new Set(s.brands.filter((b) => (b.owner_name || '').toLowerCase() === owner.toLowerCase() && brandIds.has(b.brand_id)).map((b) => b.brand_id));

  let inter = s.interactions.filter((i) => brandIds.has(i.brand_id));
  if (campRow) inter = inter.filter((i) => i.sponsor_campaign_id === campRow.sponsor_campaign_id);
  const brandsWith = (pred) => new Set(inter.filter(pred).map((i) => i.brand_id));
  const reached = brandsWith((i) => ROOT_EVENTS.includes(i.event_type));
  const responded = brandsWith((i) => i.event_type === 'replied' || i.event_type === 'introduction_received' || i.event_type === 'web_inbound');
  const positive = brandsWith((i) => (i.event_type === 'replied' && i.outcome === 'positive') || i.event_type === 'introduction_received' || i.event_type === 'web_inbound');
  const conversations = brandsWith((i) => i.event_type === 'meeting_held');
  const qualified = [...s.qualLatest.values()].filter((q) => q.qualification_status === 'qualified' && brandIds.has(q.brand_id) && (!campRow || q.sponsor_campaign_id === campRow.sponsor_campaign_id));
  let opps = s.oppView.filter((o) => brandIds.has(o.brand_id));
  if (campRow) opps = opps.filter((o) => o.sponsor_campaign_id === campRow.sponsor_campaign_id);
  if (owner && !industry) opps = s.oppView.filter((o) => (o.owner_name || '').toLowerCase() === owner.toLowerCase() && (!campRow || o.sponsor_campaign_id === campRow.sponsor_campaign_id));
  const proposals = opps.filter((o) => o.reached_proposal);
  const signed = opps.filter((o) => o.stage === 'partner_confirmed');
  const signedCash = signed.filter((o) => o.support_type === 'cash');
  const cv = collectionsView(s);
  const oppIds = new Set(opps.map((o) => o.opportunity_id));
  const cash = sum(cv.rows.filter((r) => oppIds.has(r.opportunity_id)), (r) => r.received_as_of);

  const prospects = campRow ? reached.size : brandIds.size;
  const stages = [
    { key: 'prospects', label: campRow ? 'Brands reached by campaign' : 'Prospect brands in CRM', count: prospects, unit: 'brands' },
    ...(campRow ? [] : [{ key: 'reached', label: 'Brands reached (any touch)', count: reached.size, unit: 'brands' }]),
    { key: 'responded', label: 'Brands responded / inbound', count: responded.size, unit: 'brands' },
    { key: 'conversations', label: 'Conversations (meeting held)', count: conversations.size, unit: 'brands' },
    { key: 'qualified', label: 'Qualified brands (latest status)', count: qualified.length, unit: 'brands' },
    { key: 'opportunities', label: 'Opportunities created', count: opps.length, unit: 'opportunities' },
    { key: 'proposals', label: 'Proposals sent (reached proposal stage)', count: proposals.length, unit: 'opportunities' },
    { key: 'signed', label: 'Signed deals (partner_confirmed)', count: signed.length, value_inr: sum(signed, (o) => o.confirmed_value_inr), unit: 'opportunities' },
    { key: 'cash', label: 'Cash collected (ledger receipts)', count: cv.rows.filter((r) => oppIds.has(r.opportunity_id) && r.received_as_of > 0).length, value_inr: cash, unit: 'receipts' },
  ];
  for (let i = 1; i < stages.length; i++) stages[i].conversion_from_prev_pct = pct(stages[i].count, stages[i - 1].count);
  // biggest relative drop between consecutive count stages (exclude the cash stage: different unit)
  let bottleneck = null;
  for (let i = 1; i < stages.length - 1; i++) {
    const c = stages[i].conversion_from_prev_pct;
    if (c !== null && (bottleneck === null || c < bottleneck.conversion_pct)) bottleneck = { from: stages[i - 1].label, to: stages[i].label, conversion_pct: c };
  }
  return {
    as_of: s.date, filters: { campaign: campRow?.campaign_name || null, owner: owner || null, industry: industry || null },
    stages, bottleneck,
    signed_value_inr: sum(signed, (o) => o.confirmed_value_inr),
    signed_cash_value_inr: sum(signedCash, (o) => o.confirmed_value_inr),
    signed_in_kind_value_inr: sum(signed.filter((o) => o.support_type !== 'cash'), (o) => o.confirmed_value_inr),
    notes: [
      'Stages are different populations (brands vs opportunities), so they are not strictly nested; e.g. a brand can be qualified without an opportunity.',
      'Signed value is the reported confirmed partnership value; it is not proof of cash receipt. Cash collected comes only from the collections ledger.',
    ],
  };
}

function matchCampaign(campaigns, q) {
  const ql = String(q).toLowerCase();
  return campaigns.find((c) => c.sponsor_campaign_id.toLowerCase() === ql)
    || campaigns.find((c) => c.campaign_name.toLowerCase() === ql)
    || campaigns.find((c) => c.campaign_name.toLowerCase().includes(ql) || c.channel === ql);
}

// ---------- stage win probabilities from closed history ----------
export function stageWinProbabilities(s) {
  const closed = s.oppView.filter((o) => !o.is_open);
  const out = {};
  for (const st of ['prospecting', 'contacted', 'proposal_sent', 'negotiating']) {
    const r = RANK[st];
    const pool = closed.filter((o) => o.max_stage_rank >= r || (o.stage !== 'partner_confirmed' && o.max_stage_rank === 0 && r === 1));
    const won = pool.filter((o) => o.stage === 'partner_confirmed').length;
    const n = pool.length;
    out[st] = n >= THRESHOLDS.min_sample_for_rate
      ? { p: round(won / n, 3), n, source: 'empirical (closed opportunities as of date)' }
      : { p: DEFAULT_ASSUMPTIONS.fallback_stage_win_prob[st], n, source: 'assumption (sample too small)' };
  }
  return out;
}

// ---------- campaign scorecard + health ----------
export function campaignScorecard(asOf) {
  const s = snapshot(asOf);
  const cv = collectionsView(s);
  const probs = stageWinProbabilities(s);
  const rows = s.campaigns.map((c) => {
    const I = s.interactions.filter((i) => i.sponsor_campaign_id === c.sponsor_campaign_id);
    const roots = I.filter((i) => ROOT_EVENTS.includes(i.event_type));
    const replies = I.filter((i) => i.event_type === 'replied');
    const positive = replies.filter((i) => i.outcome === 'positive');
    const inboundLike = I.filter((i) => i.event_type === 'introduction_received' || i.event_type === 'web_inbound');
    const optOuts = I.filter((i) => i.event_type === 'opt_out');
    const brandsReached = new Set(roots.map((i) => i.brand_id));
    const meetingsHeldBrands = new Set(I.filter((i) => i.event_type === 'meeting_held').map((i) => i.brand_id));
    const qualified = [...s.qualLatest.values()].filter((q) => q.sponsor_campaign_id === c.sponsor_campaign_id && q.qualification_status === 'qualified').length;
    const O = s.oppView.filter((o) => o.sponsor_campaign_id === c.sponsor_campaign_id);
    const signed = O.filter((o) => o.stage === 'partner_confirmed');
    const lost = O.filter((o) => CLOSED_LOST.includes(o.stage));
    const open = O.filter((o) => o.is_open);
    const closedN = signed.length + lost.length;
    const cycle = signed.map((o) => daysBetween(o.created_at, o.first_confirmed_at)).filter((d) => d >= 0);
    const signedValue = sum(signed, (o) => o.confirmed_value_inr);
    const cashValue = sum(signed.filter((o) => o.support_type === 'cash'), (o) => o.confirmed_value_inr);
    const oppIds = new Set(O.map((o) => o.opportunity_id));
    const cashCollected = sum(cv.rows.filter((r) => oppIds.has(r.opportunity_id)), (r) => r.received_as_of);
    const weighted = sum(open, (o) => o.proposed_value_inr * (probs[o.stage]?.p ?? 0));
    // attempt-level: share of root touches whose attempt produced a positive reply or a booked meeting
    const posAttempts = new Set(I.filter((i) => (i.event_type === 'replied' && i.outcome === 'positive') || i.event_type === 'meeting_booked').map((i) => i.attempt_id));
    const positiveRate = roots.length ? roots.filter((r) => posAttempts.has(r.attempt_id)).length / roots.length : null;
    const row = {
      sponsor_campaign_id: c.sponsor_campaign_id, campaign_name: c.campaign_name, channel: c.channel, owner_name: c.owner_name,
      plan_status: c.plan_status || 'active', origin: c.origin,
      touches: roots.length, brands_reached: brandsReached.size, replies: replies.length, positive_replies: positive.length,
      intros_or_inbound: inboundLike.length, positive_response_rate_pct: positiveRate === null ? null : round(positiveRate * 100, 1),
      opt_outs: optOuts.length, opt_out_rate_pct: pct(optOuts.length, roots.length),
      conversations: meetingsHeldBrands.size, conversation_rate_pct: pct(meetingsHeldBrands.size, brandsReached.size),
      qualified_brands: qualified,
      opportunities: O.length, proposals: O.filter((o) => o.reached_proposal).length,
      signed_deals: signed.length, signed_value_inr: signedValue, signed_cash_value_inr: cashValue,
      lost_or_withdrawn: lost.length, open_opportunities: open.length, open_pipeline_inr: sum(open, (o) => o.proposed_value_inr),
      weighted_pipeline_inr: Math.round(weighted),
      win_rate_pct: closedN ? pct(signed.length, closedN) : null, closed_n: closedN,
      avg_deal_inr: signed.length ? Math.round(signedValue / signed.length) : null,
      median_days_to_close: median(cycle),
      cash_collected_inr: cashCollected,
      budget_inr: c.budget_inr ?? null, spend_inr: c.spend_inr ?? null,
      cost_per_signed_deal_inr: c.spend_inr != null && signed.length ? Math.round(c.spend_inr / signed.length) : null,
      return_on_spend_x: c.spend_inr ? round(cashValue / c.spend_inr, 2) : null,
      budget_utilisation_pct: c.budget_inr ? pct(c.spend_inr || 0, c.budget_inr) : null,
      target_deals: c.target_deals ?? null, target_value_inr: c.target_value_inr ?? null,
      deals_vs_target_pct: c.target_deals ? pct(signed.length, c.target_deals) : null,
    };
    Object.assign(row, health(row));
    return row;
  });
  return { as_of: s.date, thresholds: THRESHOLDS, rows };
}

function health(r) {
  const T = THRESHOLDS;
  const reasons = [];
  if (r.touches === 0 && r.opportunities === 0) return { health: 'no_data', recommendation: 'Not started', reasons: ['No touches or opportunities recorded yet.'] };
  if (r.signed_deals >= T.scale_min_signed && (r.win_rate_pct ?? 0) >= T.scale_min_win_rate * 100) {
    reasons.push(`${r.signed_deals} signed deals with ${r.win_rate_pct}% win rate (thresholds: >=${T.scale_min_signed} deals, >=${T.scale_min_win_rate * 100}% win rate).`);
    return { health: 'performing', recommendation: 'Scale', reasons };
  }
  if (r.touches >= T.stop_min_touches && r.signed_deals === 0 && (r.positive_response_rate_pct ?? 0) < T.stop_max_positive_rate * 100) {
    reasons.push(`${r.touches} touches produced a ${r.positive_response_rate_pct}% positive-response rate (< ${T.stop_max_positive_rate * 100}%) and 0 signed deals.`);
    if (r.opt_outs) reasons.push(`${r.opt_outs} opt-outs (${r.opt_out_rate_pct}% of touches).`);
    return { health: 'underperforming', recommendation: 'Stop / rework', reasons };
  }
  if (r.opportunities >= T.change_min_opps_no_win && r.signed_deals === 0) {
    reasons.push(`${r.opportunities} opportunities created but 0 signed; ${r.lost_or_withdrawn} lost/withdrawn, ${r.open_opportunities} still open (₹${(r.open_pipeline_inr / 1e5).toFixed(1)}L). Conversion breaks after the proposal.`);
    return { health: 'underperforming', recommendation: 'Change', reasons };
  }
  if ((r.opt_out_rate_pct ?? 0) >= T.optout_change_rate * 100) {
    reasons.push(`Opt-out rate ${r.opt_out_rate_pct}% >= ${T.optout_change_rate * 100}%.`);
    return { health: 'at_risk', recommendation: 'Change', reasons };
  }
  reasons.push(`Evidence still thin: ${r.signed_deals} signed, ${r.closed_n} closed opportunities.`);
  return { health: 'watch', recommendation: 'Keep & watch', reasons };
}

// ---------- owners ----------
export function ownerScorecard(asOf) {
  const s = snapshot(asOf);
  const names = new Set([...s.brands.map((b) => b.owner_name), ...s.oppView.map((o) => o.owner_name), ...s.tasks.map((t) => t.owner_name)].filter(Boolean));
  const counts = [...names].map((n) => s.brands.filter((b) => b.owner_name === n).length).filter((x) => x > 0);
  const med = median(counts) || 0;
  const rows = [...names].map((n) => {
    const B = s.brands.filter((b) => b.owner_name === n);
    const st = (status) => B.filter((b) => s.qualLatest.get(b.brand_id)?.qualification_status === status).length;
    const O = s.oppView.filter((o) => o.owner_name === n);
    const T = s.tasks.filter((t) => t.owner_name === n && t.status !== 'done');
    const dormant = st('dormant');
    return {
      owner_name: n, brands_owned: B.length, qualified_brands: st('qualified'), engaged_brands: st('engaged'), dormant_brands: dormant,
      dormant_share_pct: pct(dormant, B.length), opportunities_owned: O.length,
      open_opportunities: O.filter((o) => o.is_open).length, stalled_opportunities: O.filter((o) => o.is_open && o.days_in_stage > THRESHOLDS.stalled_days).length,
      signed_deals: O.filter((o) => o.stage === 'partner_confirmed').length, signed_value_inr: sum(O.filter((o) => o.stage === 'partner_confirmed'), (o) => o.confirmed_value_inr),
      open_tasks: T.length, overdue_tasks: T.filter((t) => t.due_date && t.due_date < s.date).length,
      overloaded: med > 0 && B.length > THRESHOLDS.owner_overload_ratio * med,
    };
  }).sort((a, b) => b.brands_owned - a.brands_owned);
  return { as_of: s.date, median_brands_per_owner: med, rows, note: 'Brand ownership comes from brands.owner_name; opportunity ownership from the latest opportunity_history version.' };
}

// ---------- weekly trend ----------
export function weeklyTrend(asOf) {
  const s = snapshot(asOf);
  const weekOf = (iso) => { const d = new Date(iso.slice(0, 10)); const dow = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dow); return fmtDate(d); };
  const start = s.ev.history_start || s.date;
  const weeks = [];
  for (let w = weekOf(start); w <= s.date; ) { weeks.push(w); const d = new Date(w); d.setUTCDate(d.getUTCDate() + 7); w = fmtDate(d); }
  const blank = () => ({ touches: 0, positive_responses: 0, conversations: 0, opportunities_created: 0, deals_confirmed: 0, confirmed_value_inr: 0, cash_received_inr: 0 });
  const map = new Map(weeks.map((w) => [w, blank()]));
  const add = (iso, k, v = 1) => { const w = weekOf(iso); if (map.has(w)) map.get(w)[k] += v; };
  for (const i of s.interactions) {
    if (ROOT_EVENTS.includes(i.event_type)) add(i.occurred_at, 'touches');
    if ((i.event_type === 'replied' && i.outcome === 'positive') || i.event_type === 'introduction_received' || i.event_type === 'web_inbound') add(i.occurred_at, 'positive_responses');
    if (i.event_type === 'meeting_held') add(i.occurred_at, 'conversations');
  }
  for (const o of s.oppView) {
    add(o.created_at, 'opportunities_created');
    if (o.stage === 'partner_confirmed' && o.confirmed_at) { add(o.confirmed_at, 'deals_confirmed'); add(o.confirmed_at, 'confirmed_value_inr', o.confirmed_value_inr); }
  }
  for (const r of collectionsView(s).rows) if (r.received_as_of > 0) add(r.received_date, 'cash_received_inr', r.received_as_of);
  let cum = 0; let cumCash = 0;
  const rows = weeks.map((w) => { const r = map.get(w); cum += r.confirmed_value_inr; cumCash += r.cash_received_inr; return { week_start: w, ...r, cumulative_confirmed_value_inr: cum, cumulative_cash_inr: cumCash }; });
  return { as_of: s.date, rows, note: 'Deals are counted in the week of their current confirmation; a deal later withdrawn drops out of every week.' };
}

// ---------- targets ----------
export function targetsView(asOf) {
  const s = snapshot(asOf);
  const qualified = [...s.qualLatest.values()].filter((q) => q.qualification_status === 'qualified').length;
  const signed = s.oppView.filter((o) => o.stage === 'partner_confirmed');
  const cv = collectionsView(s);
  const cashTarget = getSetting('cash_target_inr', null);
  const eventDate = s.ev.event_starts_at?.slice(0, 10);
  const daysToEvent = eventDate ? daysBetween(s.date, eventDate) : null;
  const rows = [];
  if (s.target) {
    rows.push({ metric: 'Qualified brands', target: s.target.qualified_brands_goal, actual: qualified, attainment_pct: pct(qualified, s.target.qualified_brands_goal), gap: s.target.qualified_brands_goal - qualified, source: `Targets sheet: ${s.target.target_version}` });
    rows.push({ metric: 'Confirmed partnerships', target: s.target.confirmed_partnerships_goal, actual: signed.length, attainment_pct: pct(signed.length, s.target.confirmed_partnerships_goal), gap: s.target.confirmed_partnerships_goal - signed.length, source: `Targets sheet: ${s.target.target_version}` });
  }
  if (cashTarget) rows.push({ metric: 'Cash collected before festival (INR)', target: cashTarget.value, actual: cv.received_total, attainment_pct: pct(cv.received_total, cashTarget.value), gap: cashTarget.value - cv.received_total, source: `App assumption: ${cashTarget.basis}` });
  return {
    as_of: s.date, active_target_version: s.target?.target_version || null, target_effective_at: s.target?.effective_at || null,
    target_history: s.targetHistory.map((t) => ({ version: t.target_version, effective_at: t.effective_at, qualified_brands_goal: t.qualified_brands_goal, confirmed_partnerships_goal: t.confirmed_partnerships_goal })),
    days_to_event: daysToEvent, rows,
  };
}

// ---------- projection ----------
export function projection(asOf, overrides = {}) {
  const s = snapshot(asOf);
  const A = { ...DEFAULT_ASSUMPTIONS, ...getSetting('assumptions', {}), ...overrides };
  const probs = stageWinProbabilities(s);
  const cv = collectionsView(s);
  const eventDate = s.ev.event_starts_at?.slice(0, 10);
  const daysToEvent = eventDate ? daysBetween(s.date, eventDate) : null;
  const signed = s.oppView.filter((o) => o.stage === 'partner_confirmed');
  const open = s.oppView.filter((o) => o.is_open);
  const cycle = s.oppView.filter((o) => o.first_confirmed_at).map((o) => daysBetween(o.created_at, o.first_confirmed_at));
  const medCycle = median(cycle) ?? 10;
  const timeOk = daysToEvent === null ? 1 : daysToEvent >= medCycle ? 1 : daysToEvent > 0 ? daysToEvent / medCycle : 0;
  // Win probability per open deal: stage probability shrunk toward the originating campaign's own record
  // p = (campaign wins + K * p_stage) / (campaign closed + K). Cold channels with 0 wins get pulled down.
  const K = 3;
  const closedBy = {};
  for (const o of s.oppView.filter((x) => !x.is_open)) {
    const c = (closedBy[o.sponsor_campaign_id] ||= { n: 0, w: 0 });
    c.n++; if (o.stage === 'partner_confirmed') c.w++;
  }
  const pFor = (o) => {
    const ps = probs[o.stage]?.p ?? 0; const c = closedBy[o.sponsor_campaign_id] || { n: 0, w: 0 };
    const p = (c.w + K * ps) / (c.n + K);
    return o.days_in_stage > THRESHOLDS.stalled_days ? p * 0.5 : p; // stalled deals: halve (assumption)
  };
  const openWeighted = open.map((o) => { const p = round(pFor(o), 3); return { ...o, p, weighted_value_inr: Math.round(o.proposed_value_inr * p), expected_value_inr: Math.round(o.proposed_value_inr * p * timeOk) }; });
  const expectedNewSigned = sum(openWeighted, (o) => o.expected_value_inr);
  const expectedNewCash = sum(openWeighted.filter((o) => o.support_type === 'cash'), (o) => o.expected_value_inr);
  const pendingBeforeEvent = sum(cv.rows.filter((r) => r.deal_active && r.outstanding > 0 && (!eventDate || r.due_date <= eventDate)), (r) => r.outstanding);
  const rate = Number(A.collection_rate_before_event);
  const receivedBeforeEvent = sum(cv.rows.filter((r) => r.received_as_of > 0 && (!eventDate || r.received_date < eventDate)), (r) => r.received_as_of);
  const eventStarted = daysToEvent !== null && daysToEvent <= 0;
  const projectedCash = eventStarted ? receivedBeforeEvent : cv.received_total + pendingBeforeEvent * rate + expectedNewCash * rate * (daysToEvent < 7 ? 0.5 : 1);
  return {
    as_of: s.date, days_to_event: daysToEvent, median_days_to_close: medCycle, time_feasibility_factor: round(timeOk, 2),
    signed_value_inr: sum(signed, (o) => o.confirmed_value_inr), signed_cash_value_inr: sum(signed.filter((o) => o.support_type === 'cash'), (o) => o.confirmed_value_inr),
    cash_received_inr: cv.received_total, invoiced_outstanding_before_event_inr: pendingBeforeEvent,
    open_pipeline_inr: sum(open, (o) => o.proposed_value_inr), weighted_pipeline_inr: sum(openWeighted, (o) => o.weighted_value_inr),
    event_started: eventStarted, cash_received_before_event_inr: receivedBeforeEvent,
    expected_deals_time_adjusted: round(sum(openWeighted, (o) => o.p * timeOk), 2),
    expected_additional_signed_inr: Math.round(expectedNewSigned),
    expected_additional_cash_signed_inr: Math.round(expectedNewCash),
    projected_signed_value_inr: Math.round(sum(signed, (o) => o.confirmed_value_inr) + expectedNewSigned),
    projected_cash_collected_before_event_inr: Math.round(projectedCash),
    stage_win_probabilities: probs, assumptions: { collection_rate_before_event: rate },
    top_open_by_expected_value: openWeighted.sort((a, b) => b.weighted_value_inr - a.weighted_value_inr).slice(0, 8).map((o) => ({ opportunity_name: o.opportunity_name, campaign: o.originating_campaign_name, stage: o.stage, proposed_value_inr: o.proposed_value_inr, p: o.p, weighted_value_inr: o.weighted_value_inr, expected_value_inr: o.expected_value_inr, owner_name: o.owner_name, days_in_stage: o.days_in_stage })),
    method: eventStarted
      ? 'The event has started as of this date, so projected pre-event cash equals receipts actually recorded before the event start.'
      : 'Projected cash = receipts recorded + outstanding invoices due before the event x collection rate + (open cash pipeline x win probability x time-feasibility) x collection rate. Win probability = stage win rate from closed deals, shrunk toward the originating campaign own win record (K=3), halved for deals stalled beyond the threshold. Collection rate is an assumption, not observed data.',
  };
}

// ---------- KPI overview ----------
export function overview(asOf) {
  const s = snapshot(asOf);
  const f = funnel(s.date);
  const t = targetsView(s.date);
  const p = projection(s.date);
  const cv = collectionsView(s);
  const open = s.oppView.filter((o) => o.is_open);
  const stalled = open.filter((o) => o.days_in_stage > THRESHOLDS.stalled_days);
  const overdueTasks = s.tasks.filter((x) => x.status !== 'done' && x.due_date && x.due_date < s.date);
  const budgets = s.campaigns.filter((c) => c.budget_inr != null);
  return {
    as_of: s.date, event: s.ev, days_to_event: t.days_to_event,
    kpis: {
      signed_deals: f.stages.find((x) => x.key === 'signed').count,
      signed_value_inr: f.signed_value_inr, signed_cash_value_inr: f.signed_cash_value_inr, signed_in_kind_value_inr: f.signed_in_kind_value_inr,
      cash_collected_inr: cv.received_total, cash_collected_simulated_inr: cv.received_simulated, receipts_recorded: cv.receipts_recorded,
      invoiced_inr: cv.invoiced_total, overdue_collections_inr: cv.overdue_total,
      projected_cash_before_event_inr: p.projected_cash_collected_before_event_inr,
      open_opportunities: open.length, open_pipeline_inr: p.open_pipeline_inr, weighted_pipeline_inr: p.weighted_pipeline_inr,
      stalled_opportunities: stalled.length, qualified_brands: f.stages.find((x) => x.key === 'qualified').count,
      prospects: f.stages[0].count, opportunities: f.stages.find((x) => x.key === 'opportunities').count,
      open_tasks: s.tasks.filter((x) => x.status !== 'done').length, overdue_tasks: overdueTasks.length,
      total_budget_inr: budgets.length ? sum(budgets, (c) => c.budget_inr) : null,
      total_spend_inr: s.campaigns.some((c) => c.spend_inr != null) ? sum(s.campaigns, (c) => c.spend_inr || 0) : null,
    },
    targets: t.rows, active_target_version: t.active_target_version, funnel: f.stages, bottleneck: f.bottleneck,
    data_limits: dataLimits(s),
  };
}

export function dataLimits(s) {
  const lim = [
    'Source data has no bank receipts: "confirmed_value_inr" is a reported partnership value, not cash collected. Cash figures come only from receipts entered in the Collections ledger.',
    'Source data has no campaign budgets, spend or cost-per-deal; those exist only where the team has entered them in Campaigns.',
    'Sponsor activations record an association with attendee campaigns, not causal uplift.',
    'The attendee dataset is not loaded, so attendee counts/footfall cannot be answered here.',
    'Campaign attribution is observational (originating campaign at opportunity creation), not causal.',
  ];
  if (s) {
    const sim = s.collections.some((c) => c.simulated);
    if (sim) lim.push('Some receipts in the ledger are SIMULATED demo data (flagged simulated=1) and are not real evidence.');
    if (!s.campaigns.some((c) => c.budget_inr != null)) lim.push('No campaign budgets have been entered yet.');
  }
  return lim;
}

// ---------- opportunity listing ----------
export function listOpportunities(asOf, f = {}) {
  const s = snapshot(asOf);
  let rows = s.oppView;
  if (f.stage) { const st = String(f.stage).toLowerCase(); rows = rows.filter((o) => (st === 'open' ? o.is_open : st === 'closed' ? !o.is_open : o.stage === st)); }
  if (f.campaign) { const c = matchCampaign(s.campaigns, f.campaign); rows = c ? rows.filter((o) => o.sponsor_campaign_id === c.sponsor_campaign_id) : []; }
  if (f.owner) rows = rows.filter((o) => (o.owner_name || '').toLowerCase().includes(String(f.owner).toLowerCase()));
  if (f.support_type) rows = rows.filter((o) => o.support_type === f.support_type);
  if (f.min_value) rows = rows.filter((o) => o.proposed_value_inr >= Number(f.min_value));
  if (f.stalled_only) rows = rows.filter((o) => o.is_open && o.days_in_stage > THRESHOLDS.stalled_days);
  if (f.brand) rows = rows.filter((o) => o.brand_name.toLowerCase().includes(String(f.brand).toLowerCase()));
  const sortKey = f.sort || 'proposed_value_inr';
  rows = [...rows].sort((a, b) => (b[sortKey] > a[sortKey] ? 1 : b[sortKey] < a[sortKey] ? -1 : 0));
  const limit = Math.min(Number(f.limit) || 100, 200);
  return {
    as_of: s.date, total_matching: rows.length, total_proposed_value_inr: sum(rows, (o) => o.proposed_value_inr), total_confirmed_value_inr: sum(rows, (o) => o.confirmed_value_inr),
    rows: rows.slice(0, limit).map(({ versions, max_stage_rank, ...o }) => o),
  };
}

// ---------- brand / opportunity drill-down ----------
export function entityDetails(asOf, name) {
  const s = snapshot(asOf);
  const q = String(name || '').toLowerCase().trim();
  if (!q) return { error: 'Provide a brand or opportunity name.' };
  const brand = s.brands.find((b) => b.brand_name.toLowerCase() === q || b.brand_id.toLowerCase() === q)
    || s.brands.find((b) => b.brand_name.toLowerCase().includes(q))
    || s.brands.find((b) => b.brand_id === s.oppView.find((o) => o.opportunity_name.toLowerCase().includes(q) || o.opportunity_id.toLowerCase() === q)?.brand_id);
  if (!brand) return { error: `No brand or opportunity matching "${name}" exists as of ${s.date}.` };
  const contacts = all('SELECT contact_id, contact_name, job_title FROM contacts WHERE brand_id = ? AND created_at <= ?', brand.brand_id, s.cutoff);
  const optedOut = new Set(s.interactions.filter((i) => i.brand_id === brand.brand_id && i.event_type === 'opt_out').map((i) => i.contact_id));
  const qualHist = all('SELECT qualification_status, reason, source_campaign_name, effective_at FROM brand_qualification WHERE brand_id = ? AND effective_at <= ? ORDER BY effective_at, seq', brand.brand_id, s.cutoff);
  const opps = s.oppView.filter((o) => o.brand_id === brand.brand_id).map((o) => ({
    ...o, history: all('SELECT stage, proposed_value_inr, confirmed_value_inr, owner_name, effective_at, origin FROM opportunity_history WHERE opportunity_id = ? AND effective_at <= ? ORDER BY effective_at, seq', o.opportunity_id, s.cutoff),
  }));
  const timeline = s.interactions.filter((i) => i.brand_id === brand.brand_id).map((i) => ({ at: i.occurred_at, campaign: i.campaign_name, contact: i.contact_name, event: i.event_type, outcome: i.outcome }));
  const cv = collectionsView(s);
  return {
    as_of: s.date, brand, current_qualification: s.qualLatest.get(brand.brand_id) || null,
    contacts: contacts.map((c) => ({ ...c, opted_out: optedOut.has(c.contact_id) })), qualification_history: qualHist,
    opportunities: opps, interactions: timeline.slice(-40), interactions_total: timeline.length,
    collections: cv.rows.filter((r) => opps.some((o) => o.opportunity_id === r.opportunity_id)),
    activations: all('SELECT attendee_campaign_name, activation_note, linked_at FROM activations WHERE brand_id = ? AND linked_at <= ?', brand.brand_id, s.cutoff),
    tasks: s.tasks.filter((t) => t.brand_id === brand.brand_id || opps.some((o) => o.opportunity_id === t.opportunity_id)),
  };
}

// ---------- recommendations (rules; the AI analyst explains/extends these) ----------
export function recommendations(asOf) {
  const s = snapshot(asOf);
  const sc = campaignScorecard(s.date).rows;
  const t = targetsView(s.date);
  const cv = collectionsView(s);
  const own = ownerScorecard(s.date).rows;
  const recs = [];
  const fmtL = (v) => `₹${(v / 1e5).toFixed(1)}L`;
  const dueIn = (n) => { const d = new Date(s.date); d.setUTCDate(d.getUTCDate() + n); return fmtDate(d); };

  for (const r of sc) {
    if (r.recommendation === 'Scale') recs.push({ priority: 1, kind: 'scale', title: `Scale "${r.campaign_name}"`, evidence: r.reasons.join(' ') + ` Avg deal ${fmtL(r.avg_deal_inr || 0)}, median ${r.median_days_to_close ?? '?'} days to close.`, action: 'Add more sources to this channel (more intro/referral asks), give its owner first call on team time.', task: { title: `Scale ${r.campaign_name}: source 10 more warm prospects`, owner_name: r.owner_name, due_date: dueIn(5), sponsor_campaign_id: r.sponsor_campaign_id, priority: 'high' } });
    if (r.recommendation === 'Stop / rework') recs.push({ priority: 2, kind: 'stop', title: `Stop mass sends on "${r.campaign_name}"`, evidence: r.reasons.join(' '), action: 'Pause volume outreach; redirect the owner\'s hours to warm channels and stalled deals. Rework targeting before restarting.', task: { title: `Pause ${r.campaign_name} volume sends; redeploy hours`, owner_name: r.owner_name, due_date: dueIn(2), sponsor_campaign_id: r.sponsor_campaign_id, priority: 'high' } });
    if (r.recommendation === 'Change' && r.health === 'underperforming') recs.push({ priority: 2, kind: 'change', title: `Fix late-stage conversion in "${r.campaign_name}"`, evidence: r.reasons.join(' '), action: 'Review the open proposals with a senior closer, offer a lower entry tier, and set a decision deadline.', task: { title: `Deal review: ${r.open_opportunities} open ${r.campaign_name} opportunities`, owner_name: r.owner_name, due_date: dueIn(3), sponsor_campaign_id: r.sponsor_campaign_id, priority: 'high' } });
  }
  const stalled = s.oppView.filter((o) => o.is_open && o.days_in_stage > THRESHOLDS.stalled_days).sort((a, b) => b.proposed_value_inr - a.proposed_value_inr);
  if (stalled.length) recs.push({ priority: 1, kind: 'fix', title: `${stalled.length} stalled opportunities worth ${fmtL(sum(stalled, (o) => o.proposed_value_inr))}`, evidence: `Open and unchanged for >${THRESHOLDS.stalled_days} days (2025 median cycle was ${THRESHOLDS.stalled_days} days). Largest: ${stalled.slice(0, 3).map((o) => `${o.opportunity_name} (${o.stage}, ${o.days_in_stage}d, ${fmtL(o.proposed_value_inr)})`).join('; ')}.`, action: 'Run a stalled-deal sprint: next-step call within 48h, close-or-kill decision within a week.', task: { title: `Stalled-deal sprint: ${stalled[0].opportunity_name}`, owner_name: stalled[0].owner_name, due_date: dueIn(2), opportunity_id: stalled[0].opportunity_id, brand_id: stalled[0].brand_id, priority: 'high' } });
  if (cv.overdue_count) recs.push({ priority: 1, kind: 'fix', title: `Chase ${cv.overdue_count} overdue invoices (${fmtL(cv.overdue_total)})`, evidence: 'Invoices are past their due date with no receipt logged in the ledger. The source dataset has no bank receipts, so either cash has not arrived or receipts have not been recorded yet.', action: 'Log receipts already in the bank; escalate the rest to the brand contact and deal owner and hold activation deliverables until the advance lands.', task: { title: `Collections chase: ${cv.overdue_count} overdue invoices`, owner_name: null, due_date: dueIn(1), priority: 'high' } });
  const qualNoOpp = [...s.qualLatest.values()].filter((q) => q.qualification_status === 'qualified' && !s.oppView.some((o) => o.brand_id === q.brand_id));
  if (qualNoOpp.length) recs.push({ priority: 2, kind: 'fix', title: `${qualNoOpp.length} qualified brands have no opportunity`, evidence: `Fit is confirmed but no deal record exists, e.g. ${qualNoOpp.slice(0, 4).map((q) => q.brand_name).join(', ')}.`, action: 'Send a tiered proposal to each within 3 days; these are the cheapest deals in the funnel.', task: { title: `Open opportunities for ${qualNoOpp.length} qualified brands without a deal`, owner_name: null, due_date: dueIn(3), priority: 'high' } });
  for (const o of own.filter((x) => x.overloaded)) recs.push({ priority: 2, kind: 'change', title: `Rebalance ${o.owner_name}'s book (${o.brands_owned} brands)`, evidence: `${o.brands_owned} brands vs a median of ${ownerScorecard(s.date).median_brands_per_owner}; ${o.dormant_share_pct}% are dormant.`, action: 'Move dormant brands to a low-touch nurture list and reassign engaged ones to owners with warm-channel capacity.', task: { title: `Rebalance ${o.owner_name}'s brand book`, owner_name: o.owner_name, due_date: dueIn(4), priority: 'medium' } });
  const partnerRow = t.rows.find((r) => r.metric === 'Confirmed partnerships');
  if (partnerRow && partnerRow.gap > 0) {
    const p = projection(s.date);
    const expDeals = p.expected_deals_time_adjusted;
    recs.push({ priority: 1, kind: 'target', title: `Partnership gap: ${partnerRow.gap} deals to goal of ${partnerRow.target}`, evidence: `${partnerRow.actual} confirmed (${partnerRow.attainment_pct}%). ${t.days_to_event} days to event. Probability- and time-weighted open pipeline is worth ~${expDeals.toFixed(1)} more deals before the event.`, action: expDeals >= partnerRow.gap ? 'Pipeline can cover the gap if stalled deals move; focus on top expected-value deals.' : 'Pipeline cannot cover the gap: add warm-sourced opportunities now or reset expectations.', task: null });
  }
  return { as_of: s.date, recommendations: recs.sort((a, b) => a.priority - b.priority) };
}
