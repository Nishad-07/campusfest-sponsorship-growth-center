// SQLite persistence layer (Node's built-in node:sqlite — no native build step).
// Source tables mirror the sponsor dataset sheets 1:1 (after de-duplication).
// App tables (campaign_plans, tasks, collections, audit_log, chat, pending_actions, settings)
// hold everything the team creates while running the campaign.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.DATA_DIR || path.resolve('data');
export const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'app.db');

// sheet name in the xlsx -> table + columns + identity column
export const SOURCE_TABLES = {
  event: { sheet: 'Event', cols: ['event_name', 'history_start', 'history_end', 'event_starts_at', 'event_ends_at', 'timezone', 'currency', 'fictional'] },
  targets: { sheet: 'Targets', id: 'target_version', cols: ['effective_at', 'qualified_brands_goal', 'confirmed_partnerships_goal', 'target_version'] },
  brands: { sheet: 'Brands', id: 'brand_id', cols: ['brand_name', 'industry', 'owner_name', 'created_at', 'brand_id', 'owner_id'] },
  contacts: { sheet: 'Sponsor contacts', id: 'contact_id', cols: ['contact_name', 'job_title', 'brand_name', 'created_at', 'contact_id', 'brand_id'] },
  sponsor_campaigns: { sheet: 'Sponsor campaigns', id: 'sponsor_campaign_id', cols: ['campaign_name', 'channel', 'objective', 'audience', 'owner_name', 'planned_start_at', 'planned_end_at', 'created_at', 'sponsor_campaign_id', 'owner_id'] },
  interactions: { sheet: 'Sponsor interactions', id: 'interaction_id', cols: ['brand_name', 'contact_name', 'campaign_name', 'channel', 'event_type', 'outcome', 'summary', 'occurred_at', 'interaction_id', 'attempt_id', 'origin_interaction_id', 'brand_id', 'contact_id', 'sponsor_campaign_id', 'owner_id'] },
  brand_qualification: { sheet: 'Brand qualification', id: 'history_id', cols: ['brand_name', 'qualification_status', 'reason', 'source_campaign_name', 'effective_at', 'history_id', 'brand_id', 'sponsor_campaign_id'] },
  opportunities: { sheet: 'Partner opportunities', id: 'opportunity_id', cols: ['opportunity_name', 'brand_name', 'primary_contact_name', 'originating_campaign_name', 'support_type', 'created_at', 'opportunity_id', 'brand_id', 'primary_contact_id', 'sponsor_campaign_id'] },
  opportunity_history: { sheet: 'Opportunity history', id: 'history_id', cols: ['opportunity_name', 'brand_name', 'stage', 'proposed_value_inr', 'confirmed_value_inr', 'owner_name', 'effective_at', 'history_id', 'opportunity_id', 'brand_id', 'owner_id'] },
  activations: { sheet: 'Sponsor activations', id: 'activation_id', cols: ['brand_name', 'opportunity_name', 'attendee_campaign_name', 'activation_note', 'linked_at', 'activation_id', 'brand_id', 'opportunity_id', 'attendee_campaign_id'] },
};
export const NUMERIC_COLS = new Set(['qualified_brands_goal', 'confirmed_partnerships_goal', 'proposed_value_inr', 'confirmed_value_inr']);

let db;
export function getDb() {
  if (db) return db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF;');
  createSchema(db);
  return db;
}

function createSchema(d) {
  for (const [table, cfg] of Object.entries(SOURCE_TABLES)) {
    const cols = cfg.cols.map((c) => `"${c}" ${NUMERIC_COLS.has(c) ? 'REAL' : 'TEXT'}`);
    // seq preserves load order; `origin` = 'source' (imported dataset) or 'app' (created in the tool)
    d.exec(`CREATE TABLE IF NOT EXISTS ${table} (seq INTEGER PRIMARY KEY AUTOINCREMENT, ${cols.join(', ')}, origin TEXT DEFAULT 'source')`);
  }
  d.exec(`
  CREATE TABLE IF NOT EXISTS campaign_plans (
    sponsor_campaign_id TEXT PRIMARY KEY,
    status TEXT DEFAULT 'active',            -- active | scale | change | paused | stopped
    budget_inr REAL,                          -- NULL = not set (source data has no budgets)
    spend_inr REAL,                           -- NULL = not recorded
    target_deals REAL,
    target_value_inr REAL,
    notes TEXT,
    updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT,
    owner_name TEXT,
    due_date TEXT,
    status TEXT DEFAULT 'todo',               -- todo | in_progress | blocked | done
    priority TEXT DEFAULT 'medium',           -- high | medium | low
    sponsor_campaign_id TEXT,
    opportunity_id TEXT,
    brand_id TEXT,
    created_by TEXT DEFAULT 'user',           -- user | ai (always user-confirmed)
    created_at TEXT,
    updated_at TEXT
  );
  CREATE TABLE IF NOT EXISTS collections (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    opportunity_id TEXT NOT NULL,
    milestone TEXT,                           -- advance | balance | full
    amount_due REAL NOT NULL,
    due_date TEXT,
    amount_received REAL DEFAULT 0,
    received_date TEXT,
    simulated INTEGER DEFAULT 0,              -- 1 = illustrative demo receipt, not real evidence
    notes TEXT,
    created_at TEXT
  );
  CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT, actor TEXT, action TEXT, entity TEXT, entity_id TEXT, details TEXT
  );
  CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT, role TEXT, content TEXT, meta TEXT, at TEXT
  );
  CREATE TABLE IF NOT EXISTS pending_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT, type TEXT, payload TEXT, rationale TEXT,
    status TEXT DEFAULT 'pending', result TEXT, created_at TEXT, decided_at TEXT
  );
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
  CREATE TABLE IF NOT EXISTS import_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, file TEXT, report TEXT
  );`);
}

export function nowIso() {
  return new Date().toISOString();
}

export function audit(actor, action, entity, entityId, details) {
  getDb().prepare('INSERT INTO audit_log (at, actor, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)')
    .run(nowIso(), actor, action, entity, String(entityId ?? ''), typeof details === 'string' ? details : JSON.stringify(details ?? {}));
}

export function getSetting(key, fallback) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
export function setSetting(key, value) {
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

export function all(sql, ...params) { return getDb().prepare(sql).all(...params); }
export function one(sql, ...params) { return getDb().prepare(sql).get(...params); }
export function run(sql, ...params) { return getDb().prepare(sql).run(...params); }
