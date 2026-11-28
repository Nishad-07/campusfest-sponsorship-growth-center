"""Builds the 3-slide strategy deck (HTML -> PDF via headless Edge/Chrome) from strategy/model.json.
Run:  python strategy/model.py && python strategy/build_slides.py
"""
import json, shutil, subprocess, html
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
m = json.loads((ROOT / "strategy" / "model.json").read_text(encoding="utf-8"))
B, S = m["scenarios"]["base"], m["scenarios"]["stretch"]
e = lambda x: html.escape(str(x)).replace("-&gt;", "→")
L = lambda v: f"₹{v/1e5:.1f}L"
pct = lambda v: f"{round(v*100)}%"

def funnel_rows(sc):
    out = []
    for r in sc["rows"]:
        out.append(f"<tr><td>{e(r['source'])}</td><td>{r['prospects']}</td><td>{r['conversations']:.0f} <i>{pct(r['conv_rate'])}</i></td>"
                   f"<td>{r['proposals']:.0f} <i>{pct(r['proposal_rate'])}</i></td><td>{r['deals']:.1f} <i>{pct(r['win_rate'])}</i></td>"
                   f"<td>{L(r['avg_deal_inr'])}</td><td>{L(r['signed_inr'])}</td><td><b>{L(r['collected_inr'])}</b></td></tr>")
    out.append(f"<tr class='tot'><td>Total</td><td>{sc['prospects']}</td><td></td><td></td><td>{sc['deals']}</td><td></td><td>{L(sc['signed_inr'])}</td><td>{L(sc['cash_collected_inr'])}</td></tr>")
    return "".join(out)

ideas = m["ideas"]
idea_rows = "".join(
    f"<tr><td class='rk'>{i['rank']}</td><td><b>{e(i['name'])}</b><div class='sm'>{e(i['concept'])}</div></td>"
    f"<td class='n'><b>{L(i['incremental_cash_inr'])}</b></td><td class='n'>{L(i['budget_inr'])}<div class='sm'>{i['effort_team_weeks']} team-wks</div></td>"
    f"<td class='n'>{pct(i['confidence'])}</td><td class='n'><b>{i['score']}</b></td><td class='sm'>{e(i['test'])}<br><b>KPIs:</b> {e(i['kpis'])}</td></tr>"
    for i in ideas)

critical = {
    1: ("Do brands accept an advance without slowing the deal?", "Terms push win rate down / sponsors stall at contract"),
    2: ("Did 2025 sponsors get value they can see?", "No recap data -> renewal becomes a cold pitch"),
    3: ("Intros per referrer and fit of the introduced brand", "Referral fatigue; low-fit intros clog closers"),
    4: ("Qualified form submissions per week", "Traffic without budget-holders"),
    5: ("Decision-maker meetings at ₹5L+ before T-8 wks", "Long enterprise cycles miss the festival"),
}
signal = {
    1: "Days signature → advance (target ≤7) on first 8 deals",
    2: "% of 2025 sponsors in conversation by week 2",
    3: "Intro → meeting inside 14 days (2025: 85%)",
    4: "Submission → meeting (2025: 76%)",
    5: "Meetings booked with title-tier shortlist",
}
s3_rows = "".join(
    f"<tr><td class='rk'>{i['rank']}</td><td><b>{e(i['name'])}</b><div class='sm'><b>Variable:</b> {e(critical[i['rank']][0])} <b>Risk:</b> {e(critical[i['rank']][1])}</div></td>"
    f"<td class='sm'>{e(signal[i['rank']])}</td><td class='sm g'>▲ {e(i['scale'])}</td><td class='sm w'>◆ {e(i['change'])}</td><td class='sm r'>■ {e(i['stop'])}</td></tr>"
    for i in ideas)

rejected = "".join(f"<li><b>{e(r['name'])}</b>: {e(r['why'])}</li>" for r in m["rejected"])
bl = m["baseline"]

