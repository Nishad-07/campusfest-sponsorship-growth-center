// Cash-collection ledger. The source dataset records confirmed partnership VALUE, not bank receipts,
// so the ledger is where the team tracks invoices (expected cash) and receipts (actual cash).
// Default payment terms (strategy idea #1 "cash-first terms"): 50% advance due 7 days after
// confirmation, 50% balance due 7 days before the festival; deals confirmed inside that window
// are invoiced 100% upfront.
import { getDb, all, one, run, nowIso, audit } from './db.js';

const addDays = (isoDate, n) => {
  const d = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

function eventStartDate() {
  const ev = one('SELECT event_starts_at FROM event LIMIT 1');
  return ev?.event_starts_at?.slice(0, 10) || null;
}

// Most recent confirmation episode per opportunity (all time).
function confirmedEpisodes() {
  const rows = all(`SELECT h.opportunity_id, h.stage, h.confirmed_value_inr, h.effective_at, o.support_type
                    FROM opportunity_history h JOIN opportunities o ON o.opportunity_id = h.opportunity_id
                    ORDER BY h.opportunity_id, h.effective_at, h.seq`);
  const byOpp = new Map();
  for (const r of rows) {
    const cur = byOpp.get(r.opportunity_id) || { confirmedAt: null, value: 0, support: r.support_type, prev: null };
    if (r.stage === 'partner_confirmed' && cur.prev !== 'partner_confirmed') { cur.confirmedAt = r.effective_at; }
    if (r.stage === 'partner_confirmed') cur.value = r.confirmed_value_inr || 0;
    cur.prev = r.stage;
    byOpp.set(r.opportunity_id, cur);
  }
  return byOpp;
}

export function ensureCollectionSchedules() {
  const db = getDb();
  const evStart = eventStartDate();
  if (!evStart) return;
  const balanceDue = addDays(evStart, -7);
  const eps = confirmedEpisodes();
  for (const [oppId, ep] of eps) {
    if (!ep.confirmedAt || ep.support !== 'cash' || !ep.value) continue;
    const existing = all('SELECT * FROM collections WHERE opportunity_id = ?', oppId);
    const anyReceived = existing.some((c) => (c.amount_received || 0) > 0);
    const total = existing.reduce((s, c) => s + c.amount_due, 0);
    if (existing.length && (anyReceived || Math.round(total) === Math.round(ep.value))) continue;
    if (existing.length) db.prepare('DELETE FROM collections WHERE opportunity_id = ?').run(oppId); // value changed, nothing received yet -> re-plan
    const conf = ep.confirmedAt.slice(0, 10);
    const advDue = addDays(conf, 7);
    const ins = db.prepare('INSERT INTO collections (opportunity_id, milestone, amount_due, due_date, created_at, notes) VALUES (?,?,?,?,?,?)');
    if (advDue < balanceDue) {
      const adv = Math.round(ep.value * 0.5);
      ins.run(oppId, 'advance', adv, advDue, nowIso(), 'Planned invoice (50% advance). Not a receipt.');
      ins.run(oppId, 'balance', ep.value - adv, balanceDue, nowIso(), 'Planned invoice (50% balance, due T-7 days). Not a receipt.');
    } else {
      ins.run(oppId, 'full', ep.value, addDays(conf, 3) < evStart ? addDays(conf, 3) : evStart, nowIso(), 'Late deal: 100% invoiced upfront. Not a receipt.');
    }
  }
}

// Deterministic, clearly-flagged illustrative receipts so the demo can show collection analytics.
export function simulateReceipts() {
  const hash = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
  const rows = all('SELECT * FROM collections WHERE amount_received = 0 OR amount_received IS NULL');
  let n = 0;
  for (const c of rows) {
    const h = hash(`${c.opportunity_id}-${c.milestone}`) % 100;
    const payProb = c.milestone === 'balance' ? 70 : 88;
    if (h >= payProb) continue;
    const lag = (h % 9) - 2; // pays between 2 days early and 6 days late
    run('UPDATE collections SET amount_received = amount_due, received_date = ?, simulated = 1 WHERE id = ?', addDays(c.due_date, lag), c.id);
    n++;
  }
  audit('user', 'simulate_receipts', 'collections', '', { receipts_created: n });
  return n;
}

export function clearSimulated() {
  const r = run('UPDATE collections SET amount_received = 0, received_date = NULL, simulated = 0 WHERE simulated = 1');
  audit('user', 'clear_simulated_receipts', 'collections', '', { cleared: r.changes });
  return r.changes;
}
