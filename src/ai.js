// Embedded AI Growth Analyst & Copilot.
// The LLM never sees a static data dump: it must call tools (live metrics, read-only SQL, calculator)
// each turn, and it can only PROPOSE writes — the user confirms them in the UI.
// Providers: Gemini (default, free key from Google AI Studio) or Claude (Anthropic). Without a key the
// assistant falls back to a clearly-labelled offline mode that still answers from live tool output.
import { all, run, nowIso } from './db.js';
import { TOOL_DEFS, SQL_SCHEMA, runTool, contextHeader } from './tools.js';
import * as M from './metrics.js';

const MAX_STEPS = 10;
const MAX_TOOL_CHARS = 24000;

export function providerInfo() {
  const pref = (process.env.AI_PROVIDER || '').toLowerCase();
  const hasGemini = !!process.env.GEMINI_API_KEY;
  const hasClaude = !!process.env.ANTHROPIC_API_KEY;
  if ((pref === 'gemini' || !pref) && hasGemini) return { provider: 'gemini', model: process.env.GEMINI_MODEL || 'gemini-2.5-flash' };
  if ((pref === 'anthropic' || pref === 'claude' || !pref) && hasClaude) return { provider: 'anthropic', model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5' };
  if (hasGemini) return { provider: 'gemini', model: process.env.GEMINI_MODEL || 'gemini-2.5-flash' };
  if (hasClaude) return { provider: 'anthropic', model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-5-5' };
  return { provider: 'offline', model: 'rule-based (no API key configured)' };
}

function systemPrompt() {
  const h = contextHeader();
  return `You are the embedded Growth Analyst & Copilot inside the CampusFest Sponsorship Growth Center.
Team goal (Challenge B): maximise sponsorship CASH COLLECTED before the festival (${h.ev.event_name}, starts ${h.ev.event_starts_at}, currency ${h.ev.currency}).
App "as-of" date (today in the campaign world): ${h.asOf}. Unless the user names a date, analyse as of this date. Dates are end-of-day India time.
Campaigns: ${h.camps.map((c) => `${c.sponsor_campaign_id} "${c.campaign_name}" (${c.channel}, owner ${c.owner_name || 'unassigned'})`).join('; ')}.
Team members seen in data: ${h.owners.join(', ')}.
Record counts: ${h.counts.b} brands, ${h.counts.o} opportunities, ${h.counts.i} interactions, ${h.counts.t} tasks, ${h.counts.r} ledger receipts (${h.counts.sim} simulated).
Cash target: ${h.cashTarget ? `${h.cashTarget.value} INR (${h.cashTarget.basis})` : 'not set'}.

HOW TO WORK
1. For ANY question about performance, numbers, entities, tasks or recommendations, call tools first. Never answer data questions from memory or general knowledge, and never reuse numbers from earlier turns without re-checking if the data may have changed.
2. Use the specific tools (get_overview, get_funnel, get_campaign_scorecard, list_opportunities, get_entity_details, ...). Use query_data (read-only SQL) only for questions they do not cover. Use calculate for any arithmetic you quote (sums, ratios, differences, percentages).
3. Follow-up questions refer to the previous answer's subject (e.g. "and for LinkedIn?", "why?", "which owner?").

DATA RULES (from the dataset's own guidance - apply them, and mention them when they matter)
- Outreach attempts, contacts, brands, qualified brands and confirmed partnerships are DIFFERENT populations. Repeated outreach is not a new brand. Never add them up as if they were one funnel population.
- Qualification and opportunity stage are full-state histories: use the latest version <= the date. The tools already do this; in SQL use views opp_latest / brand_qual_latest (all-time latest) or filter effective_at yourself for an as-of answer.
- A positive reply alone is not qualification or a partnership. Campaign attribution is observational (originating campaign at opportunity creation).
- confirmed_value_inr is a reported partnership value, NOT cash received. Cash collected comes ONLY from the collections ledger receipts. In-kind deals bring no cash.
- Sponsor activations show an association with attendee campaigns, not causal uplift.
- The source data contains NO budgets, spend, bank receipts, sponsor satisfaction, attendee counts or competitor data. Budgets/spend exist only if the team entered them (campaign_plans). Simulated receipts are flagged simulated=1 and are not evidence.

ANSWER FORMAT
- Lead with the direct answer in 1-2 sentences, then the supporting numbers as short bullets. Show INR as lakhs (e.g. ₹22.4L) and the exact figure when precision matters.
- Label what is EVIDENCE (computed from data, cite the tool/table), what is an ASSUMPTION (e.g. collection rate, stage probabilities from small samples) and what is UNKNOWN.
- If the data cannot answer the question, say so plainly, explain which data is missing, and offer the closest proxy that the data CAN support. If a sample is small (n<5), say the evidence is weak.
- For recommendations: say what to Scale / Change / Stop / Fix, why (numbers), the expected impact, and the next concrete step.

EXECUTION
- When the user wants something done (or agrees to a recommendation), call propose_action. Nothing is written until the user clicks Confirm on the card. Never claim an action was executed: never write "I've created/updated/recorded". Say "I've proposed ... - click Confirm on the card below to save it." If owner or due date is missing, choose a sensible default (deal/campaign owner; 2-3 days after the as-of date) and say so.
- Write actions available: create_task, update_task, update_campaign, create_campaign, update_opportunity, create_opportunity, record_payment.

Stay on this product's data and sponsorship growth decisions. Politely decline unrelated requests.

SQL SCHEMA FOR query_data:${SQL_SCHEMA}`;
}

function clip(obj) {
  let s = JSON.stringify(obj);
  if (s.length > MAX_TOOL_CHARS) s = `${s.slice(0, MAX_TOOL_CHARS)}... [truncated: ask for a narrower query]`;
  return s;
}

function execTool(name, args, ctx) {
  try {
    const result = runTool(name, args, ctx);
    return { ok: true, text: clip(result) };
  } catch (e) {
    return { ok: false, text: JSON.stringify({ error: e.message }) };
  }
}

async function fetchRetry(url, opts, tries = 2) {
  let last; let status;
  for (let i = 0; i < tries; i++) {
    const res = await fetch(url, opts);
    if (res.ok) return res.json();
    status = res.status;
    last = `${res.status} ${await res.text()}`;
    if (![429, 500, 502, 503, 504].includes(res.status)) break;
    // honour a short server-suggested retry delay; long waits fail over to another model instead
    const m = last.match(/"retryDelay":\s*"(\d+)s"/);
    const wait = m ? Number(m[1]) * 1000 : 1500 * (i + 1);
    if (wait > 12000) break;
    await new Promise((r) => setTimeout(r, wait));
  }
  throw Object.assign(new Error(`LLM API error: ${last?.slice(0, 300)}`), { status });
}

// Gemini free-tier quotas are per model, so on rate limits / overload we fail over along this chain.
function geminiChain(primary) {
  const fb = (process.env.GEMINI_FALLBACK_MODELS ?? 'gemini-flash-lite-latest,gemini-3.5-flash-lite').split(',').map((x) => x.trim()).filter(Boolean);
  return [...new Set([primary, ...fb])];
}

// ---------- Gemini ----------
function toGeminiSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'type') out.type = String(v).toUpperCase();
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else out[k] = v;
  }
  return out;
}