CSS = """
@page { size: 13.333in 7.5in; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'Segoe UI', Inter, system-ui, sans-serif; color: #0b0b0b; }
.slide { width: 13.333in; height: 7.5in; padding: .34in .45in .3in; page-break-after: always; position: relative; overflow: hidden; background: #fcfcfb; }
.slide:last-child { page-break-after: auto; }
.kicker { font-size: 10.5pt; color: #1c5cab; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
h1 { font-size: 22pt; margin: 2px 0 2px; line-height: 1.12; }
.sub { font-size: 10.5pt; color: #52514e; margin-bottom: 8px; }
.cols { display: grid; gap: 12px; }
.box { background: #fff; border: 1px solid #e3e2dd; border-radius: 8px; padding: 8px 10px; }
.box h3 { font-size: 10pt; margin: 0 0 4px; color: #52514e; text-transform: uppercase; letter-spacing: .04em; }
.big { font-size: 26pt; font-weight: 800; line-height: 1; }
.big.s { color: #1c5cab; }
.lbl { font-size: 9pt; color: #52514e; }
table { border-collapse: collapse; width: 100%; font-size: 8.6pt; }
th { text-align: left; font-size: 7.6pt; text-transform: uppercase; color: #52514e; border-bottom: 1.5px solid #cfcdc6; padding: 3px 4px; }
td { border-bottom: 1px solid #ecebe7; padding: 3px 4px; vertical-align: top; }
td i { color: #77756f; font-style: normal; font-size: 7.6pt; }
tr.tot td { font-weight: 700; border-top: 1.5px solid #cfcdc6; }
.sm { font-size: 7.9pt; color: #2b2a28; line-height: 1.28; }
.n { text-align: right; white-space: nowrap; }
.rk { font-size: 14pt; font-weight: 800; color: #2a78d6; width: 22px; }
ul { margin: 2px 0; padding-left: 15px; font-size: 8.6pt; line-height: 1.32; }
.g { border-left: 3px solid #0ca30c; } .w { border-left: 3px solid #fab219; } .r { border-left: 3px solid #d03b3b; }
.foot { position: absolute; bottom: .14in; left: .45in; right: .45in; font-size: 7.4pt; color: #77756f; display: flex; justify-content: space-between; }
.name { position: absolute; top: .34in; right: .45in; text-align: right; font-size: 10pt; color: #52514e; }
.name b { font-size: 13pt; color: #0b0b0b; }
.s3 td { padding: 2px 4px; } .s3 .sm { font-size: 7.6pt; line-height: 1.22; } .s3 .rk { font-size: 12pt; }
.tight ul { font-size: 8.1pt; line-height: 1.25; }
.tag { display: inline-block; font-size: 7.4pt; padding: 1px 5px; border-radius: 4px; background: #e8f1fc; color: #1c5cab; font-weight: 700; }
"""

