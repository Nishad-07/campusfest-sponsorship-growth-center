"""Target model for Challenge B (sponsorship cash collected before the festival).

Single source of truth for the numbers on the slides, in the README and on the app's Strategy page.
Run:  python strategy/model.py   ->  writes strategy/model.json

Evidence comes from the 2025 sponsor dataset (CampusFest 2025, de-duplicated, latest-version logic).
Every rate below says whether it is EVIDENCE (observed in the data) or an ASSUMPTION (haircut / judgement).
"""
import json
from pathlib import Path

L = 100_000  # one lakh

# ---- 2025 baseline (computed from the dataset; see README section 3) ----
BASELINE = {
    "deals": 24, "signed_inr": 2_240_000, "signed_cash_inr": 2_000_000, "in_kind_inr": 240_000,
    "qualified_brands": 60, "prospect_brands": 180, "opportunities": 58,
    "avg_cash_deal_inr": 100_000, "avg_deal_inr": 93_333, "median_days_to_close": 10,
    "warm": {"brands": 27, "conversations": 23, "opps": 18, "signed": 17, "win_rate_closed": 17 / 18},
    "inbound": {"brands": 17, "conversations": 13, "opps": 7, "signed": 7},
    "cold": {"brands_reached": 148, "conversations": 24, "opps": 33, "signed": 0, "closed": 7, "open": 26},
    "cash_share_by_value": 2_000_000 / 2_240_000,
}

NO_TERMS_COLLECTION = 0.70  # assumption: pre-festival collection without milestone terms

SOURCES = {
    "Renewals & upsell (2025 sponsors)": {
        "base": dict(prospects=24, conv=0.85, prop=0.90, win=0.55, avg=1.05 * L, cash=0.90),
        "stretch": dict(prospects=24, conv=0.90, prop=0.95, win=0.70, avg=1.15 * L, cash=0.92),
        "evidence": "24 brands confirmed in 2025 (evidence); renewal win 55-70% and +5-15% price are assumptions.",
        "idea": 2,
    },
    "Warm referral engine (alumni, partners, creators)": {
        "base": dict(prospects=60, conv=0.70, prop=0.65, win=0.55, avg=0.85 * L, cash=0.90),
        "stretch": dict(prospects=80, conv=0.75, prop=0.70, win=0.62, avg=0.90 * L, cash=0.92),
        "evidence": "2025 warm intros + creator referrals: 27 brands -> 23 conversations (85%) -> 18 opps -> 17 signed (94% of opps). Rates haircut ~40% for 2-3x volume.",
        "idea": 3,
    },
    "Inbound partner form + ROI proof kit": {
        "base": dict(prospects=30, conv=0.70, prop=0.55, win=0.55, avg=0.90 * L, cash=0.85),
        "stretch": dict(prospects=45, conv=0.72, prop=0.60, win=0.60, avg=0.95 * L, cash=0.90),
        "evidence": "2025 inbound form: 17 brands -> 13 conversations (76%) -> 7 opps -> 7 signed (100%). Small sample; haircut applied.",
        "idea": 5,
    },
    "Title / anchor tier (tiered packages)": {
        "base": dict(prospects=10, conv=0.40, prop=0.60, win=0.30, avg=6.0 * L, cash=1.00),
        "stretch": dict(prospects=12, conv=0.50, prop=0.67, win=0.40, avg=7.0 * L, cash=1.00),
        "evidence": "ASSUMPTION: no 2025 deal above ₹2L (largest: ₹2L). Option bet with capped effort.",
        "idea": 4,
    },
    "Targeted cold outreach (decision makers only)": {
        "base": dict(prospects=120, conv=0.15, prop=0.60, win=0.20, avg=0.70 * L, cash=0.90),
        "stretch": dict(prospects=150, conv=0.18, prop=0.65, win=0.25, avg=0.75 * L, cash=0.90),
        "evidence": "2025 cold email/LinkedIn/revival: 148 brands -> 24 conversations (16%) -> 33 opps -> 0 of 7 closed won. Win 20-25% is an assumption.",
        "idea": None,
    },
}
COLLECTION = {"base": 0.85, "stretch": 0.92}


