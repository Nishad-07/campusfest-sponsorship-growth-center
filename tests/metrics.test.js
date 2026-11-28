// Regression tests: the analytics must reproduce the source dataset's ground truth.
// Run: npm test   (uses a throw-away database, never touches data/app.db)
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-center-test-'));
process.env.DB_PATH = path.join(tmp, 'test.db');
process.env.GEMINI_API_KEY = ''; process.env.ANTHROPIC_API_KEY = '';

let M, A, T, importWorkbook, one;
before(async () => {
  ({ importWorkbook } = await import('../src/importer.js'));
  ({ one } = await import('../src/db.js'));
  M = await import('../src/metrics.js');
  A = await import('../src/actions.js');
  T = await import('../src/tools.js');
  await importWorkbook(path.resolve('data/Sponsor Dataset.xlsx'), 'test');
  T.ensureViews((await import('../src/db.js')).getDb());
});

test('import retries are de-duplicated by stable id', () => {
  assert.equal(one('SELECT COUNT(*) n FROM interactions').n, 950);
  assert.equal(one('SELECT COUNT(*) n FROM brand_qualification').n, 433);
  assert.equal(one('SELECT COUNT(*) n FROM opportunity_history').n, 228);
});

test('final snapshot matches dataset ground truth', () => {
  const o = M.overview('2025-04-20');
  assert.equal(o.kpis.signed_deals, 24);
  assert.equal(o.kpis.signed_value_inr, 2240000);
  assert.equal(o.kpis.signed_cash_value_inr, 2000000);
  assert.equal(o.kpis.signed_in_kind_value_inr, 240000);
  assert.equal(o.kpis.qualified_brands, 60);
  assert.equal(o.kpis.cash_collected_inr, 0, 'no receipts exist in the source data');
  const t = o.targets.find((r) => r.metric === 'Confirmed partnerships');
  assert.equal(t.target, 28);
});

test('withdrawn deal (Cobalt Learning) counts while confirmed, not after', () => {
  const mid = M.listOpportunities('2025-03-01', { brand: 'Cobalt Learning' }).rows[0];
  const end = M.listOpportunities('2025-04-20', { brand: 'Cobalt Learning' }).rows[0];
  assert.equal(mid.stage, 'partner_confirmed');
  assert.equal(end.stage, 'withdrawn');
});

test('targets switch to the revised plan on 15 March', () => {
  assert.equal(M.targetsView('2025-03-14').active_target_version, 'Sponsor launch plan');
  assert.equal(M.targetsView('2025-03-15').active_target_version, 'Sponsor revised plan');
});

test('no future leakage into an earlier snapshot', () => {
  const s = M.snapshot('2025-02-01');
  assert.ok(s.interactions.every((i) => i.occurred_at <= '2025-02-01T23:59:59+05:30'));
  assert.ok(M.overview('2025-02-01').kpis.signed_deals < 24);
});

test('cold channels are flagged, warm channels scaled', () => {
  const rows = M.campaignScorecard('2025-04-20').rows;
  const by = Object.fromEntries(rows.map((r) => [r.campaign_name, r]));
  assert.equal(by['Brand Discovery Email'].recommendation, 'Stop / rework');
  assert.equal(by['Warm Partner Introductions'].recommendation, 'Scale');
  assert.equal(by['Creator Network Referrals'].signed_deals, 9);
});

test('stage change appends a version and updates analytics', () => {
  const before = M.overview('2025-04-20').kpis.signed_deals;
  A.updateOpportunityStage('O048', { stage: 'partner_confirmed', effective_date: '2025-04-20' });
  assert.equal(M.overview('2025-04-20').kpis.signed_deals, before + 1);
  assert.equal(M.overview('2025-04-10').kpis.signed_deals, before, 'earlier snapshot unchanged');
});

test('query_data is read-only and calculate is sandboxed', () => {
  assert.throws(() => T.runTool('query_data', { sql: 'DELETE FROM tasks' }));
  assert.throws(() => T.runTool('calculate', { expression: 'process.exit(1)' }));
  assert.equal(T.runTool('calculate', { expression: 'round(2240000/24)' }).result, 93333);
});
