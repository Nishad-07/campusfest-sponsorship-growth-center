// CampusFest Sponsorship Growth Center — front end (vanilla JS, no build step).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const inr = (v) => (v === null || v === undefined ? '—' : `₹${Number(v).toLocaleString('en-IN')}`);
const lakh = (v) => (v === null || v === undefined ? '—' : `₹${(Number(v) / 1e5).toFixed(1)}L`);
const pctf = (v) => (v === null || v === undefined ? '—' : `${v}%`);
const SESSION = localStorage.getItem('chat_session') || (() => { const s = `s-${Math.random().toString(36).slice(2, 10)}`; localStorage.setItem('chat_session', s); return s; })();
const state = { meta: null, page: 'dashboard', charts: [] };

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: opts.body && !(opts.body instanceof Blob) ? { 'Content-Type': 'application/json' } : {}, ...opts, body: opts.body && !(opts.body instanceof Blob) && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}
function toast(msg, error = false) {
  const t = $('#toast'); t.textContent = msg; t.className = `toast${error ? ' error' : ''}`; t.hidden = false;
  clearTimeout(t._h); t._h = setTimeout(() => { t.hidden = true; }, 3200);
}
function modal(title, html, onMount) {
  $('#modal-title').textContent = title; $('#modal-body').innerHTML = html; $('#modal').hidden = false;
  onMount?.($('#modal-body'));
}
function closeModal() { $('#modal').hidden = true; }
$('#modal-close').onclick = closeModal;
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

const HEALTH = {
  Scale: ['good', 'Scale'], 'Keep & watch': ['neutral', 'Keep & watch'], Change: ['serious', 'Change'],
  'Stop / rework': ['critical', 'Stop / rework'], 'Not started': ['neutral', 'Not started'],
};
const badge = (rec) => { const [cls, label] = HEALTH[rec] || ['neutral', rec]; const icon = { good: '▲', serious: '◆', critical: '■', neutral: '●', warning: '◆' }[cls]; return `<span class="badge ${cls}"><span class="dot"></span>${icon} ${esc(label)}</span>`; };
const STAGE_LABEL = { prospecting: 'Prospecting', contacted: 'Contacted', proposal_sent: 'Proposal sent', negotiating: 'Negotiating', partner_confirmed: 'Confirmed', lost: 'Lost', withdrawn: 'Withdrawn' };
const STAGES = Object.keys(STAGE_LABEL);

// ---------- shell ----------
async function loadMeta() {
  state.meta = await api('/api/meta');
  const m = state.meta;
  $('#event-name').textContent = `${m.event.event_name || 'Festival'} · Sponsorship campaign`;
  $('#event-meta').textContent = `Festival ${m.event.event_starts_at?.slice(0, 10)} → ${m.event.event_ends_at?.slice(0, 10)} · data ${m.event.history_start} → ${m.event.history_end} · ${m.event.currency}`;
  $('#asof').value = m.as_of;
  $('#asof').min = m.event.history_start; $('#asof').max = '2027-12-31';
  const evDate = m.event.event_starts_at?.slice(0, 10);
  const d = Math.round((new Date(evDate) - new Date(m.as_of)) / 86400000);
  $('#days-to-event').textContent = d > 0 ? `${d} days to festival` : d === 0 ? 'Festival starts today' : `Festival started ${-d} days ago`;
  const ai = m.ai;
  $('#ai-status').innerHTML = `AI: <b>${esc(ai.provider)}</b><br>${esc(ai.model)}`;
  $('#chat-provider').textContent = ai.provider === 'offline' ? 'Offline mode — set GEMINI_API_KEY for full AI' : `${ai.provider} · ${ai.model} · grounded on live app data`;
}
$('#asof').addEventListener('change', async (e) => {
  await api('/api/settings', { method: 'PUT', body: { as_of: e.target.value } });
  await loadMeta(); render(); toast(`Snapshot set to end of ${e.target.value} (IST)`);
});
function setActive() { $$('.nav a').forEach((a) => a.classList.toggle('active', a.dataset.page === state.page)); }
window.addEventListener('hashchange', () => { state.page = location.hash.slice(1) || 'dashboard'; render(); });

async function render() {
  setActive();
  state.charts.forEach((c) => c.destroy()); state.charts = [];
  const el = $('#page');
  el.innerHTML = '<div class="empty">Loading…</div>';
  try { await (PAGES[state.page] || PAGES.dashboard)(el); } catch (e) { el.innerHTML = `<div class="card">Error: ${esc(e.message)}</div>`; }
}

// ---------- shared widgets ----------
function funnelHtml(stages, bottleneck) {
  const max = Math.max(...stages.filter((s) => s.key !== 'cash').map((s) => s.count), 1);
  return stages.map((s) => {
    const isB = bottleneck && s.label === bottleneck.to;
    const cls = s.key === 'cash' ? 'cash' : s.unit === 'opportunities' ? 'opp' : '';
    const w = s.key === 'cash' ? 100 * (s.value_inr || 0) / Math.max(stages.find((x) => x.key === 'signed')?.value_inr || 1, 1) : 100 * s.count / max;
    const meta = s.key === 'cash' ? `${lakh(s.value_inr)} received` : `${s.count}${s.value_inr ? ` · ${lakh(s.value_inr)}` : ''}${s.conversion_from_prev_pct != null ? ` · ${s.conversion_from_prev_pct}%` : ''}`;
    return `<div class="funnel-row ${isB ? 'bottleneck' : ''}" title="${esc(s.label)}: ${esc(meta)}">
      <div class="funnel-label">${esc(s.label)}${isB ? ' ⚠' : ''}</div>
      <div class="funnel-track"><div class="funnel-fill ${cls}" style="width:${Math.min(100, w).toFixed(1)}%"></div></div>
      <div class="funnel-meta">${esc(meta)}</div></div>`;
  }).join('');
}
function targetsHtml(rows) {
  if (!rows.length) return '<div class="empty">No targets defined.</div>';
  return rows.map((r) => {
    const money = /INR/.test(r.metric);
    const v = (x) => (money ? lakh(x) : x);
    const att = Math.max(0, Math.min(100, r.attainment_pct || 0));
    const color = r.attainment_pct >= 100 ? 'var(--good)' : r.attainment_pct >= 75 ? 'var(--series-1)' : 'var(--serious)';
    return `<div class="target-row"><div><b>${esc(r.metric)}</b><div class="muted small">${esc(r.source)}</div></div>
      <div class="num"><b>${v(r.actual)}</b> / ${v(r.target)} · ${pctf(r.attainment_pct)}</div>
      <div class="bar" role="progressbar" aria-valuenow="${att}" aria-valuemin="0" aria-valuemax="100"><span style="width:${att}%;background:${color}"></span></div></div>`;
  }).join('');
}
function lineChart(canvas, labels, series, yFmt) {
  const c = new Chart(canvas, {
    type: 'line',
    data: { labels, datasets: series.map((s) => ({ label: s.label, data: s.data, borderColor: s.color, backgroundColor: s.color, borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, tension: 0.2 })) },
    options: {
      responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => `${ctx.dataset.label}: ${yFmt(ctx.parsed.y)}` } } },
      scales: { x: { grid: { display: false }, ticks: { color: '#52514e', maxTicksLimit: 8 } }, y: { beginAtZero: true, grid: { color: '#ecebe7' }, border: { display: false }, ticks: { color: '#52514e', callback: yFmt } } },
    },
  });
  state.charts.push(c);
}
function barChart(canvas, labels, data, fmt, color = '#2a78d6') {
  const c = new Chart(canvas, {
    type: 'bar',
    data: { labels, datasets: [{ data, backgroundColor: color, borderRadius: 4, borderSkipped: 'start', barThickness: 18 }] },
    options: { indexAxis: 'y', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: (ctx) => fmt(ctx.parsed.x) } } },
      scales: { x: { beginAtZero: true, grid: { color: '#ecebe7' }, border: { display: false }, ticks: { color: '#52514e', callback: fmt } }, y: { grid: { display: false }, ticks: { color: '#0b0b0b' } } } },
  });
  state.charts.push(c);
}
const legend = (items) => `<div class="legend">${items.map(([l, c]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join('')}</div>`;
const limitsHtml = (lims) => `<div class="note"><b>What this data can and cannot prove</b><ul>${lims.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>`;