slide1 = f"""
<section class="slide">
  <div class="name"><b>Shivraj</b><br>Growth APM Assignment · Challenge B</div>
  <div class="kicker">1 · How high can we aim?</div>
  <h1>Bank {L(B['cash_collected_inr'])} in sponsorship cash before the festival; stretch to {L(S['cash_collected_inr'])}</h1>
  <div class="sub">CampusFest 2026 in <b>Bengaluru</b>: {e(m['city']['why'])} Measured as <b>cash received</b>, not "confirmed value".</div>
  <div class="cols" style="grid-template-columns: 2.05fr 1fr;">
    <div>
      <div class="cols" style="grid-template-columns: 1fr 1fr 1fr; margin-bottom:8px">
        <div class="box"><div class="lbl">Base case (realistic)</div><div class="big">{L(B['cash_collected_inr'])}</div><div class="lbl">{B['deals']} deals · {L(B['signed_inr'])} signed · {pct(B['collection_rate'])} collected pre-fest</div></div>
        <div class="box"><div class="lbl">Stretch (ambitious)</div><div class="big s">{L(S['cash_collected_inr'])}</div><div class="lbl">{S['deals']} deals · {L(S['signed_inr'])} signed · {pct(S['collection_rate'])} collected · {S['multiple_of_2025_cash_signed']}x 2025</div></div>
        <div class="box"><div class="lbl">2025 evidence (dataset)</div><div class="big" style="font-size:20pt">{L(bl['signed_cash_inr'])}</div><div class="lbl">cash-type value, {bl['deals']} deals ({L(bl['in_kind_inr'])} in-kind). <b>Receipts: unknown.</b></div></div>
      </div>
      <div class="box"><h3>Funnel model: prospects → conversations → proposals → signed → cash (base case)</h3>
        <table><thead><tr><th>Source</th><th>Prospects</th><th>Conversations</th><th>Proposals</th><th>Signed</th><th>Avg deal</th><th>Signed value</th><th>Cash collected</th></tr></thead><tbody>{funnel_rows(B)}</tbody></table>
        <div class="sm" style="margin-top:4px">Stretch uses the same structure with more prospects and rates closer to 2025 actuals: {', '.join(f"{r['source'].split(' (')[0]} {r['deals']:.0f} deals" for r in S['rows'])}. Cash = signed × cash share × collection rate.</div>
      </div>
    </div>
    <div class="cols" style="grid-template-columns: 1fr; gap:8px">
      <div class="box"><h3>Why believe the number</h3><ul>
        <li>2025 data (deduplicated, latest-version): warm intros + creator referrals turned <b>27 brands → 17 deals</b>; inbound form <b>17 → 7</b>; cold email/LinkedIn/revival <b>148 brands → 0 deals</b> (0 of 7 closed).</li>
        <li>Base rates are <b>~40% haircuts</b> of those warm rates to allow for 2-3x volume; cold is kept at a 20% win rate.</li>
        <li>Deal sizes anchored on the 2025 average of ₹0.93L (cash deals ₹1.0L). Only the title tier (₹6L) is a pure assumption, and it is just ₹3.7L of the base.</li>
        <li>Timeline: median <b>10 days</b> from opportunity to signature in 2025, so the last new deals close at T-2 weeks.</li>
      </ul></div>
      <div class="box"><h3>Who we target and why they buy</h3><ul>
        <li><b>Motivations:</b> Gen-Z trial and sampling (F&amp;B, personal care), app installs (mobility), student leads and employer brand (edtech), content reach (media).</li>
        <li><b>Selection criteria:</b> audience fit, ≥₹50K budget, a <b>warm path</b>, a named decision maker, and the ability to pay a 50% advance.</li>
        <li><b>Capacity:</b> 3 closers × ~20 live deals with a 10-day cycle gives ~60 deals in 12 weeks, so the stretch fits.</li>
      </ul></div>
    </div>
  </div>
  <div class="box" style="margin-top:10px"><h3>Timeline and collectible cash (12-week runway, festival = T-0)</h3>
    <table><thead><tr><th>Window</th><th>What closes</th><th>Cash logic</th><th class="n">Base cash banked by end of window</th></tr></thead><tbody>
    <tr><td>T-12 → T-8 wks</td><td>Renewals (fastest: known contacts) + first referral deals</td><td>50% advance within 7 days of signing</td><td class="n">~₹6L</td></tr>
    <tr><td>T-8 → T-4 wks</td><td>Referral and inbound volume; title go/no-go at T-8</td><td>Advances on new deals; early-pay 3% discount for 100% upfront</td><td class="n">~₹15L</td></tr>
    <tr><td>T-4 → T-1 wk</td><td>Last deals (T-2 cutoff unless paid upfront); balances due at T-7 days</td><td>Balances chased daily from the ledger; activation held until the advance lands</td><td class="n">₹26.8L (85% of ₹31.6L cash signed)</td></tr>
    </tbody></table><div class="sm" style="margin-top:3px">Not collectible before the festival: in-kind value (~9% of signed) and an expected ~15% of cash invoices that slip past T-0 (assumption; 2025 has no receipt data to calibrate it).</div></div>
  <div class="foot"><span>Evidence = Sponsor Dataset (CampusFest 2025, synthetic): 180 brands, 950 unique interactions, 58 opportunities. Assumptions are marked as such in README §4.</span><span>1 / 3</span></div>
</section>"""

slide2 = f"""
<section class="slide">
  <div class="kicker">2 · Where will we place our bets?</div>
  <h1>Double down on cash terms, renewals and warm referrals. Stop mass cold outreach.</h1>
  <div class="sub">Ranked by <b>risk-adjusted cash per team-week</b> = incremental pre-fest cash (₹L) × confidence ÷ effort. Team time is the scarcest resource; total budget {L(sum(i['budget_inr'] for i in ideas))}.</div>
  <div class="box"><table><thead><tr><th>#</th><th>Idea and why it works</th><th class="n">Δ cash</th><th class="n">Budget / effort</th><th class="n">Conf.</th><th class="n">Score</th><th>How we test it · KPIs</th></tr></thead><tbody>{idea_rows}</tbody></table>
    <div class="sm" style="margin-top:4px">Contributions add up to the base: ideas 2–5 at a 70% no-terms collection rate + idea 1 = the lift to 85% ({L(m['base_bridge']['cash_terms_lift_inr'])}) + targeted cold {L(m['base_bridge']['cold_residual_inr'])} = {L(B['cash_collected_inr'])}.</div></div>
  <div class="cols" style="grid-template-columns: 1fr 1fr 1fr; margin-top:8px">
    <div class="box"><h3>Double down</h3><ul><li><b>#1 terms</b> is cheap and multiplies every other deal. Do it from day 1.</li><li><b>#2 renewals + #3 referrals</b> are the only channels with 2025 proof (94–100% opp→win). Give them 3 of 5 people.</li></ul></div>
    <div class="box"><h3>Deprioritise / reject</h3><ul>{rejected}</ul></div>
    <div class="box"><h3>Dependencies, overlap, risks</h3><ul>
      <li>#2 needs a 2025 recap; #4 needs the ROI kit, which also feeds #2 and #5. Build it in week 1.</li>
      <li>Overlap: a renewing brand can also be referred. Brands are deduplicated by ID and credited to the first source.</li>
      <li>#5 (title) is an <b>option bet</b>, capped at 4 team-weeks with a go/no-go at T-8 weeks.</li>
      <li>Timeline: T-12→T-10 setup, T-10→T-4 volume, T-4→T-1 close and collect.</li></ul></div>
  </div>
  <div class="foot"><span>{e(m['team'])}</span><span>2 / 3</span></div>
</section>"""