async function runGemini(model, history, userText, ctx) {
  const key = process.env.GEMINI_API_KEY;
  const chain = geminiChain(model);
  let mi = 0;
  const urlFor = (m) => `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
  const contents = [
    ...history.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })),
    { role: 'user', parts: [{ text: userText }] },
  ];
  const tools = [{ functionDeclarations: TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, parameters: toGeminiSchema(t.parameters) })) }];
  for (let step = 0; step < MAX_STEPS; step++) {
    const body = { systemInstruction: { parts: [{ text: systemPrompt() }] }, contents, tools, generationConfig: { temperature: 0.2 } };
    let data;
    for (;;) {
      try {
        data = await fetchRetry(urlFor(chain[mi]), { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body) });
        ctx.modelUsed = chain[mi];
        break;
      } catch (e) {
        if (![429, 503, 404, 500].includes(e.status) || mi >= chain.length - 1) throw e;
        mi++; // next model in the chain has its own quota
      }
    }
    const cand = data.candidates?.[0];
    const parts = cand?.content?.parts || [];
    const calls = parts.filter((p) => p.functionCall);
    if (!calls.length) {
      const text = parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('').trim();
      return text || `The model returned no answer (finish reason: ${cand?.finishReason || 'unknown'}). Please rephrase.`;
    }
    contents.push({ role: 'model', parts }); // echo parts verbatim (keeps thought signatures)
    const responses = calls.map((p) => {
      const { name, args } = p.functionCall;
      const r = execTool(name, args, ctx);
      ctx.trace.push({ tool: name, args, ok: r.ok, preview: r.text.slice(0, 300) });
      return { functionResponse: { name, response: { result: r.text } } };
    });
    contents.push({ role: 'user', parts: responses });
  }
  return 'I stopped after too many analysis steps. Please narrow the question.';
}

// ---------- Anthropic (Claude) ----------
async function runClaude(model, history, userText, ctx) {
  const messages = [...history.map((m) => ({ role: m.role, content: m.content })), { role: 'user', content: userText }];
  const tools = TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  for (let step = 0; step < MAX_STEPS; step++) {
    const data = await fetchRetry('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model, max_tokens: 2048, system: systemPrompt(), tools, messages }),
    });
    const blocks = data.content || [];
    const uses = blocks.filter((b) => b.type === 'tool_use');
    if (data.stop_reason !== 'tool_use' || !uses.length) return blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
    messages.push({ role: 'assistant', content: blocks });
    messages.push({
      role: 'user',
      content: uses.map((u) => {
        const r = execTool(u.name, u.input, ctx);
        ctx.trace.push({ tool: u.name, args: u.input, ok: r.ok, preview: r.text.slice(0, 300) });
        return { type: 'tool_result', tool_use_id: u.id, content: r.text, is_error: !r.ok };
      }),
    });
  }
  return 'I stopped after too many analysis steps. Please narrow the question.';
}

// ---------- Offline fallback (no key): routes to the same live tools ----------
const L = (v) => `₹${(Number(v || 0) / 1e5).toFixed(1)}L`;
function offline(userText, ctx, reason) {
  const q = userText.toLowerCase();
  const call = (n, a = {}) => { const r = runTool(n, a, ctx); ctx.trace.push({ tool: n, args: a, ok: true }); return r; };
  const head = reason
    ? `_Fallback mode: the AI model is temporarily unavailable (${reason}). These are live numbers from the rule-based analyst; try again in a minute for full analysis._\n\n`
    : '_Offline analyst mode: no LLM API key is configured, so I can only answer common questions with live numbers. Set GEMINI_API_KEY for full analysis._\n\n';
  if (/budget|spend|roi|cost per/.test(q)) {
    const sc = call('get_campaign_scorecard');
    const withB = sc.rows.filter((r) => r.budget_inr != null || r.spend_inr != null);
    if (!withB.length) return `${head}The source dataset has no budget or spend data, and none has been entered in Campaigns yet, so I can't compute ROI or cost per deal. Enter budget/spend on the Campaigns page and ask again.`;
    return head + withB.map((r) => `- ${r.campaign_name}: budget ${r.budget_inr != null ? L(r.budget_inr) : 'n/a'}, spend ${r.spend_inr != null ? L(r.spend_inr) : 'n/a'}, signed cash ${L(r.signed_cash_value_inr)}, return ${r.return_on_spend_x ?? 'n/a'}x`).join('\n');
  }
  if (/cash|collect|receipt|invoice|paid|payment/.test(q)) {
    const o = call('get_overview').kpis;
    return `${head}As of ${M.resolveAsOf().date}: cash collected per ledger receipts is **${L(o.cash_collected_inr)}** (${o.receipts_recorded} receipts${o.cash_collected_simulated_inr ? `, of which ${L(o.cash_collected_simulated_inr)} simulated` : ''}). Signed value is ${L(o.signed_value_inr)} (${L(o.signed_cash_value_inr)} cash-type, ${L(o.signed_in_kind_value_inr)} in-kind). Invoiced ${L(o.invoiced_inr)}; overdue ${L(o.overdue_collections_inr)}. Projected cash before the event: ${L(o.projected_cash_before_event_inr)} (assumption-based).\n\nNote: the source data has no bank receipts; confirmed value is not cash.`;
  }
  if (/campaign|channel|best|worst|perform|scale|stop/.test(q)) {
    const sc = call('get_campaign_scorecard');
    return head + sc.rows.map((r) => `- **${r.campaign_name}** → ${r.recommendation}: ${r.signed_deals} signed (${L(r.signed_value_inr)}), win rate ${r.win_rate_pct ?? 'n/a'}%, ${r.touches} touches, positive response ${r.positive_response_rate_pct ?? 'n/a'}%. ${r.reasons.join(' ')}`).join('\n');
  }
  if (/stall|stuck|open deal|pipeline/.test(q)) {
    const l = call('list_opportunities', { stage: 'open', sort: 'days_in_stage', limit: 10 });
    return `${head}${l.total_matching} open opportunities worth ${L(l.total_proposed_value_inr)}:\n` + l.rows.map((o) => `- ${o.opportunity_name}: ${o.stage}, ${o.days_in_stage} days in stage, ${L(o.proposed_value_inr)}, owner ${o.owner_name}`).join('\n');
  }
  if (/target|goal|gap/.test(q)) {
    const t = call('get_targets');
    return `${head}Active target: ${t.active_target_version}. ` + t.rows.map((r) => `${r.metric}: ${r.actual} vs ${r.target} (${r.attainment_pct}%)`).join('; ') + `. ${t.days_to_event} days to event.`;
  }
  if (/task|todo|overdue/.test(q)) {
    const t = call('list_tasks', { status: 'open' });
    return `${head}${t.total} open tasks:\n` + t.rows.slice(0, 15).map((x) => `- #${x.id} ${x.title} — ${x.owner_name || 'unassigned'}, due ${x.due_date || 'n/a'} (${x.status})`).join('\n');
  }
  if (/funnel|bottleneck|conversion/.test(q)) {
    const f = call('get_funnel');
    return head + f.stages.map((s) => `- ${s.label}: ${s.count}${s.value_inr ? ` (${L(s.value_inr)})` : ''}${s.conversion_from_prev_pct != null ? ` — ${s.conversion_from_prev_pct}% of previous` : ''}`).join('\n') + `\n\nBiggest drop: ${f.bottleneck?.from} → ${f.bottleneck?.to} (${f.bottleneck?.conversion_pct}%).`;
  }
  if (/recommend|what should|priorit|next/.test(q)) {
    const r = call('get_recommendations');
    return head + r.recommendations.slice(0, 6).map((x) => `- **${x.title}** — ${x.evidence} → ${x.action}`).join('\n');
  }
  const o = call('get_overview').kpis;
  return `${head}I couldn't map that question offline. Snapshot: ${o.signed_deals} signed deals (${L(o.signed_value_inr)}), cash collected ${L(o.cash_collected_inr)}, ${o.open_opportunities} open deals (${L(o.open_pipeline_inr)}). Try asking about campaigns, funnel, cash, targets, stalled deals, tasks or recommendations.`;
}