// ---------- pages ----------
const PAGES = {};

PAGES.dashboard = async (el) => {
  const [o, trend, camps] = await Promise.all([api('/api/overview'), api('/api/trend'), api('/api/campaigns')]);
  const k = o.kpis;
  const tgt = (name) => o.targets.find((t) => t.metric === name);
  const part = tgt('Confirmed partnerships');
  el.innerHTML = `
  <div class="page-head"><div><h2>Sponsorship dashboard</h2><div class="muted">Snapshot at end of ${esc(o.as_of)} (IST) · target plan: ${esc(o.active_target_version || 'none')}</div></div>
    <button class="btn" onclick="window.askAI('Give me a 5-bullet status briefing for today: where are we vs target, what is the biggest risk to cash before the festival, and what should we do this week?')">Ask AI for a briefing</button></div>
  <div class="grid kpis">
    <div class="card kpi hero"><div class="label">Cash collected (ledger receipts)</div><div class="value">${lakh(k.cash_collected_inr)}</div><div class="sub">${k.receipts_recorded} receipts${k.cash_collected_simulated_inr ? ` · <span class="tag sim">${lakh(k.cash_collected_simulated_inr)} simulated</span>` : ''} · invoiced ${lakh(k.invoiced_inr)}</div></div>
    <div class="card kpi"><div class="label">Projected cash before festival</div><div class="value">${lakh(k.projected_cash_before_event_inr)}</div><div class="sub">assumption-based · overdue ${lakh(k.overdue_collections_inr)}</div></div>
    <div class="card kpi"><div class="label">Signed partnership value</div><div class="value">${lakh(k.signed_value_inr)}</div><div class="sub">${lakh(k.signed_cash_value_inr)} cash · ${lakh(k.signed_in_kind_value_inr)} in-kind</div></div>
    <div class="card kpi"><div class="label">Confirmed partnerships</div><div class="value">${k.signed_deals}${part ? ` <span class="muted small">/ ${part.target}</span>` : ''}</div><div class="sub">${part ? `${part.attainment_pct}% of goal` : ''}</div></div>
    <div class="card kpi"><div class="label">Open pipeline</div><div class="value">${lakh(k.open_pipeline_inr)}</div><div class="sub">${k.open_opportunities} deals · weighted ${lakh(k.weighted_pipeline_inr)} · ${k.stalled_opportunities} stalled</div></div>
    <div class="card kpi"><div class="label">Qualified brands</div><div class="value">${k.qualified_brands}${tgt('Qualified brands') ? ` <span class="muted small">/ ${tgt('Qualified brands').target}</span>` : ''}</div><div class="sub">of ${k.prospects} prospect brands</div></div>
  </div>
  <div class="grid g2 section">
    <div class="card"><h3>Targets vs actuals</h3>${targetsHtml(o.targets)}</div>
    <div class="card"><h3>Growth funnel</h3>${funnelHtml(o.funnel, o.bottleneck)}
      <div class="muted small" style="margin-top:6px">Biggest drop: <b>${esc(o.bottleneck?.from)} → ${esc(o.bottleneck?.to)}</b> (${pctf(o.bottleneck?.conversion_pct)}). Brand and opportunity stages are different populations.</div></div>
  </div>
  <div class="grid g2 section">
    <div class="card"><h3>Signed value vs cash collected (cumulative)</h3>${legend([['Signed value', '#2a78d6'], ['Cash collected', '#1baf7a']])}<div class="chart-box"><canvas id="c-cum"></canvas></div></div>
    <div class="card"><h3>Weekly sponsor activity</h3>${legend([['Touches', '#2a78d6'], ['Positive responses', '#eb6834'], ['Conversations', '#1baf7a']])}<div class="chart-box"><canvas id="c-act"></canvas></div></div>
  </div>
  <div class="card section"><h3>Campaign KPIs</h3><div class="table-wrap"><table>
    <thead><tr><th>Campaign</th><th>Channel</th><th class="num">Touches</th><th class="num">Pos. resp.</th><th class="num">Conv.</th><th class="num">Opps</th><th class="num">Signed</th><th class="num">Signed value</th><th class="num">Win rate</th><th class="num">Open pipeline</th><th class="num">Budget / spend</th><th>Call</th></tr></thead>
    <tbody>${camps.rows.map((r) => `<tr><td><b>${esc(r.campaign_name)}</b><div class="muted small">${esc(r.owner_name || '')}</div></td><td>${esc(r.channel)}</td><td class="num">${r.touches}</td><td class="num">${pctf(r.positive_response_rate_pct)}</td><td class="num">${r.conversations}</td><td class="num">${r.opportunities}</td><td class="num">${r.signed_deals}</td><td class="num">${lakh(r.signed_value_inr)}</td><td class="num">${pctf(r.win_rate_pct)}</td><td class="num">${lakh(r.open_pipeline_inr)}</td><td class="num">${r.budget_inr != null ? lakh(r.budget_inr) : '—'} / ${r.spend_inr != null ? lakh(r.spend_inr) : '—'}</td><td>${badge(r.recommendation)}</td></tr>`).join('')}</tbody></table></div></div>
  <div class="section">${limitsHtml(o.data_limits)}</div>`;
  const labels = trend.rows.map((r) => r.week_start.slice(5));
  lineChart($('#c-cum'), labels, [{ label: 'Signed value', data: trend.rows.map((r) => r.cumulative_confirmed_value_inr), color: '#2a78d6' }, { label: 'Cash collected', data: trend.rows.map((r) => r.cumulative_cash_inr), color: '#1baf7a' }], lakh);
  lineChart($('#c-act'), labels, [{ label: 'Touches', data: trend.rows.map((r) => r.touches), color: '#2a78d6' }, { label: 'Positive responses', data: trend.rows.map((r) => r.positive_responses), color: '#eb6834' }, { label: 'Conversations', data: trend.rows.map((r) => r.conversations), color: '#1baf7a' }], (v) => v);
};

