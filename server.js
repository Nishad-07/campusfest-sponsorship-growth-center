// CampusFest Sponsorship Growth Center — HTTP server.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { getDb, all, one, run, nowIso, getSetting, setSetting, audit, DATA_DIR } from './src/db.js';
import { importWorkbook } from './src/importer.js';
import { ensureViews } from './src/tools.js';
import * as M from './src/metrics.js';
import * as A from './src/actions.js';
import { simulateReceipts, clearSimulated, ensureCollectionSchedules } from './src/collections.js';
import { chat, chatHistory, clearChat, providerInfo } from './src/ai.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORIGINAL_XLSX = path.join(__dirname, 'data', 'Sponsor Dataset.xlsx');
const PORT = Number(process.env.PORT || 3000);

// load .env if present (no dependency)
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

export async function bootstrap({ fresh = false } = {}) {
  const db = getDb();
  ensureViews(db);
  const n = one('SELECT COUNT(*) AS n FROM brands').n;
  if (fresh || n === 0) await importWorkbook(ORIGINAL_XLSX, 'Sponsor Dataset.xlsx (original)');
  if (getSetting('cash_target_inr', null) === null) {
    setSetting('cash_target_inr', { value: 2500000, basis: 'revised plan of 28 partnerships x ~90% cash share x ~₹1.0L average cash deal (2025 average)' });
  }
  if (one('SELECT COUNT(*) AS n FROM tasks').n === 0 && !getSetting('seeded_tasks', false)) {
    const seed = [
      ['Renewal list: confirm 2025 sponsors for next edition', 'Riya Kapoor', '2025-04-25', 'high', 'SC02'],
      ['Send payment reminders for balance invoices due T-7', 'Nisha Rao', '2025-04-22', 'high', null],
      ['Rework Brand Discovery Email targeting (ICP + decision makers)', 'Kabir Shah', '2025-04-28', 'medium', 'SC01'],
    ];
    for (const [title, owner, due, pri, camp] of seed) A.createTask({ title, owner_name: owner, due_date: due, priority: pri, sponsor_campaign_id: camp, description: 'Sample task seeded for the demo (not from the source dataset).' }, 'seed');
    setSetting('seeded_tasks', true);
  }
  ensureCollectionSchedules();
}

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.get('/vendor/chart.js', (_req, res) => res.sendFile(path.join(__dirname, 'node_modules/chart.js/dist/chart.umd.js')));

const h = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); } catch (e) {
    const status = e.status || (/not found|must be|required|only/i.test(e.message) ? 400 : 500);
    if (status === 500) console.error(e);
    res.status(status).json({ error: e.message });
  }
};
const asOf = (req) => req.query.as_of || undefined;

// ----- meta & settings -----
app.get('/api/meta', h(() => ({
  event: M.eventInfo(), as_of: M.resolveAsOf().date, ai: providerInfo(), thresholds: M.THRESHOLDS,
  cash_target: getSetting('cash_target_inr', null), assumptions: { ...M.DEFAULT_ASSUMPTIONS, ...getSetting('assumptions', {}) },
  campaigns: all('SELECT sponsor_campaign_id, campaign_name, channel, owner_name FROM sponsor_campaigns ORDER BY sponsor_campaign_id'),
  owners: all('SELECT DISTINCT owner_name FROM brands UNION SELECT DISTINCT owner_name FROM opportunity_history UNION SELECT DISTINCT owner_name FROM sponsor_campaigns').map((r) => r.owner_name).filter(Boolean).sort(),
  last_import: one('SELECT * FROM import_log ORDER BY id DESC LIMIT 1'),
})));
app.put('/api/settings', h((req) => {
  const b = req.body || {};
  if (b.as_of !== undefined) { if (b.as_of && !/^\d{4}-\d{2}-\d{2}$/.test(b.as_of)) throw Object.assign(new Error('as_of must be YYYY-MM-DD'), { status: 400 }); setSetting('as_of', b.as_of || null); }
  if (b.cash_target_inr !== undefined) { const v = Number(b.cash_target_inr); if (!Number.isFinite(v) || v < 0) throw Object.assign(new Error('cash_target_inr must be a number'), { status: 400 }); setSetting('cash_target_inr', { value: v, basis: b.basis || 'set by the team in Settings' }); }
  if (b.collection_rate_before_event !== undefined) { const v = Number(b.collection_rate_before_event); if (!(v >= 0 && v <= 1)) throw Object.assign(new Error('collection_rate_before_event must be 0-1'), { status: 400 }); setSetting('assumptions', { ...getSetting('assumptions', {}), collection_rate_before_event: v }); }
  audit('user', 'update_settings', 'settings', '', b);
  return { ok: true, as_of: M.resolveAsOf().date };
}));

// ----- analytics -----
app.get('/api/overview', h((req) => M.overview(asOf(req))));
app.get('/api/funnel', h((req) => M.funnel(asOf(req), req.query)));
app.get('/api/campaigns', h((req) => M.campaignScorecard(asOf(req))));
app.get('/api/owners', h((req) => M.ownerScorecard(asOf(req))));
app.get('/api/trend', h((req) => M.weeklyTrend(asOf(req))));
app.get('/api/targets', h((req) => M.targetsView(asOf(req))));
app.get('/api/projection', h((req) => M.projection(asOf(req), req.query.collection_rate ? { collection_rate_before_event: Number(req.query.collection_rate) } : {})));
app.get('/api/recommendations', h((req) => M.recommendations(asOf(req))));
app.get('/api/opportunities', h((req) => M.listOpportunities(asOf(req), { ...req.query, stalled_only: req.query.stalled_only === 'true', limit: req.query.limit || 200 })));
app.get('/api/entity', h((req) => M.entityDetails(asOf(req), req.query.name)));
app.get('/api/collections', h((req) => { const s = M.snapshot(asOf(req)); return { as_of: s.date, ...M.collectionsView(s) }; }));
app.get('/api/brands', h(() => all('SELECT brand_id, brand_name, industry, owner_name FROM brands ORDER BY brand_name')));
app.get('/api/data-quality', h(() => ({ imports: all('SELECT id, at, file, report FROM import_log ORDER BY id DESC LIMIT 5').map((r) => ({ ...r, report: JSON.parse(r.report) })), limits: M.dataLimits(M.snapshot()) })));
app.get('/api/audit', h((req) => A.listAudit(Number(req.query.limit) || 100)));
app.get('/api/strategy', h(() => JSON.parse(fs.readFileSync(path.join(__dirname, 'strategy', 'model.json'), 'utf8'))));