def scenario(key):
    rows, tot = [], dict(prospects=0, deals=0.0, signed=0.0, cash_signed=0.0, collected=0.0)
    for name, s in SOURCES.items():
        p = s[key]
        conv = p["prospects"] * p["conv"]
        props = conv * p["prop"]
        deals = props * p["win"]
        signed = deals * p["avg"]
        cash_signed = signed * p["cash"]
        collected = cash_signed * COLLECTION[key]
        rows.append({
            "source": name, "prospects": p["prospects"], "conv_rate": p["conv"], "conversations": round(conv, 1),
            "proposal_rate": p["prop"], "proposals": round(props, 1), "win_rate": p["win"], "deals": round(deals, 1),
            "avg_deal_inr": round(p["avg"]), "signed_inr": round(signed), "cash_share": p["cash"],
            "cash_signed_inr": round(cash_signed), "collected_inr": round(collected), "evidence": s["evidence"], "idea": s["idea"],
        })
        tot["prospects"] += p["prospects"]; tot["deals"] += deals; tot["signed"] += signed
        tot["cash_signed"] += cash_signed; tot["collected"] += collected
    return {
        "label": {"base": "Base case (realistic)", "stretch": "Stretch target (ambitious)"}[key],
        "rows": rows, "prospects": tot["prospects"], "deals": round(tot["deals"]), "signed_inr": round(tot["signed"]),
        "cash_signed_inr": round(tot["cash_signed"]), "collection_rate": COLLECTION[key],
        "cash_collected_inr": round(tot["collected"], -4),
        "multiple_of_2025_cash_signed": round(tot["collected"] / BASELINE["signed_cash_inr"], 2),
    }


base, stretch = scenario("base"), scenario("stretch")

# ---- incremental contribution of each idea to the BASE target ----
# Source ideas are valued at the no-terms collection rate; idea 1 (cash-first terms) gets the lift to 85%.
by_idea = {}
for r in base["rows"]:
    if r["idea"]:
        by_idea[r["idea"]] = r["cash_signed_inr"] * NO_TERMS_COLLECTION
cash_terms_lift = base["cash_signed_inr"] * (COLLECTION["base"] - NO_TERMS_COLLECTION)
cold_residual = next(r for r in base["rows"] if r["idea"] is None)["cash_signed_inr"] * NO_TERMS_COLLECTION

IDEAS = [
    dict(id=1, name="Cash-first deal terms + collections desk",
         concept="50% advance within 7 days of signing, balance by festival T-7; 3% early-pay discount for 100% upfront; one owner chases every invoice from the ledger. Turns signed value into banked cash - the actual target.",
         incremental=cash_terms_lift, budget=0.5 * L, effort=2, confidence=0.80,
         test="Pilot on the first 8 signatures: compare days-to-advance and win rate vs 2025 cycle (10 days).",
         kpis="% of signed cash with advance in 7 days; days signature->advance; overdue ₹; win rate change",
         scale="≥80% advances in 7 days and win rate within 10pp of benchmark -> make it standard for all tiers",
         change="60-80% -> add UPI/card links, raise early-pay discount to 5%, escalate via deal owner",
         stop="<60% after 10 deals, or win rate drops >15pp -> relax to 30% advance for deals <₹50K"),
    dict(id=2, name="Renewal & upsell desk for 2025 sponsors",
         concept="24 brands already paid attention once; a recap report (reach, activations, footfall) plus a first-refusal window before public sales, priced +5-15%.",
         incremental=by_idea[2], budget=0.4 * L, effort=3, confidence=0.70,
         test="Week 1-2: recap calls with all 24; measure meeting acceptance and verbal renewal intent.",
         kpis="% of 2025 sponsors in conversation by week 2; renewal rate; avg renewal value vs 2025",
         scale="≥60% in conversation by week 2 -> push upsell tiers and multi-year offers",
         change="30-60% -> lead with category exclusivity / attendee data, involve faculty or alumni sponsor",
         stop="<30% by week 3 -> move hours to referrals; keep renewals as nurture"),
    dict(id=3, name="Warm referral engine (alumni, partners, creators)",
         concept="Industrialise the only channel that won in 2025: a referrer list of alumni in brand roles, 2025 sponsors and creators, a 5% referral bounty on collected cash, and a 2-line intro template.",
         incremental=by_idea[3], budget=0.8 * L, effort=5, confidence=0.65,
         test="Recruit 20 referrers in week 1; track intros per referrer and intro->meeting in 14 days.",
         kpis="intros per referrer; intro->conversation %; win rate; days to close",
         scale="≥2 intros/referrer and ≥60% win rate -> recruit 20 more referrers, add a second closer",
         change="<1 intro per 3 referrers -> raise bounty to 8%, give referrers a target brand list",
         stop="win rate <30% after 10 closed deals -> intros are low-fit; tighten ICP before more volume"),
    dict(id=5, name="Inbound magnet: partner form + ROI proof kit",
         concept="Landing page with sponsor case studies, audience data and the 3 activation stories; LinkedIn posts from organisers; form routes to a closer in 24h.",
         incremental=by_idea[5], budget=0.5 * L, effort=3, confidence=0.55,
         test="Launch page + 6 posts in 2 weeks; measure qualified submissions per week.",
         kpis="form submissions/week; submission->conversation % (2025: 76%); response time",
         scale="≥5 qualified submissions/week -> boost posts with paid LinkedIn (₹25K)",
         change="2-5/week -> change the offer (smaller entry tier, sampling packages)",
         stop="<2/week after 3 weeks -> stop content spend, keep the form passive"),
    dict(id=4, name="Tiered packages + title/anchor sponsor hunt",
         concept="Gold/silver/bronze tiers plus one title slot (₹5-8L) pitched to 10-12 large Bengaluru consumer, mobility and edtech brands through warm paths.",
         incremental=base["rows"][3]["cash_signed_inr"] * NO_TERMS_COLLECTION, budget=0.6 * L, effort=4, confidence=0.35,
         test="Build shortlist of 12; book 4 decision-maker meetings by T-8 weeks.",
         kpis="title-tier meetings held; proposals at ≥₹5L; tier mix of signed deals",
         scale="≥1 verbal yes by T-6 weeks -> assign a dedicated closer + faculty sponsor",
         change="meetings but no yes -> split title into 2 co-presenting slots at ₹3L",
         stop="<3 meetings by T-8 weeks -> drop title hunt, keep tiers for upsell only"),
]
for i in IDEAS:
    i["incremental_cash_inr"] = round(i.pop("incremental"), -3)
    i["budget_inr"] = round(i.pop("budget"))
    i["effort_team_weeks"] = i.pop("effort")
    # prioritisation score: risk-adjusted ₹ lakh per team-week
    i["score"] = round(i["incremental_cash_inr"] / L * i["confidence"] / i["effort_team_weeks"], 2)