PAGES.diagnose = async (el) => {
  const [camps, owners, stalled, meta] = [await api('/api/campaigns'), await api('/api/owners'), await api('/api/opportunities?stalled_only=true&sort=proposed_value_inr'), state.meta];
  el.innerHTML = `
  <div class="page-head"><div><h2>Diagnose performance</h2><div class="muted">Which campaigns work, where the funnel leaks, and what is stuck — as of ${esc(camps.as_of)}</div></div>
    <button class="btn" onclick="window.askAI('Diagnose our sponsorship funnel: which campaigns are underperforming, where is the bottleneck, and what is driving it? Separate evidence from assumptions.')">Ask AI to diagnose</button></div>
  <div class="card"><h3>Campaign health (rule-based, thresholds from the strategy)</h3><div class="table-wrap"><table>
    <thead><tr><th>Campaign</th><th>Call</th><th>Why</th><th class="num">Touches</th><th class="num">Brands</th><th class="num">Pos. resp.</th><th class="num">Opt-outs</th><th class="num">Conv. rate</th><th class="num">Qualified</th><th class="num">Opps → proposals</th><th class="num">Signed (cash)</th><th class="num">Win rate</th><th class="num">Avg deal</th><th class="num">Days to close</th><th class="num">Cash in</th></tr></thead>
    <tbody>${camps.rows.map((r) => `<tr><td><b>${esc(r.campaign_name)}</b><div class="muted small">${esc(r.channel)} · ${esc(r.owner_name || '')}</div></td><td>${badge(r.recommendation)}</td><td class="small" style="max-width:280px">${esc(r.reasons.join(' '))}</td><td class="num">${r.touches}</td><td class="num">${r.brands_reached}</td><td class="num">${pctf(r.positive_response_rate_pct)}</td><td class="num">${r.opt_outs}</td><td class="num">${pctf(r.conversation_rate_pct)}</td><td class="num">${r.qualified_brands}</td><td class="num">${r.opportunities} → ${r.proposals}</td><td class="num">${r.signed_deals} (${lakh(r.signed_cash_value_inr)})</td><td class="num">${pctf(r.win_rate_pct)}<div class="muted small">n=${r.closed_n}</div></td><td class="num">${lakh(r.avg_deal_inr)}</td><td class="num">${r.median_days_to_close ?? '—'}</td><td class="num">${lakh(r.cash_collected_inr)}</td></tr>`).join('')}</tbody></table></div>
    <div class="muted small" style="margin-top:6px">Thresholds: Scale ≥${camps.thresholds.scale_min_signed} signed & ≥${camps.thresholds.scale_min_win_rate * 100}% win rate · Stop ≥${camps.thresholds.stop_min_touches} touches, 0 signed & &lt;${camps.thresholds.stop_max_positive_rate * 100}% positive response · Change ≥${camps.thresholds.change_min_opps_no_win} opps with 0 signed, or opt-outs ≥${camps.thresholds.optout_change_rate * 100}%.</div></div>
  <div class="grid g2 section">
    <div class="card"><div class="toolbar"><h3 style="margin:0">Funnel by campaign</h3><select id="fn-camp"><option value="">All campaigns</option>${meta.campaigns.map((c) => `<option value="${esc(c.sponsor_campaign_id)}">${esc(c.campaign_name)}</option>`).join('')}</select></div><div id="fn-body"></div></div>
    <div class="card"><h3>Signed value by originating campaign</h3><div class="chart-box"><canvas id="c-camp"></canvas></div></div>
  </div>
  <div class="card section"><h3>Stalled opportunities (open, no stage change for &gt;${camps.thresholds.stalled_days} days)</h3>${oppTable(stalled.rows, true)}</div>
  <div class="card section"><h3>Owner workload &amp; results</h3><div class="table-wrap"><table>
    <thead><tr><th>Owner</th><th class="num">Brands owned</th><th class="num">Qualified</th><th class="num">Dormant</th><th class="num">Opps owned</th><th class="num">Open / stalled</th><th class="num">Signed</th><th class="num">Signed value</th><th class="num">Open / overdue tasks</th><th>Flag</th></tr></thead>
    <tbody>${owners.rows.map((r) => `<tr><td><b>${esc(r.owner_name)}</b></td><td class="num">${r.brands_owned}</td><td class="num">${r.qualified_brands}</td><td class="num">${r.dormant_brands} (${pctf(r.dormant_share_pct)})</td><td class="num">${r.opportunities_owned}</td><td class="num">${r.open_opportunities} / ${r.stalled_opportunities}</td><td class="num">${r.signed_deals}</td><td class="num">${lakh(r.signed_value_inr)}</td><td class="num">${r.open_tasks} / ${r.overdue_tasks}</td><td>${r.overloaded ? '<span class="badge serious"><span class="dot"></span>◆ Overloaded</span>' : ''}</td></tr>`).join('')}</tbody></table></div>
    <div class="muted small" style="margin-top:6px">${esc(owners.note)} Median brands per owner: ${owners.median_brands_per_owner}.</div></div>`;
  const fn = async () => { const f = await api(`/api/funnel?campaign=${encodeURIComponent($('#fn-camp').value)}`); $('#fn-body').innerHTML = funnelHtml(f.stages, f.bottleneck) + `<div class="muted small">Biggest drop: ${esc(f.bottleneck?.from)} → ${esc(f.bottleneck?.to)} (${pctf(f.bottleneck?.conversion_pct)})</div>`; };
  $('#fn-camp').onchange = fn; await fn();
  const sorted = [...camps.rows].sort((a, b) => b.signed_value_inr - a.signed_value_inr);
  barChart($('#c-camp'), sorted.map((r) => r.campaign_name), sorted.map((r) => r.signed_value_inr), lakh);
  bindOppTable(el);
};

function oppTable(rows, compact = false) {
  if (!rows.length) return '<div class="empty">No opportunities match.</div>';
  return `<div class="table-wrap"><table><thead><tr><th>Opportunity</th><th>Campaign</th><th>Stage</th><th class="num">Proposed</th><th class="num">Confirmed</th><th>Type</th><th>Owner</th><th class="num">Days in stage</th><th></th></tr></thead><tbody>
  ${rows.map((o) => `<tr><td><a href="#" data-entity="${esc(o.brand_name)}">${esc(o.opportunity_name)}</a></td><td class="small">${esc(o.originating_campaign_name)}</td><td>${esc(STAGE_LABEL[o.stage] || o.stage)}</td><td class="num">${inr(o.proposed_value_inr)}</td><td class="num">${o.confirmed_value_inr ? inr(o.confirmed_value_inr) : '—'}</td><td>${esc(o.support_type)}</td><td>${esc(o.owner_name)}</td><td class="num">${o.is_open ? o.days_in_stage : '—'}</td>
  <td><button class="btn small" data-upd="${esc(o.opportunity_id)}">Update</button>${compact ? ` <button class="btn small" data-task-opp="${esc(o.opportunity_id)}" data-owner="${esc(o.owner_name)}" data-name="${esc(o.opportunity_name)}">+ Task</button>` : ''}</td></tr>`).join('')}</tbody></table></div>`;
}
function bindOppTable(root) {
  $$('[data-entity]', root).forEach((a) => a.onclick = (e) => { e.preventDefault(); showEntity(a.dataset.entity); });
  $$('[data-upd]', root).forEach((b) => b.onclick = () => updateOppModal(b.dataset.upd));
  $$('[data-task-opp]', root).forEach((b) => b.onclick = () => taskModal({ title: `Follow up: ${b.dataset.name}`, owner_name: b.dataset.owner, opportunity_id: b.dataset.taskOpp, priority: 'high' }));
}

async function showEntity(name) {
  const d = await api(`/api/entity?name=${encodeURIComponent(name)}`);
  if (d.error) return toast(d.error, true);
  modal(d.brand.brand_name, `
    <div class="muted">${esc(d.brand.industry)} · owner ${esc(d.brand.owner_name)} · qualification: <b>${esc(d.current_qualification?.qualification_status || 'none')}</b> <span class="small">(${esc(d.current_qualification?.reason || '')})</span></div>
    <h4>Contacts</h4>${d.contacts.map((c) => `<div>${esc(c.contact_name)} — ${esc(c.job_title)} ${c.opted_out ? '<span class="tag">opted out</span>' : ''}</div>`).join('')}
    <h4>Opportunities</h4>${d.opportunities.map((o) => `<div><b>${esc(o.opportunity_name)}</b> — ${esc(STAGE_LABEL[o.stage])} · ${inr(o.proposed_value_inr)} · ${esc(o.support_type)}<div class="timeline">${o.history.map((h) => `<div>${esc(h.effective_at.slice(0, 10))} · ${esc(STAGE_LABEL[h.stage] || h.stage)} · ${inr(h.proposed_value_inr)}${h.confirmed_value_inr ? ` · confirmed ${inr(h.confirmed_value_inr)}` : ''} · ${esc(h.owner_name)} ${h.origin === 'app' ? '<span class="tag ai">app edit</span>' : ''}</div>`).join('')}</div></div>`).join('') || '<div class="muted">None</div>'}
    <h4>Collections</h4>${d.collections.map((c) => `<div>${esc(c.milestone)} ${inr(c.amount_due)} due ${esc(c.due_date)} — <b>${esc(c.status)}</b>${c.simulated ? ' <span class="tag sim">simulated</span>' : ''}</div>`).join('') || '<div class="muted">None</div>'}
    <h4>Interaction timeline (${d.interactions_total})</h4><div class="timeline">${d.interactions.map((i) => `<div>${esc(i.at.slice(0, 16).replace('T', ' '))} · ${esc(i.campaign)} · ${esc(i.contact)} · ${esc(i.event)} (${esc(i.outcome)})</div>`).join('')}</div>
    ${d.activations.length ? `<h4>Activations</h4>${d.activations.map((a) => `<div>${esc(a.attendee_campaign_name)} — <span class="small muted">${esc(a.activation_note)}</span></div>`).join('')}` : ''}
    <div style="margin-top:12px"><button class="btn" onclick="window.askAI('Analyse ${esc(d.brand.brand_name).replace(/'/g, '')}: where is this sponsor in the funnel, what is the risk to cash, and what is the next best action?')">Ask AI about this brand</button></div>`);
}