// ----- execution (writes) -----
app.get('/api/tasks', h(() => all('SELECT t.*, c.campaign_name, o.opportunity_name, b.brand_name FROM tasks t LEFT JOIN sponsor_campaigns c ON c.sponsor_campaign_id = t.sponsor_campaign_id LEFT JOIN opportunities o ON o.opportunity_id = t.opportunity_id LEFT JOIN brands b ON b.brand_id = t.brand_id ORDER BY CASE t.status WHEN \'done\' THEN 1 ELSE 0 END, t.due_date, t.id')));
app.post('/api/tasks', h((req) => A.createTask(req.body, 'user')));
app.patch('/api/tasks/:id', h((req) => A.updateTask(Number(req.params.id), req.body, 'user')));
app.delete('/api/tasks/:id', h((req) => A.deleteTask(Number(req.params.id), 'user')));
app.post('/api/campaigns', h((req) => A.createCampaign(req.body, 'user')));
app.patch('/api/campaigns/:id', h((req) => A.updateCampaign(req.params.id, req.body, 'user')));
app.post('/api/opportunities', h((req) => A.createOpportunity(req.body, 'user')));
app.post('/api/opportunities/:id/stage', h((req) => A.updateOpportunityStage(req.params.id, req.body, 'user')));
app.post('/api/collections/:id/payment', h((req) => A.recordPayment(Number(req.params.id), req.body, 'user')));
app.post('/api/collections/simulate', h(() => ({ receipts_created: simulateReceipts() })));
app.post('/api/collections/clear-simulated', h(() => ({ cleared: clearSimulated() })));

// ----- data management -----
app.post('/api/import', express.raw({ type: '*/*', limit: '20mb' }), h(async (req) => {
  if (!req.body?.length) throw Object.assign(new Error('Upload an .xlsx file body.'), { status: 400 });
  const report = await importWorkbook(req.body, String(req.query.filename || 'uploaded.xlsx'));
  ensureViews(getDb());
  return report;
}));
app.post('/api/reset', h(async (req) => {
  const wipe = req.body?.wipe_app_data;
  if (wipe) { for (const t of ['tasks', 'collections', 'pending_actions', 'chat_messages', 'campaign_plans']) run(`DELETE FROM ${t}`); run("DELETE FROM settings WHERE key IN ('as_of','seeded_tasks','assumptions')"); }
  await bootstrap({ fresh: true });
  audit('user', 'reset_dataset', 'dataset', '', { wipe_app_data: !!wipe });
  return { ok: true };
}));

// ----- AI -----
app.post('/api/chat', h(async (req) => {
  const msg = String(req.body?.message || '').trim();
  if (!msg) throw Object.assign(new Error('message is required'), { status: 400 });
  return chat(req.body.session_id, msg.slice(0, 4000));
}));
app.get('/api/chat/history', h((req) => chatHistory(req.query.session_id)));
app.delete('/api/chat', h((req) => { clearChat(req.query.session_id); return { ok: true }; }));
app.get('/api/actions', h((req) => all('SELECT * FROM pending_actions WHERE (? IS NULL OR session_id = ?) ORDER BY id DESC LIMIT 50', req.query.session_id || null, req.query.session_id || null).map((a) => ({ ...a, payload: JSON.parse(a.payload), result: a.result ? JSON.parse(a.result) : null }))));
app.post('/api/actions/:id/confirm', h((req) => {
  const a = one('SELECT * FROM pending_actions WHERE id = ?', Number(req.params.id));
  if (!a) throw Object.assign(new Error('Action not found'), { status: 404 });
  if (a.status !== 'pending') throw Object.assign(new Error(`Action already ${a.status}`), { status: 400 });
  const payload = { ...JSON.parse(a.payload), ...(req.body?.payload_overrides || {}) };
  const result = A.executeAction(a.type, payload, 'ai');
  run('UPDATE pending_actions SET status = ?, result = ?, decided_at = ?, payload = ? WHERE id = ?', 'confirmed', JSON.stringify(result), nowIso(), JSON.stringify(payload), a.id);
  run('INSERT INTO chat_messages (session_id, role, content, at) VALUES (?,?,?,?)', a.session_id || 'default', 'user', `[Confirmed action #${a.id}: ${a.type}] ${JSON.stringify(payload)}`, nowIso());
  return { ok: true, result };
}));
app.post('/api/actions/:id/dismiss', h((req) => {
  run("UPDATE pending_actions SET status = 'dismissed', decided_at = ? WHERE id = ? AND status = 'pending'", nowIso(), Number(req.params.id));
  return { ok: true };
}));

app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename())) {
  await bootstrap();
  app.listen(PORT, () => console.log(`Sponsorship Growth Center on http://localhost:${PORT}  | AI: ${JSON.stringify(providerInfo())} | data: ${DATA_DIR}`));
}
function __filename() { return fileURLToPath(import.meta.url); }
export { app };