IDEAS.sort(key=lambda x: -x["score"])
for rank, i in enumerate(IDEAS, 1):
    i["rank"] = rank

model = {
    "title": "CampusFest 2026 sponsorship growth plan - maximise cash collected before the festival",
    "author": "Shivraj",
    "city": {"name": "Bengaluru", "why": "densest pool of consumer-tech, D2C, mobility and edtech brands - the same industries that sponsored in 2025 - and India's largest startup-funding base, so brand marketing budgets and alumni in brand roles are close by."},
    "baseline": BASELINE,
    "scenarios": {"base": base, "stretch": stretch},
    "base_bridge": {
        "no_terms_collection_rate": NO_TERMS_COLLECTION,
        "cash_terms_lift_inr": round(cash_terms_lift, -3),
        "cold_residual_inr": round(cold_residual, -3),
    },
    "ideas": IDEAS,
    "framework": "Score = incremental pre-festival cash (₹L) x confidence / effort (team-weeks): risk-adjusted cash per unit of the scarcest resource, team time. Confidence is higher where 2025 data shows the channel converting. Ideas 2-5 compound with idea 1 (terms apply to every deal), so contributions are counted once: sources at a 70% no-terms collection rate, idea 1 = the lift to 85%.",
    "rejected": [
        {"name": "Mass cold email blasts", "why": "2025: 224 touches, 6.3% positive-response rate, 7 opt-outs, 0 signed deals. Kept only as targeted decision-maker outreach."},
        {"name": "Past-conversation revival", "why": "10 opportunities, 0 signed, 8 left open at the end. Revive only brands with a named warm path."},
        {"name": "Chasing in-kind deals", "why": "₹2.4L of 2025 value was in-kind and adds no cash; accept in-kind only when it replaces a budgeted cost."},
        {"name": "Commission-based sponsorship agencies", "why": "15-20% commission plus slower cash (agency collects first); worse than the 5% referral bounty."},
    ],
    "team": "5 people: 3 closers (renewals, referrals, inbound/title), 1 collections + ops owner, 1 content/referrer manager. Capacity ~20 live deals per closer, ~10-day cycle.",
    "timeline": "T-12 to T-10 wks: renewals + referrer recruitment + terms; T-10 to T-4: referral/inbound volume, title hunt (stop/go at T-8); T-4 to T-1: close, collect balances; no new deals counted after T-2 unless paid upfront.",
}

out = Path(__file__).with_name("model.json")
out.write_text(json.dumps(model, indent=2, ensure_ascii=False), encoding="utf-8")
if __name__ == "__main__":
    for k in ("base", "stretch"):
        s = model["scenarios"][k]
        print(k, "deals", s["deals"], "signed", s["signed_inr"], "cash signed", s["cash_signed_inr"], "collected", s["cash_collected_inr"], "x2025", s["multiple_of_2025_cash_signed"])
        for r in s["rows"]:
            print("   ", r["source"][:40].ljust(40), r["deals"], r["signed_inr"], r["collected_inr"])
    print("bridge", model["base_bridge"])
    tot = 0
    for i in IDEAS:
        tot += i["incremental_cash_inr"]
        print(i["rank"], i["name"][:45].ljust(45), i["incremental_cash_inr"], i["confidence"], i["effort_team_weeks"], i["score"])
    print("ideas total", tot, "+ cold", round(cold_residual, -3), "=", tot + round(cold_residual, -3), "vs base", base["cash_collected_inr"])