function updateOppModal(id) {
  const today = state.meta.as_of;
  modal('Update opportunity stage', `
    <p class="muted small">Appends a new full-state version (history is never overwritten). Analytics refresh immediately.</p>
    <form id="opp-form" class="form-grid">
      <label>Stage<select name="stage">${STAGES.map((s) => `<option value="${s}">${STAGE_LABEL[s]}</option>`).join('')}</select></label>
      <label>Proposed value (INR)<input name="proposed_value_inr" type="number" min="0" /></label>
      <label>Confirmed value (INR)<input name="confirmed_value_inr" type="number" min="0" placeholder="only if confirmed" /></label>
      <label>Owner<input name="owner_name" list="owners-dl" /></label>
      <label>Effective date<input name="effective_date" type="date" value="${today}" /></label>
      <button class="btn primary" type="submit">Save version</button>
    </form><datalist id="owners-dl">${state.meta.owners.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`, async (body) => {
    const cur = (await api(`/api/opportunities?limit=200`)).rows.find((o) => o.opportunity_id === id);
    const f = $('#opp-form', body);
    if (cur) { f.stage.value = cur.stage; f.proposed_value_inr.value = cur.proposed_value_inr; f.owner_name.value = cur.owner_name || ''; if (cur.confirmed_value_inr) f.confirmed_value_inr.value = cur.confirmed_value_inr; }
    f.onsubmit = async (e) => {
      e.preventDefault();
      const p = Object.fromEntries(new FormData(f)); Object.keys(p).forEach((k) => p[k] === '' && delete p[k]);
      try { const r = await api(`/api/opportunities/${id}/stage`, { method: 'POST', body: p }); closeModal(); toast(`${r.opportunity_name}: ${r.previous_stage} → ${r.stage}`); render(); } catch (err) { toast(err.message, true); }
    };
  });
}

