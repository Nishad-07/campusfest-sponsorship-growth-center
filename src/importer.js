// Loads the sponsor workbook into SQLite.
// Data-hygiene rules taken from the dataset's own "Read me" sheet:
//  * identical rows repeating the same stable ID are import retries -> keep one copy
//  * the same ID with a DIFFERENT payload is a conflict -> keep the first, report it
//  * every timestamp is India time (+05:30); stored as ISO text so string comparison == time comparison
import ExcelJS from 'exceljs';
import { getDb, SOURCE_TABLES, NUMERIC_COLS, nowIso, audit } from './db.js';
import { ensureCollectionSchedules } from './collections.js';

function toIstIso(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    // Excel stores wall-clock values; exceljs exposes them as UTC components.
    const s = v.toISOString().slice(0, 19);
    return `${s}+05:30`;
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s}T00:00:00+05:30`;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/.test(s)) return `${s.replace(' ', 'T')}${s.length === 16 ? ':00' : ''}+05:30`;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?([+-]\d{2}:?\d{2}|Z)$/);
  if (m) {
    const d = new Date(s.replace(' ', 'T'));
    if (!Number.isNaN(d.getTime())) {
      const ist = new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 19);
      return `${ist}+05:30`;
    }
  }
  return s;
}

function cellValue(v) {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('result' in v) return v.result; // formula
    if ('text' in v) return v.text;     // hyperlink
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
  }
  return v;
}

const DATE_COLS = /(_at|^history_start|^history_end)$/;

export async function parseWorkbook(bufferOrPath) {
  const wb = new ExcelJS.Workbook();
  if (typeof bufferOrPath === 'string') await wb.xlsx.readFile(bufferOrPath);
  else await wb.xlsx.load(bufferOrPath);
  const out = {};
  const missing = [];
  for (const [table, cfg] of Object.entries(SOURCE_TABLES)) {
    const ws = wb.worksheets.find((w) => w.name.trim().toLowerCase() === cfg.sheet.toLowerCase());
    if (!ws) { missing.push(`sheet "${cfg.sheet}"`); continue; }
    const header = [];
    ws.getRow(1).eachCell({ includeEmpty: true }, (c, i) => { header[i] = String(cellValue(c.value) ?? '').trim(); });
    const absent = cfg.cols.filter((c) => !header.includes(c));
    if (absent.length) { missing.push(`${cfg.sheet}: ${absent.join(', ')}`); continue; }
    const rows = [];
    ws.eachRow({ includeEmpty: false }, (row, r) => {
      if (r === 1) return;
      const rec = {};
      let any = false;
      header.forEach((h, i) => {
        if (!h || !cfg.cols.includes(h)) return;
        let v = cellValue(row.getCell(i).value);
        if (v !== null && v !== undefined && v !== '') any = true;
        if (DATE_COLS.test(h)) v = toIstIso(v);
        else if (NUMERIC_COLS.has(h)) v = v === null || v === undefined || v === '' ? null : Number(v);
        else if (v !== null && v !== undefined) v = typeof v === 'boolean' ? String(v).toUpperCase() : String(v).trim();
        rec[h] = v === '' ? null : v;
      });
      if (any) rows.push(rec);
    });
    out[table] = rows;
  }
  if (missing.length) {
    const err = new Error(`Workbook is missing required sheets/columns: ${missing.join('; ')}`);
    err.status = 400;
    throw err;
  }
  return out;
}

export function loadTables(parsed, fileLabel = 'upload') {
  const db = getDb();
  const report = { file: fileLabel, at: nowIso(), tables: {} };
  db.exec('BEGIN');
  try {
    for (const [table, cfg] of Object.entries(SOURCE_TABLES)) {
      const rows = parsed[table] || [];
      db.exec(`DELETE FROM ${table}`);
      const seen = new Map();
      let exactDupes = 0; const conflicts = [];
      const stmt = db.prepare(`INSERT INTO ${table} (${cfg.cols.map((c) => `"${c}"`).join(',')}, origin) VALUES (${cfg.cols.map(() => '?').join(',')}, 'source')`);
      let kept = 0;
      for (const r of rows) {
        if (cfg.id) {
          const key = r[cfg.id];
          const payload = JSON.stringify(cfg.cols.map((c) => r[c] ?? null));
          if (seen.has(key)) {
            if (seen.get(key) === payload) exactDupes++;
            else conflicts.push(key);
            continue;
          }
          seen.set(key, payload);
        }
        stmt.run(...cfg.cols.map((c) => r[c] ?? null));
        kept++;
      }
      report.tables[table] = { rows_in_file: rows.length, rows_loaded: kept, exact_duplicates_removed: exactDupes, conflicting_ids_skipped: conflicts };
    }
    // keep campaign plan rows in sync with campaigns (plans hold app-only fields like budget/status)
    db.exec(`INSERT OR IGNORE INTO campaign_plans (sponsor_campaign_id, status, updated_at)
             SELECT sponsor_campaign_id, 'active', '${nowIso()}' FROM sponsor_campaigns`);
    db.prepare('INSERT INTO import_log (at, file, report) VALUES (?,?,?)').run(report.at, fileLabel, JSON.stringify(report));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  ensureCollectionSchedules();
  audit('system', 'import_dataset', 'dataset', fileLabel, report.tables);
  return report;
}

export async function importWorkbook(bufferOrPath, label) {
  const parsed = await parseWorkbook(bufferOrPath);
  return loadTables(parsed, label);
}