// ---------- public entry ----------
export async function chat(sessionId, userText) {
  const sid = sessionId || 'default';
  const history = all('SELECT role, content FROM chat_messages WHERE session_id = ? ORDER BY id DESC LIMIT 16', sid).reverse();
  const ctx = { sessionId: sid, trace: [], proposed: [] };
  const { provider, model } = providerInfo();
  let answer;
  try {
    if (provider === 'gemini') answer = await runGemini(model, history, userText, ctx);
    else if (provider === 'anthropic') answer = await runClaude(model, history, userText, ctx);
    else answer = offline(userText, ctx);
  } catch (e) {
    const reason = e.status === 429 ? 'free-tier rate limit reached on every configured model' : e.status === 503 ? 'model overloaded' : `error ${e.status || ''}`.trim();
    console.error('LLM failure:', e.message);
    answer = offline(userText, ctx, reason);
  }
  run('INSERT INTO chat_messages (session_id, role, content, at) VALUES (?,?,?,?)', sid, 'user', userText, nowIso());
  run('INSERT INTO chat_messages (session_id, role, content, meta, at) VALUES (?,?,?,?,?)', sid, 'assistant', answer, JSON.stringify({ trace: ctx.trace, proposed: ctx.proposed, provider, model: ctx.modelUsed || model }), nowIso());
  const actions = ctx.proposed.length ? all(`SELECT * FROM pending_actions WHERE id IN (${ctx.proposed.map(() => '?').join(',')})`, ...ctx.proposed) : [];
  return { answer, trace: ctx.trace, actions: actions.map((a) => ({ ...a, payload: JSON.parse(a.payload) })), provider, model: ctx.modelUsed || model };
}

export function chatHistory(sessionId) {
  return all('SELECT role, content, meta, at FROM chat_messages WHERE session_id = ? ORDER BY id', sessionId || 'default').map((m) => ({ ...m, meta: m.meta ? JSON.parse(m.meta) : null }));
}
export function clearChat(sessionId) { run('DELETE FROM chat_messages WHERE session_id = ?', sessionId || 'default'); }