function taskModal(prefill = {}, id = null) {
  const m = state.meta;
  modal(id ? `Edit task #${id}` : 'New task', `
    <form id="task-form" class="form-grid">
      <label style="grid-column:1/-1">Title<input name="title" required value="${esc(prefill.title || '')}" /></label>
      <label style="grid-column:1/-1">Description<textarea name="description" rows="2">${esc(prefill.description || '')}</textarea></label>
      <label>Owner<input name="owner_name" list="owners-dl2" value="${esc(prefill.owner_name || '')}" /></label>
      <label>Due date<input name="due_date" type="date" value="${esc(prefill.due_date || '')}" /></label>
      <label>Priority<select name="priority">${['high', 'medium', 'low'].map((p) => `<option ${prefill.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label>Status<select name="status">${['todo', 'in_progress', 'blocked', 'done'].map((p) => `<option ${prefill.status === p ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
      <label>Campaign<select name="sponsor_campaign_id"><option value="">—</option>${m.campaigns.map((c) => `<option value="${esc(c.sponsor_campaign_id)}" ${prefill.sponsor_campaign_id === c.sponsor_campaign_id ? 'selected' : ''}>${esc(c.campaign_name)}</option>`).join('')}</select></label>
      <label>Opportunity id<input name="opportunity_id" value="${esc(prefill.opportunity_id || '')}" placeholder="e.g. O048" /></label>
      <button class="btn primary" type="submit">${id ? 'Save' : 'Create task'}</button>
    </form><datalist id="owners-dl2">${m.owners.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`, (body) => {
    const f = $('#task-form', body);
    if (!prefill.due_date) { const d = new Date(m.as_of); d.setDate(d.getDate() + 3); f.due_date.value = d.toISOString().slice(0, 10); }
    f.onsubmit = async (e) => {
      e.preventDefault();
      const p = Object.fromEntries(new FormData(f));
      try { await api(id ? `/api/tasks/${id}` : '/api/tasks', { method: id ? 'PATCH' : 'POST', body: p }); closeModal(); toast(id ? 'Task saved' : 'Task created'); render(); } catch (err) { toast(err.message, true); }
    };
  });
}

PAGES.decide = async (el) => {
  const [recs, proj, meta] = [await api('/api/recommendations'), await api('/api/projection'), state.meta];
  el.innerHTML = `
  <div class="page-head"><div><h2>Recommendations &amp; decisions</h2><div class="muted">Rule-based calls from live data. Turn any insight into a tracked task in one click.</div></div>
    <button class="btn" onclick="window.askAI('Which 3 actions will add the most cash before the festival, given our current data? Rank them with expected impact and propose tasks for the top one.')">Ask AI to prioritise</button></div>
  <div class="grid g2">${recs.recommendations.map((r, i) => `<div class="card rec ${esc(r.kind)}"><div class="muted small">${esc(r.kind.toUpperCase())} · priority ${r.priority}</div><h3>${esc(r.title)}</h3><p class="small"><b>Evidence:</b> ${esc(r.evidence)}</p><p class="small"><b>Action:</b> ${esc(r.action)}</p>
    ${r.task ? `<button class="btn small primary" data-rec="${i}">+ Create task</button>` : ''} <button class="btn small" data-ask="${i}">Ask AI why</button></div>`).join('') || '<div class="empty">No recommendations triggered.</div>'}</div>
  <div class="grid g2 section">
    <div class="card"><h3>Cash projection before the festival</h3>
      <div class="form-grid"><label>Collection-rate assumption<input type="range" id="rate" min="0.5" max="1" step="0.05" value="${proj.assumptions.collection_rate_before_event}" /></label><div><b id="rate-v">${Math.round(proj.assumptions.collection_rate_before_event * 100)}%</b></div></div>
      <div id="proj-body"></div></div>
    <div class="card"><h3>Top open deals by weighted value</h3><div id="proj-top"></div></div>
  </div>`;
  const drawProj = (p) => {
    $('#proj-body').innerHTML = `<table><tbody>
      <tr><td>Days to festival</td><td class="num">${p.days_to_event}</td></tr>
      <tr><td>Cash received (ledger)</td><td class="num">${inr(p.cash_received_inr)}</td></tr>
      <tr><td>Invoiced, outstanding, due before festival</td><td class="num">${inr(p.invoiced_outstanding_before_event_inr)}</td></tr>
      <tr><td>Open pipeline / probability-weighted</td><td class="num">${inr(p.open_pipeline_inr)} / ${inr(p.weighted_pipeline_inr)}</td></tr>
      <tr><td>Expected additional cash deals (time-feasible)</td><td class="num">${inr(p.expected_additional_cash_signed_inr)}</td></tr>
      <tr><td><b>Projected cash collected before festival</b></td><td class="num"><b>${inr(p.projected_cash_collected_before_event_inr)}</b></td></tr></tbody></table>
      <p class="muted small">${esc(p.method)} Median days to close: ${p.median_days_to_close}.</p>
      <div class="muted small">Stage win probabilities: ${Object.entries(p.stage_win_probabilities).map(([k, v]) => `${STAGE_LABEL[k]} ${Math.round(v.p * 100)}% (n=${v.n}, ${v.source.split(' ')[0]})`).join(' · ')}</div>`;
    $('#proj-top').innerHTML = p.top_open_by_expected_value.length ? `<table><thead><tr><th>Deal</th><th>Stage</th><th class="num">Value</th><th class="num">p(win)</th><th class="num">Weighted</th><th class="num">Days</th></tr></thead><tbody>${p.top_open_by_expected_value.map((o) => `<tr><td>${esc(o.opportunity_name)}<div class="muted small">${esc(o.campaign)} · ${esc(o.owner_name)}</div></td><td>${esc(STAGE_LABEL[o.stage])}</td><td class="num">${lakh(o.proposed_value_inr)}</td><td class="num">${Math.round(o.p * 100)}%</td><td class="num">${lakh(o.weighted_value_inr)}</td><td class="num">${o.days_in_stage}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No open deals.</div>';
  };
  drawProj(proj);
  $('#rate').oninput = async (e) => { $('#rate-v').textContent = `${Math.round(e.target.value * 100)}%`; drawProj(await api(`/api/projection?collection_rate=${e.target.value}`)); };
  $('#rate').onchange = async (e) => { await api('/api/settings', { method: 'PUT', body: { collection_rate_before_event: Number(e.target.value) } }); toast('Collection-rate assumption saved'); };
  $$('[data-rec]').forEach((b) => b.onclick = () => taskModal({ ...recs.recommendations[b.dataset.rec].task, description: `From recommendation: ${recs.recommendations[b.dataset.rec].title}. Evidence: ${recs.recommendations[b.dataset.rec].evidence}` }));
  $$('[data-ask]').forEach((b) => b.onclick = () => window.askAI(`Explain this recommendation with the underlying data, what could make it wrong, and the expected cash impact: "${recs.recommendations[b.dataset.ask].title}"`));
};

PAGES.campaigns = async (el) => {
  const camps = await api('/api/campaigns');
  el.innerHTML = `
  <div class="page-head"><div><h2>Campaign management</h2><div class="muted">Set status, budget, spend, targets and owners. The source data has no budgets — entries here feed cost-per-deal and ROI.</div></div></div>
  <div class="card"><div class="table-wrap"><table><thead><tr><th>Campaign</th><th>Health</th><th>Status</th><th>Owner</th><th>Budget (INR)</th><th>Spend (INR)</th><th>Target deals</th><th>Target value (INR)</th><th class="num">Signed</th><th class="num">Cost / deal</th><th class="num">Return on spend</th><th>Notes</th><th></th></tr></thead>
  <tbody>${camps.rows.map((r) => `<tr data-id="${esc(r.sponsor_campaign_id)}"><td><b>${esc(r.campaign_name)}</b><div class="muted small">${esc(r.sponsor_campaign_id)} · ${esc(r.channel)}${r.origin === 'app' ? ' · <span class="tag ai">new</span>' : ''}</div></td><td>${badge(r.recommendation)}</td>
    <td><select name="status">${['active', 'scale', 'change', 'paused', 'stopped'].map((s) => `<option ${r.plan_status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
    <td><input name="owner_name" value="${esc(r.owner_name || '')}" list="own-dl" /></td>
    <td><input name="budget_inr" type="number" min="0" value="${r.budget_inr ?? ''}" placeholder="not set" /></td>
    <td><input name="spend_inr" type="number" min="0" value="${r.spend_inr ?? ''}" placeholder="not set" /></td>
    <td><input name="target_deals" type="number" min="0" value="${r.target_deals ?? ''}" /></td>
    <td><input name="target_value_inr" type="number" min="0" value="${r.target_value_inr ?? ''}" /></td>
    <td class="num">${r.signed_deals}${r.target_deals ? ` / ${r.target_deals}` : ''}</td><td class="num">${lakh(r.cost_per_signed_deal_inr)}</td><td class="num">${r.return_on_spend_x != null ? `${r.return_on_spend_x}x` : '—'}</td>
    <td><input name="notes" value="${esc('')}" placeholder="note" /></td><td><button class="btn small primary" data-save>Save</button></td></tr>`).join('')}</tbody></table></div>
    <datalist id="own-dl">${state.meta.owners.map((o) => `<option value="${esc(o)}">`).join('')}</datalist></div>
  <div class="card section"><h3>New campaign</h3><form id="camp-form" class="form-grid">
    <label>Name<input name="campaign_name" required /></label>
    <label>Channel<select name="channel">${['referral', 'introduction', 'email', 'linkedin', 'web_inbound', 'event', 'other'].map((c) => `<option>${c}</option>`).join('')}</select></label>
    <label>Owner<input name="owner_name" list="own-dl" /></label>
    <label>Objective<input name="objective" /></label>
    <label>Audience<input name="audience" /></label>
    <label>Budget (INR)<input name="budget_inr" type="number" min="0" /></label>
    <label>Target deals<input name="target_deals" type="number" min="0" /></label>
    <button class="btn primary" type="submit">Create campaign</button></form></div>`;
  $$('[data-save]').forEach((b) => b.onclick = async () => {
    const tr = b.closest('tr'); const p = {};
    $$('input,select', tr).forEach((i) => { if (i.name === 'notes' && !i.value) return; p[i.name] = i.value; });
    try { await api(`/api/campaigns/${tr.dataset.id}`, { method: 'PATCH', body: p }); toast('Campaign saved — analytics updated'); render(); } catch (e) { toast(e.message, true); }
  });
  $('#camp-form').onsubmit = async (e) => {
    e.preventDefault(); const p = Object.fromEntries(new FormData(e.target)); Object.keys(p).forEach((k) => p[k] === '' && delete p[k]);
    try { await api('/api/campaigns', { method: 'POST', body: p }); await loadMeta(); toast('Campaign created'); render(); } catch (err) { toast(err.message, true); }
  };
};

PAGES.pipeline = async (el) => {
  const m = state.meta;
  el.innerHTML = `
  <div class="page-head"><div><h2>Sponsor pipeline</h2><div class="muted">Latest stage per opportunity as of the snapshot date. Click a name for the full brand history.</div></div><button class="btn primary" id="new-opp">+ New opportunity</button></div>
  <div class="card"><div class="toolbar">
    <select id="f-stage"><option value="">All stages</option><option value="open">Open</option><option value="closed">Closed</option>${STAGES.map((s) => `<option value="${s}">${STAGE_LABEL[s]}</option>`).join('')}</select>
    <select id="f-camp"><option value="">All campaigns</option>${m.campaigns.map((c) => `<option value="${esc(c.sponsor_campaign_id)}">${esc(c.campaign_name)}</option>`).join('')}</select>
    <select id="f-owner"><option value="">All owners</option>${m.owners.map((o) => `<option>${esc(o)}</option>`).join('')}</select>
    <input id="f-brand" placeholder="Search brand…" />
    <label class="small"><input type="checkbox" id="f-stalled" /> stalled only</label>
    <span class="muted small" id="f-sum"></span></div><div id="opp-body"></div></div>`;
  const load = async () => {
    const q = new URLSearchParams({ stage: $('#f-stage').value, campaign: $('#f-camp').value, owner: $('#f-owner').value, brand: $('#f-brand').value, stalled_only: $('#f-stalled').checked, sort: 'proposed_value_inr' });
    const d = await api(`/api/opportunities?${q}`);
    $('#f-sum').textContent = `${d.total_matching} opportunities · proposed ${lakh(d.total_proposed_value_inr)} · confirmed ${lakh(d.total_confirmed_value_inr)}`;
    $('#opp-body').innerHTML = oppTable(d.rows, true); bindOppTable($('#opp-body'));
  };
  $$('.toolbar select, .toolbar input', el).forEach((i) => i.oninput = load);
  $('#new-opp').onclick = async () => {
    const brands = await api('/api/brands');
    modal('New opportunity', `<form id="no-form" class="form-grid">
      <label>Brand<input name="brand" list="brand-dl" required /></label>
      <label>Originating campaign<select name="campaign">${m.campaigns.map((c) => `<option value="${esc(c.sponsor_campaign_id)}">${esc(c.campaign_name)}</option>`).join('')}</select></label>
      <label>Support type<select name="support_type"><option>cash</option><option>in_kind</option></select></label>
      <label>Proposed value (INR)<input name="proposed_value_inr" type="number" min="0" required /></label>
      <label>Stage<select name="stage">${STAGES.slice(0, 4).map((s) => `<option value="${s}">${STAGE_LABEL[s]}</option>`).join('')}</select></label>
      <label>Owner<input name="owner_name" list="owners-dl3" /></label>
      <button class="btn primary">Create</button></form>
      <datalist id="brand-dl">${brands.map((b) => `<option value="${esc(b.brand_name)}">`).join('')}</datalist><datalist id="owners-dl3">${m.owners.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`, (body) => {
      $('#no-form', body).onsubmit = async (e) => { e.preventDefault(); const p = Object.fromEntries(new FormData(e.target)); try { await api('/api/opportunities', { method: 'POST', body: p }); closeModal(); toast('Opportunity created'); load(); } catch (err) { toast(err.message, true); } };
    });
  };
  await load();
};

PAGES.tasks = async (el) => {
  const tasks = await api('/api/tasks');
  const asOf = state.meta.as_of;
  const cols = [['todo', 'To do'], ['in_progress', 'In progress'], ['blocked', 'Blocked'], ['done', 'Done']];
  el.innerHTML = `
  <div class="page-head"><div><h2>Tasks &amp; action items</h2><div class="muted">Owners, deadlines and status. AI-proposed tasks appear here once you confirm them. Overdue is judged against the as-of date (${esc(asOf)}).</div></div>
    <div><select id="t-owner"><option value="">All owners</option>${state.meta.owners.map((o) => `<option>${esc(o)}</option>`).join('')}</select> <button class="btn primary" id="new-task">+ New task</button></div></div>
  <div class="kanban">${cols.map(([k, label]) => `<div class="kanban-col"><h4>${label} (${tasks.filter((t) => t.status === k).length})</h4>${tasks.filter((t) => t.status === k).map((t) => {
    const overdue = t.status !== 'done' && t.due_date && t.due_date < asOf;
    return `<div class="task ${overdue ? 'overdue' : ''}" data-owner="${esc(t.owner_name || '')}"><div><b>${esc(t.title)}</b> ${t.created_by === 'ai' ? '<span class="tag ai">AI</span>' : ''}</div>
      <div class="meta">${esc(t.owner_name || 'unassigned')} · due ${esc(t.due_date || '—')}${overdue ? ' · <b style="color:var(--critical)">overdue</b>' : ''} · ${esc(t.priority)}</div>
      ${t.campaign_name || t.opportunity_name ? `<div class="meta">${esc(t.campaign_name || '')}${t.opportunity_name ? ` · ${esc(t.opportunity_name)}` : ''}</div>` : ''}
      ${t.description ? `<div class="meta">${esc(t.description).slice(0, 160)}</div>` : ''}
      <div class="row">${cols.filter(([s]) => s !== t.status).map(([s, l]) => `<button class="btn small" data-move="${t.id}" data-to="${s}">→ ${l}</button>`).join('')}<button class="btn small" data-edit="${t.id}">Edit</button><button class="btn small danger" data-del="${t.id}">Delete</button></div></div>`;
  }).join('') || '<div class="muted small">Empty</div>'}</div>`).join('')}</div>`;
  $('#new-task').onclick = () => taskModal();
  $('#t-owner').onchange = (e) => $$('.task').forEach((t) => { t.hidden = e.target.value && t.dataset.owner !== e.target.value; });
  $$('[data-move]').forEach((b) => b.onclick = async () => { await api(`/api/tasks/${b.dataset.move}`, { method: 'PATCH', body: { status: b.dataset.to } }); render(); });
  $$('[data-edit]').forEach((b) => b.onclick = () => taskModal(tasks.find((t) => t.id === Number(b.dataset.edit)), b.dataset.edit));
  $$('[data-del]').forEach((b) => b.onclick = async () => { if (!confirm('Delete this task?')) return; await api(`/api/tasks/${b.dataset.del}`, { method: 'DELETE' }); render(); });
};

PAGES.collections = async (el) => {
  const c = await api('/api/collections');
  el.innerHTML = `
  <div class="page-head"><div><h2>Cash collections ledger</h2><div class="muted">The challenge metric. Invoices are planned automatically for confirmed cash deals (50% advance at +7 days, 50% balance at festival −7 days). Only receipts recorded here count as cash.</div></div>
    <div><button class="btn" id="sim">Load simulated receipts (demo)</button> <button class="btn" id="unsim">Clear simulated</button></div></div>
  <div class="grid kpis"><div class="card kpi hero"><div class="label">Cash received</div><div class="value">${lakh(c.received_total)}</div><div class="sub">${c.receipts_recorded} receipts${c.received_simulated ? ` · <span class="tag sim">${lakh(c.received_simulated)} simulated</span>` : ''}</div></div>
    <div class="card kpi"><div class="label">Invoiced (live deals)</div><div class="value">${lakh(c.invoiced_total)}</div></div>
    <div class="card kpi"><div class="label">Outstanding</div><div class="value">${lakh(c.outstanding_total)}</div></div>
    <div class="card kpi"><div class="label">Overdue</div><div class="value">${lakh(c.overdue_total)}</div><div class="sub">${c.overdue_count} invoices</div></div></div>
  <div class="note section">The source dataset contains <b>no bank receipts</b>: "confirmed value" is a reported partnership value. Record real receipts with "Record payment". Simulated receipts are labelled "sim": demo data only, never evidence.</div>
  <div class="card section"><div class="table-wrap"><table><thead><tr><th>Deal</th><th>Milestone</th><th class="num">Amount due</th><th>Due</th><th class="num">Received</th><th>Received on</th><th>Status</th><th></th></tr></thead><tbody>
  ${c.rows.map((r) => `<tr><td><a href="#" data-entity="${esc(r.brand_name)}">${esc(r.opportunity_name)}</a></td><td>${esc(r.milestone)}</td><td class="num">${inr(r.amount_due)}</td><td>${esc(r.due_date)}</td><td class="num">${r.received_as_of ? inr(r.received_as_of) : '—'} ${r.simulated && r.received_as_of ? '<span class="tag sim">sim</span>' : ''}</td><td>${esc(r.received_date && r.received_as_of ? r.received_date : '')}</td>
  <td>${{ received: '<span class="badge good"><span class="dot"></span>▲ Received</span>', overdue: '<span class="badge critical"><span class="dot"></span>■ Overdue</span>', scheduled: '<span class="badge neutral"><span class="dot"></span>● Scheduled</span>' }[r.status] || '<span class="badge neutral"><span class="dot"></span>● Deal not confirmed</span>'}</td>
  <td>${r.status !== 'received' && r.deal_active ? `<button class="btn small primary" data-pay="${r.id}" data-amt="${r.amount_due}">Record payment</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  $('#sim').onclick = async () => { const r = await api('/api/collections/simulate', { method: 'POST' }); toast(`${r.receipts_created} simulated receipts added`); render(); };
  $('#unsim').onclick = async () => { const r = await api('/api/collections/clear-simulated', { method: 'POST' }); toast(`${r.cleared} simulated receipts cleared`); render(); };
  $$('[data-entity]').forEach((a) => a.onclick = (e) => { e.preventDefault(); showEntity(a.dataset.entity); });
  $$('[data-pay]').forEach((b) => b.onclick = () => modal('Record payment', `<form id="pay" class="form-grid"><label>Amount received (INR)<input name="amount_received" type="number" min="0" value="${b.dataset.amt}" /></label><label>Received on<input name="received_date" type="date" value="${state.meta.as_of}" /></label><label>Notes<input name="notes" /></label><button class="btn primary">Save receipt</button></form>`, (body) => {
    $('#pay', body).onsubmit = async (e) => { e.preventDefault(); try { await api(`/api/collections/${b.dataset.pay}/payment`, { method: 'POST', body: Object.fromEntries(new FormData(e.target)) }); closeModal(); toast('Receipt recorded'); render(); } catch (err) { toast(err.message, true); } };
  }));
};

PAGES.strategy = async (el) => {
  const s = await api('/api/strategy');
  const sc = (k) => s.scenarios[k];
  el.innerHTML = `
  <div class="page-head"><div><h2>Strategy &amp; target model</h2><div class="muted">${esc(s.title)} — ${esc(s.city.name)}: ${esc(s.city.why)}</div></div></div>
  <div class="grid g3">${['base', 'stretch'].map((k) => `<div class="card kpi ${k === 'base' ? 'hero' : ''}"><div class="label">${esc(sc(k).label)}</div><div class="value">${lakh(sc(k).cash_collected_inr)}</div><div class="sub">cash collected before festival · ${sc(k).deals} deals · ${lakh(sc(k).signed_inr)} signed</div></div>`).join('')}
    <div class="card kpi"><div class="label">Baseline (2025 data)</div><div class="value">${lakh(s.baseline.signed_cash_inr)}</div><div class="sub">${s.baseline.deals} confirmed deals, ${lakh(s.baseline.signed_inr)} total value; receipts unknown</div></div></div>
  ${['base', 'stretch'].map((k) => `<div class="card section"><h3>${esc(sc(k).label)} — funnel by source</h3><div class="table-wrap"><table><thead><tr><th>Source</th><th class="num">Prospects</th><th class="num">→ Conversations</th><th class="num">→ Proposals</th><th class="num">→ Signed</th><th class="num">Avg deal</th><th class="num">Signed value</th><th class="num">Cash share</th><th class="num">Collected pre-fest</th><th>Evidence</th></tr></thead><tbody>
    ${sc(k).rows.map((r) => `<tr><td><b>${esc(r.source)}</b></td><td class="num">${r.prospects}</td><td class="num">${r.conversations} (${Math.round(r.conv_rate * 100)}%)</td><td class="num">${r.proposals} (${Math.round(r.proposal_rate * 100)}%)</td><td class="num">${r.deals} (${Math.round(r.win_rate * 100)}%)</td><td class="num">${lakh(r.avg_deal_inr)}</td><td class="num">${lakh(r.signed_inr)}</td><td class="num">${Math.round(r.cash_share * 100)}%</td><td class="num">${lakh(r.collected_inr)}</td><td class="small">${esc(r.evidence)}</td></tr>`).join('')}
    <tr><td><b>Total</b></td><td class="num">${sc(k).prospects}</td><td></td><td></td><td class="num"><b>${sc(k).deals}</b></td><td></td><td class="num"><b>${lakh(sc(k).signed_inr)}</b></td><td></td><td class="num"><b>${lakh(sc(k).cash_collected_inr)}</b></td><td class="small">collection rate ${Math.round(sc(k).collection_rate * 100)}%</td></tr></tbody></table></div></div>`).join('')}
  <div class="card section"><h3>Five ranked bets</h3><div class="table-wrap"><table><thead><tr><th>#</th><th>Idea</th><th class="num">Incremental cash</th><th class="num">Budget</th><th class="num">Effort (team-wks)</th><th class="num">Confidence</th><th class="num">Score</th><th>Test &amp; KPI</th><th>Scale / change / stop</th></tr></thead><tbody>
  ${s.ideas.map((i) => `<tr><td>${i.rank}</td><td><b>${esc(i.name)}</b><div class="small muted">${esc(i.concept)}</div></td><td class="num">${lakh(i.incremental_cash_inr)}</td><td class="num">${lakh(i.budget_inr)}</td><td class="num">${i.effort_team_weeks}</td><td class="num">${Math.round(i.confidence * 100)}%</td><td class="num">${i.score}</td><td class="small">${esc(i.test)}<br><b>KPI:</b> ${esc(i.kpis)}</td><td class="small">▲ ${esc(i.scale)}<br>◆ ${esc(i.change)}<br>■ ${esc(i.stop)}</td></tr>`).join('')}</tbody></table></div>
  <p class="muted small">${esc(s.framework)}</p><h4>Deprioritised</h4><ul class="small">${s.rejected.map((r) => `<li><b>${esc(r.name)}</b> — ${esc(r.why)}</li>`).join('')}</ul></div>`;
};

PAGES.data = async (el) => {
  const [dq, audit] = [await api('/api/data-quality'), await api('/api/audit?limit=60')];
  const m = state.meta;
  const imp = dq.imports[0];
  el.innerHTML = `
  <div class="page-head"><div><h2>Data &amp; settings</h2><div class="muted">Swap in changed data, reset to the original dataset, and review every change.</div></div></div>
  <div class="grid g2">
    <div class="card"><h3>Settings</h3><form id="set" class="form-grid">
      <label>As-of date<input name="as_of" type="date" value="${m.as_of}" /></label>
      <label>Cash target (INR)<input name="cash_target_inr" type="number" min="0" value="${m.cash_target?.value ?? ''}" /></label>
      <label>Collection rate before festival<input name="collection_rate_before_event" type="number" min="0" max="1" step="0.01" value="${m.assumptions.collection_rate_before_event}" /></label>
      <button class="btn primary">Save</button></form>
      <p class="muted small">Cash target basis: ${esc(m.cash_target?.basis || 'not set')}</p></div>
    <div class="card"><h3>Dataset</h3>
      <p class="small">Upload a modified copy of the sponsor workbook (same sheet and column names). Source tables are replaced; tasks, budgets and receipts are kept.</p>
      <input type="file" id="xlsx" accept=".xlsx" /> <button class="btn primary" id="upload">Import</button>
      <div style="margin-top:10px"><button class="btn" id="reset">Reset to original dataset</button> <button class="btn danger" id="wipe">Reset everything (incl. tasks &amp; receipts)</button></div>
      <p class="muted small">Last import: ${esc(imp?.file || '—')} at ${esc(imp?.at || '')}</p></div>
  </div>
  <div class="card section"><h3>Data-quality report (last import)</h3><div class="table-wrap"><table><thead><tr><th>Table</th><th class="num">Rows in file</th><th class="num">Loaded</th><th class="num">Exact duplicates removed</th><th>Conflicting IDs skipped</th></tr></thead><tbody>
    ${imp ? Object.entries(imp.report.tables).map(([t, r]) => `<tr><td>${esc(t)}</td><td class="num">${r.rows_in_file}</td><td class="num">${r.rows_loaded}</td><td class="num">${r.exact_duplicates_removed}</td><td>${esc(r.conflicting_ids_skipped.join(', ') || '—')}</td></tr>`).join('') : ''}</tbody></table></div>
    <div class="section">${limitsHtml(dq.limits)}</div></div>
  <div class="card section"><h3>Change log</h3><div class="table-wrap" style="max-height:360px"><table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead><tbody>
    ${audit.map((a) => `<tr><td class="small">${esc(a.at.slice(0, 19).replace('T', ' '))}</td><td>${a.actor === 'ai' ? '<span class="tag ai">AI (confirmed)</span>' : esc(a.actor)}</td><td>${esc(a.action)}</td><td>${esc(a.entity)} ${esc(a.entity_id)}</td><td class="small">${esc(a.details).slice(0, 180)}</td></tr>`).join('')}</tbody></table></div></div>`;
  $('#set').onsubmit = async (e) => {
    e.preventDefault(); const p = Object.fromEntries(new FormData(e.target));
    try { await api('/api/settings', { method: 'PUT', body: { as_of: p.as_of, cash_target_inr: p.cash_target_inr === '' ? undefined : Number(p.cash_target_inr), collection_rate_before_event: Number(p.collection_rate_before_event) } }); await loadMeta(); toast('Settings saved'); render(); } catch (err) { toast(err.message, true); }
  };
  $('#upload').onclick = async () => {
    const f = $('#xlsx').files[0]; if (!f) return toast('Choose an .xlsx file first', true);
    try { const r = await fetch(`/api/import?filename=${encodeURIComponent(f.name)}`, { method: 'POST', body: f }); const d = await r.json(); if (!r.ok) throw new Error(d.error); await loadMeta(); toast('Dataset imported — all analytics recomputed'); render(); } catch (err) { toast(err.message, true); }
  };
  $('#reset').onclick = async () => { if (!confirm('Reload the original sponsor dataset? App tasks, budgets and receipts are kept.')) return; await api('/api/reset', { method: 'POST', body: {} }); await loadMeta(); toast('Original dataset restored'); render(); };
  $('#wipe').onclick = async () => { if (!confirm('Reset EVERYTHING: dataset, tasks, budgets, receipts and chat? This cannot be undone.')) return; await api('/api/reset', { method: 'POST', body: { wipe_app_data: true } }); await loadMeta(); toast('Everything reset'); render(); loadChat(); };
};

// ---------- chat ----------
function md(text) {
  let h = esc(text);
  // tables
  h = h.replace(/((?:^\|.*\|\s*$\n?)+)/gm, (block) => {
    const lines = block.trim().split('\n').filter((l) => !/^\|\s*:?-{2,}/.test(l));
    return `<table>${lines.map((l, i) => `<tr>${l.replace(/^\||\|$/g, '').split('|').map((c) => (i ? `<td>${c.trim()}</td>` : `<th>${c.trim()}</th>`)).join('')}</tr>`).join('')}</table>`;
  });
  h = h.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)(.+?)\*(?!\*)/g, '$1<i>$2</i>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/(^|\s)_(.+?)_(?=\s|$)/g, '$1<i>$2</i>');
  h = h.replace(/^#{1,4}\s*(.+)$/gm, '<b>$1</b>');
  h = h.replace(/((?:^\s*[-*•]\s+.*$\n?)+)/gm, (b) => `<ul>${b.trim().split('\n').map((l) => `<li>${l.replace(/^\s*[-*•]\s+/, '')}</li>`).join('')}</ul>`);
  h = h.replace(/((?:^\s*\d+\.\s+.*$\n?)+)/gm, (b) => `<ol>${b.trim().split('\n').map((l) => `<li>${l.replace(/^\s*\d+\.\s+/, '')}</li>`).join('')}</ol>`);
  return h.split(/\n{2,}/).map((p) => (/^<(ul|ol|table)/.test(p.trim()) ? p : `<p>${p.replace(/\n/g, '<br>')}</p>`)).join('');
}
function addMsg(role, content, meta) {
  const log = $('#chat-log');
  const d = document.createElement('div');
  d.className = `msg ${role}`;
  d.innerHTML = role === 'assistant' ? md(content) : esc(content);
  if (meta?.trace?.length) {
    d.innerHTML += `<details class="trace"><summary>Data used: ${meta.trace.map((t) => esc(t.tool)).join(', ')}</summary>${meta.trace.map((t) => `<code>${esc(t.tool)}(${esc(JSON.stringify(t.args || {}))})${t.ok === false ? ' → error' : ''}</code>`).join('')}</details>`;
  }
  log.appendChild(d); log.scrollTop = log.scrollHeight;
  return d;
}
function addActionCard(a) {
  const log = $('#chat-log');
  const d = document.createElement('div');
  d.className = 'action-card';
  const pending = a.status === 'pending';
  d.innerHTML = `<b>Proposed action #${a.id}: ${esc(a.type.replace('_', ' '))}</b><div class="small">${esc(a.rationale || '')}</div><pre>${esc(JSON.stringify(a.payload, null, 1))}</pre>
    <div class="row">${pending ? `<button class="btn small primary" data-c>Confirm</button><button class="btn small" data-d>Dismiss</button>` : `<span class="small">${esc(a.status)}</span>`}</div>`;
  log.appendChild(d); log.scrollTop = log.scrollHeight;
  if (!pending) return;
  $('[data-c]', d).onclick = async () => {
    try { await api(`/api/actions/${a.id}/confirm`, { method: 'POST', body: {} }); $('.row', d).innerHTML = '<span class="small">✔ Confirmed and saved — analytics updated</span>'; toast('Action executed'); await loadMeta(); render(); } catch (e) { toast(e.message, true); }
  };
  $('[data-d]', d).onclick = async () => { await api(`/api/actions/${a.id}/dismiss`, { method: 'POST' }); $('.row', d).innerHTML = '<span class="small">Dismissed</span>'; };
}
async function loadChat() {
  $('#chat-log').innerHTML = '';
  const [hist, actions] = await Promise.all([api(`/api/chat/history?session_id=${SESSION}`), api(`/api/actions?session_id=${SESSION}`)]);
  if (!hist.length) addMsg('assistant', 'Hi — I\'m your sponsorship growth analyst. I answer from the live app data (funnel, campaigns, pipeline, collections, tasks), show which data I used, say when the data can\'t support an answer, and can turn insights into tasks or updates once you confirm.');
  for (const m of hist) {
    if (m.role === 'user' && m.content.startsWith('[Confirmed action')) continue;
    addMsg(m.role, m.content, m.meta);
    for (const id of m.meta?.proposed || []) { const a = actions.find((x) => x.id === id); if (a) addActionCard(a); }
  }
}
async function send(text) {
  if (!text.trim()) return;
  $('#chat').classList.add('open');
  addMsg('user', text);
  const typing = document.createElement('div'); typing.className = 'typing'; typing.textContent = 'Analysing live data…'; $('#chat-log').appendChild(typing);
  $('#chat-send').disabled = true;
  try {
    const r = await api('/api/chat', { method: 'POST', body: { session_id: SESSION, message: text } });
    typing.remove(); addMsg('assistant', r.answer, { trace: r.trace });
    r.actions.forEach(addActionCard);
  } catch (e) { typing.remove(); addMsg('assistant', `Error: ${e.message}`); }
  $('#chat-send').disabled = false;
}
window.askAI = (t) => send(t);
$('#chat-form').onsubmit = (e) => { e.preventDefault(); const t = $('#chat-input').value; $('#chat-input').value = ''; send(t); };
$('#chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#chat-form').requestSubmit(); } });
$('#chat-toggle').onclick = () => $('#chat').classList.toggle('open');
$('#chat-close').onclick = () => $('#chat').classList.remove('open');
$('#chat-clear').onclick = async () => { await api(`/api/chat?session_id=${SESSION}`, { method: 'DELETE' }); loadChat(); };
const SUGGEST = ['Which campaign should we scale and which should we stop?', 'Where is the biggest bottleneck in the funnel?', 'How much cash have we actually collected?', 'What was the ROI of Brand Discovery Email?', 'Which stalled deals should we chase first?', 'Create a task for the top stalled deal'];
$('#chat-suggest').innerHTML = SUGGEST.map((s) => `<button class="chip" type="button">${esc(s)}</button>`).join('');
$$('#chat-suggest .chip').forEach((c) => c.onclick = () => send(c.textContent));

// ---------- boot ----------
(async () => {
  state.page = location.hash.slice(1) || 'dashboard';
  await loadMeta();
  render();
  loadChat();
  if (window.innerWidth < 1300) $('#chat').classList.remove('open');
})();