slide3 = f"""
<section class="slide">
  <div class="kicker">3 · How will we know what's working?</div>
  <h1>Leading indicators with explicit scale / change / stop thresholds, reviewed every week</h1>
  <div class="sub">Lagging metric: cash received. Leading metrics: advances inside 7 days, intro yield, meetings, and days-in-stage. The same thresholds run live in the Growth Center.</div>
  <div class="box"><table class="s3"><colgroup><col style="width:3%"><col style="width:27%"><col style="width:14%"><col style="width:19%"><col style="width:19%"><col style="width:18%"></colgroup><thead><tr><th>#</th><th>Idea · critical variable · biggest risk</th><th>Early signal</th><th>Scale</th><th>Change</th><th>Stop</th></tr></thead><tbody>{s3_rows}</tbody></table></div>
  <div class="cols tight" style="grid-template-columns: 1.1fr 1fr 1fr; margin-top:6px">
    <div class="box"><h3>Rules already applied to 2025 data</h3><ul>
      <li><b>Brand Discovery Email → STOP:</b> 224 touches, 6.3% positive responses (under 8%), 7 opt-outs, 0 deals.</li>
      <li><b>LinkedIn / Revival → CHANGE:</b> 12 and 10 opps, 0 signed, ₹14.4L stuck open, and every open deal stalled more than 10 days.</li>
      <li><b>Warm intros, creators, inbound → SCALE:</b> 89–100% win rate, ≥7 deals each.</li>
      <li>Goal gap: 24/28 partnerships. 18 qualified brands never got an opportunity, the cheapest place to find the missing 4.</li></ul></div>
    <div class="box"><h3>Dashboard: decide in the weekly review</h3><ul>
      <li>As-of time travel (no leakage), funnel, targets vs actuals, cash vs signed value.</li>
      <li>Campaign health badges compute these thresholds live. Stalled-deal and overdue-invoice lists come with owners.</li>
      <li>Every insight has a one-click <b>“+ Task”</b>. Stage, budget and receipt edits recompute everything.</li></ul></div>
    <div class="box"><h3>AI analyst: investigate and act</h3><ul>
      <li>Calls live tools (metrics, read-only SQL, calculator) and shows which data it used.</li>
      <li>Separates evidence from assumptions and says plainly when the data can't answer (e.g. ROI with no spend, cash with no receipts).</li>
      <li>Proposes tasks and updates; <b>nothing is written until you click Confirm</b>.</li></ul></div>
  </div>
  <div class="foot"><span>Adapt before it's too late: every threshold has a date. Decisions are due by T-8 weeks (title), week 2 (renewals) and after 10 closed deals (terms, referrals).</span><span>3 / 3</span></div>
</section>"""

doc = f"<!doctype html><html><head><meta charset='utf-8'><title>Sponsorship Growth Strategy - Shivraj</title><style>{CSS}</style></head><body>{slide1}{slide2}{slide3}</body></html>"
out_html = ROOT / "submission" / "slides.html"
out_html.parent.mkdir(exist_ok=True)
out_html.write_text(doc, encoding="utf-8")

pdf = ROOT / "submission" / "Shivraj_RISA_Growth_APM_Sponsorship_Strategy.pdf"
browser = next((p for p in [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe", r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                            r"C:\Program Files\Google\Chrome\Application\chrome.exe", shutil.which("chromium"), shutil.which("google-chrome")] if p and Path(p).exists()), None)
if browser:
    subprocess.run([browser, "--headless=new", "--disable-gpu", "--no-pdf-header-footer", f"--print-to-pdf={pdf}", out_html.as_uri()], check=True, timeout=120)
    print("wrote", pdf)
else:
    print("No Edge/Chrome found; open", out_html, "and print to PDF (landscape, no margins).")
