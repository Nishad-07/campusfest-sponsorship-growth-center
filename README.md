# CampusFest Sponsorship Growth Center
**RISA Growth APM Assignment · Challenge B: Sponsorship Growth (maximise sponsorship cash collected before the festival)**

Author: **Shivraj**

| Deliverable | Where |
|---|---|
| 1. Three-slide strategy PDF | [`submission/Shivraj_RISA_Growth_APM_Sponsorship_Strategy.pdf`](submission/Shivraj_RISA_Growth_APM_Sponsorship_Strategy.pdf) (source: [`submission/slides.html`](submission/slides.html)) |
| 2. Working product: analytics dashboard, campaign management tool, embedded AI chatbot | **Live:** <https://campusfest-sponsorship-growth-center.onrender.com> (free Render instance: the first load after idle takes ~30–60 s). Code: this repo; run locally with `npm start` (see §1) |
| 3. README: research, assumptions, calculations, sources, framework, setup, tools, limitations | This file |

The numbers in the slides, this README and the app's **Strategy** page all come from one script, [`strategy/model.py`](strategy/model.py), which writes `strategy/model.json`. They cannot drift apart.

---

## 1. Setup

### 1.1 Run locally (about 2 minutes)
Requirements: **Node.js ≥ 22.13** (it uses the built-in `node:sqlite`; no native build step). Python 3 is only needed to rebuild the slides.

```powershell
npm install
copy .env.example .env      # then paste a free Gemini key into GEMINI_API_KEY
npm start                   # http://localhost:3000
```

On first start the app imports `data/Sponsor Dataset.xlsx` (the original, unmodified dataset) into `data/app.db`.

### 1.2 AI key
* **Gemini (default, free):** create a key at <https://aistudio.google.com/apikey> and set `GEMINI_API_KEY`. The default model is `gemini-2.5-flash`; override it with `GEMINI_MODEL`. Backup models used when the free tier rate-limits: `GEMINI_FALLBACK_MODELS` (default `gemini-flash-lite-latest,gemini-3.5-flash-lite`).
* **Claude (optional):** set `ANTHROPIC_API_KEY` (and optionally `ANTHROPIC_MODEL`, `AI_PROVIDER=anthropic`).
* **No key:** the chatbot runs in a clearly labelled *offline analyst* mode. It still answers common questions from live data, but it does not do open-ended reasoning.

### 1.3 Deploy for an accessible link
Any Node host works. The repo includes a **Render** blueprint ([`render.yaml`](render.yaml), free web service):

1. Push this folder to a GitHub repo.
2. In Render, choose *New → Blueprint* and pick the repo. Render reads `render.yaml` (build `npm install`, start `npm start`, Node 24, health check `/api/meta`).
3. Paste your `GEMINI_API_KEY` when Render prompts for it.
4. Optional: attach a persistent disk and set `DATA_DIR=/var/data` so edits survive redeploys. On the free tier the SQLite file resets when the service restarts, and the app re-seeds from the original dataset.

Vercel's serverless functions have no writable persistent disk, so they are not a good fit for the SQLite store.

### 1.4 Tests and rebuilding the artefacts
```powershell
npm test                          # 8 regression tests against dataset ground truth
python strategy/model.py          # recompute the target model -> strategy/model.json
python strategy/build_slides.py   # rebuild slides.html and the PDF (uses headless Edge/Chrome)
```

---

## 2. City choice: Bengaluru
* **Sponsor supply.** Bengaluru drew about $4.6B of startup funding in 2025 (close to 45% of India's total) and has 2,000+ funded startups ([Inc42](https://inc42.com/lists/list-of-ecommerce-d2c-startups-in-bengaluru/)). It also has 342 D2C funding deals between 2015 and Q1 2026, second only to Delhi NCR ([Inc42 D2C report coverage](https://inc42.com/buzz/delhi-ncr-emerges-as-indias-top-d2c-hub/)). Those are exactly the industries that sponsored in 2025: food & beverage, consumer products, mobility, education and media.
* **Warm paths.** A dense alumni base in brand, marketing and partnership roles is what powers the referral engine (idea #3), the only channel class that converted in 2025.
* **Trade-off vs Mumbai.** Mumbai has bigger FMCG and media budgets and older college-fest relationships (Mood Indigo has reported over ₹1 crore of corporate sponsorship, per [DNA India](https://www.dnaindia.com/mumbai/report-corporates-get-into-the-mood-i-1141506)). Those budgets tend to be agency-led, with longer cycles. A 12-week, cash-first plan favours Bengaluru's faster-deciding founder-led brands.

---

## 3. Data: sources, handling and the 2025 baseline

### 3.1 Sources
| Source | Used for | Type |
|---|---|---|
| `Sponsor Dataset.xlsx` (provided; 12 sheets, fictional CampusFest 2025, 15 Jan – 20 Apr 2025) | Every baseline rate, the dashboard, the chatbot | **Sourced fact** (synthetic) |
| `Attendee Dataset.xlsx` (provided) | Not loaded. Only referenced through the 3 sponsor activations | n/a |
| Inc42 Bengaluru startup / D2C funding coverage (links above) | City choice | External research |
| DNA India coverage of Mood Indigo sponsorship (link above) | Sense-check that ₹50L+ is plausible for a major Indian college fest | External research (dated) |
| GroupM ESP *Sporting Nation* 2024: India sports sponsorship about ₹16,633 crore ([storyboard18](https://www.storyboard18.com/brand-marketing/indias-sports-industry-hits-rs-16633-crore-in-2024-driven-by-sponsorship-endorsements-groupm-esp-61051.htm)) | Context: brands budget heavily for youth and experiential sponsorship | External research |
| Collection rates, renewal rates, title-tier odds, haircuts | Target model | **Assumption** (marked in §4) |

### 3.2 Data-handling rules (from the dataset's own "Read me", enforced in code)
* **De-duplication.** Rows that repeat the same stable ID with an identical payload are import retries, so only one copy is kept. Removed: 3 interactions, 1 qualification row and 2 opportunity-history rows (953→950, 434→433, 230→228). The same ID with a *different* payload is reported as a conflict on the Data page.
* **Full-state histories.** Qualification and opportunity stage use the **latest version ≤ the as-of date (end of day, IST)**. Versions are never summed.
* **No leakage.** Every metric is computed for a chosen as-of date. Interactions, stage versions, targets and receipts after that date are invisible. Example: *Cobalt Learning* counts as confirmed on 1 March but is *withdrawn* by 20 March.
* **Separate populations.** Outreach attempts, contacts, brands, qualified brands and confirmed partnerships are never added together as one population. A positive reply is not qualification, and qualification is not a deal.
* **Confirmed value ≠ cash.** `confirmed_value_inr` is a reported value, not a bank receipt. The source has **no receipts, budgets or spend**, so the app adds a collections ledger and campaign plans to hold them.
* **Targets are versioned.** The *Sponsor launch plan* (40 qualified / 20 partnerships) applies until 15 Mar 2025 09:00. After that, the *Sponsor revised plan* applies (55 / 28).

### 3.3 2025 baseline (as of 20 Apr 2025, all reproduced by `npm test`)
| Metric | Value |
|---|---|
| Prospect brands / reached / responded / conversations (meeting held) | 180 / 180 / 109 / 60 |
| Qualified brands (latest status) | **60** vs goal 55 (109%) |
| Opportunities / reached proposal / confirmed | 58 / 46 / **24** vs goal 28 (85.7%) |
| Confirmed value | **₹22.4L** (₹20.0L cash-type across 20 deals, ₹2.4L in-kind across 4) |
| Average confirmed deal / average cash deal | ₹93,333 / ₹1,00,000 |
| Median days from opportunity creation to confirmation | 10 |
| Open at the end (never closed) | 26 opportunities, ₹14.4L proposed, all stalled for more than 10 days |
| Cash collected | **Unknown**: the source has no receipts |

**By campaign** (signed = latest stage `partner_confirmed`; win rate = signed ÷ closed):

| Campaign | Channel | Root touches | Positive-response rate* | Conversations | Opps | Signed | Signed value | Win rate | Call |
|---|---|---|---|---|---|---|---|---|---|
| Warm Partner Introductions | introduction | 9 | 100% | 8 | 9 | 8 | ₹7.85L | 88.9% (n=9) | **Scale** |
| Creator Network Referrals | introduction | 21 | 90.5% | 15 | 9 | 9 | ₹7.85L | 100% (n=9) | **Scale** |
| Partner Interest Form | web_inbound | 18 | 83.3% | 13 | 7 | 7 | ₹6.70L | 100% (n=7) | **Scale** |
| Brand Discovery Email | email | 224 | 6.3% | 7 | 11 | 0 | ₹0 | 0% (n=2) | **Stop / rework** (7 opt-outs) |
| Brand Leader LinkedIn | linkedin | 54 | 25.9% | 10 | 12 | 0 | ₹0 | 0% (n=3) | **Change** |
| Past Conversation Revival | email | 44 | 18.2% | 7 | 10 | 0 | ₹0 | 0% (n=2) | **Change** |

\*Share of root touches whose attempt produced a positive reply or a booked meeting.

**Core insight.** Warm and inbound channels (44 brands) produced **all 24 deals**. Cold channels (148 brands, 322 touches) produced **0 deals** and ₹14.4L of stuck pipeline. One owner (Kabir Shah) holds 126 of 180 brands, 58 of them dormant, almost all worked through cold channels. The binding constraint is *where team time goes*, not lead volume.

---

## 4. Target model (Slide 1)
**Target: ₹26.8L cash collected before the festival (base). Stretch: ₹56.1L.**

### 4.1 Formula
For each source:

1. `deals = prospects × conversation rate × proposal rate × win rate`
2. `signed ₹ = deals × average deal`
3. `cash signed = signed ₹ × cash share`
4. **`collected = cash signed × collection rate before T-0`**

### 4.2 Assumptions, labelled
| Source | Base (prospects · conv · proposal · win · avg deal · cash share) | Evidence vs assumption |
|---|---|---|
| Renewals & upsell (2025 sponsors) | 24 · 85% · 90% · 55% · ₹1.05L · 90% | 24 brands confirmed in 2025 (**evidence**). Renewal win rate and a +5% price are **assumptions** |
| Warm referral engine | 60 · 70% · 65% · 55% · ₹0.85L · 90% | 2025 warm: 27 brands → 23 conversations (85%) → 18 opps → 17 signed (94% of opps) (**evidence**). Rates haircut ~40% for 2-3x the volume (**assumption**) |
| Inbound form + ROI kit | 30 · 70% · 55% · 55% · ₹0.90L · 85% | 2025 inbound: 17 → 13 (76%) → 7 opps → 7 signed (**evidence**, small n). Haircut (**assumption**) |
| Title / anchor tier | 10 · 40% · 60% · 30% · ₹6.0L · 100% | **Assumption.** No 2025 deal exceeded ₹2L |
| Targeted cold outreach | 120 · 15% · 60% · 20% · ₹0.70L · 90% | 2025 cold: 148 → 24 conversations (16%) (**evidence**). 0 of 7 closed won, so a 20% win rate is an **assumption** |
| Collection before T-0 | 85% base / 92% stretch / 70% without cash-first terms | **Assumption.** No receipt data exists to calibrate it |

### 4.3 Base case calculation
| Source | Conversations | Proposals | Deals | Signed | Cash signed | Collected (×0.85) |
|---|---|---|---|---|---|---|
| Renewals | 24×0.85 = 20.4 | ×0.90 = 18.4 | ×0.55 = **10.1** | ×₹1.05L = ₹10.60L | ×0.90 = ₹9.54L | **₹8.11L** |
| Warm referrals | 60×0.70 = 42.0 | ×0.65 = 27.3 | ×0.55 = **15.0** | ×₹0.85L = ₹12.76L | ₹11.49L | **₹9.76L** |
| Inbound | 30×0.70 = 21.0 | ×0.55 = 11.6 | ×0.55 = **6.4** | ×₹0.90L = ₹5.72L | ×0.85 = ₹4.86L | **₹4.13L** |
| Title tier | 10×0.40 = 4.0 | ×0.60 = 2.4 | ×0.30 = **0.7** | ×₹6.0L = ₹4.32L | ₹4.32L | **₹3.67L** |
| Targeted cold | 120×0.15 = 18.0 | ×0.60 = 10.8 | ×0.20 = **2.2** | ×₹0.70L = ₹1.51L | ₹1.36L | **₹1.16L** |
| **Total** | | | **34** | **₹34.9L** | **₹31.6L** | **₹26.8L** |

**Stretch** uses the same structure with 24/80/45/12/150 prospects and rates closer to the 2025 actuals. That gives **58 deals, ₹65.6L signed, ₹61.0L cash signed × 92% = ₹56.1L**, which is 2.8x the 2025 cash-type value.

**Capacity check.** 3 closers × ~20 live deals × a 10-day cycle over 12 weeks gives roughly 60 closable deals, so the stretch is at the edge of capacity. That is why it is the stretch.

---

## 5. Prioritisation framework (Slide 2)
**Score = incremental pre-festival cash (₹L) × confidence ÷ effort (team-weeks)**, i.e. risk-adjusted cash per unit of the scarcest resource, team time. Confidence is higher where 2025 data shows the channel converting.

**Overlap handling.** Idea #1 (cash terms) applies to every deal, so contributions are counted once. Ideas #2–#5 are valued at a 70% no-terms collection rate, and #1 gets the lift from 70% to 85% (₹31.6L × 0.15 = ₹4.7L). Sum: 4.7 + 6.7 + 8.0 + 3.4 + 3.0 + 0.9 (targeted cold) = ₹26.7L, which matches ₹26.8L up to rounding.

| Rank | Idea | Δ cash | Budget | Effort | Confidence | Score |
|---|---|---|---|---|---|---|
| 1 | Cash-first deal terms + collections desk | ₹4.7L | ₹0.5L | 2 tw | 80% | 1.90 |
| 2 | Renewal & upsell desk for 2025 sponsors | ₹6.7L | ₹0.4L | 3 tw | 70% | 1.56 |
| 3 | Warm referral engine (alumni, partners, creators) | ₹8.0L | ₹0.8L | 5 tw | 65% | 1.05 |
| 4 | Inbound magnet: partner form + ROI proof kit | ₹3.4L | ₹0.5L | 3 tw | 55% | 0.62 |
| 5 | Tiered packages + title/anchor hunt (option bet) | ₹3.0L | ₹0.6L | 4 tw | 35% | 0.26 |

Total budget is ₹2.8L, about 9.6x return on the base case. **Rejected or deprioritised:** mass cold email (0 deals, 7 opt-outs), past-conversation revival (0 of 10), in-kind deals (no cash), and commission agencies (15–20% fee and slower cash). The test, KPIs and scale/change/stop thresholds for each idea are on Slides 2–3 and the app's Strategy page.

---

## 6. The product: Sponsorship Growth Center

### 6.1 How it maps to the brief
| Brief requirement | Where in the app |
|---|---|
| **1. Measure:** funnel, campaign KPIs, targets vs actuals, conversion, budgets, projections | **Dashboard**: KPI tiles (cash collected, projected cash, signed value with cash/in-kind split, partnerships vs goal, pipeline, qualified vs goal), targets vs actuals, a 9-stage funnel with stage conversion, cumulative signed-vs-cash and weekly activity charts, and a campaign KPI table with budget and spend |
| **2. Diagnose:** what works, bottlenecks, drivers | **Diagnose**: campaign health with the reason for each call, funnel per campaign, signed value by campaign, stalled deals, owner workload (overload flag) |
| **3. Decide:** prioritise, allocate, scale/change/stop | **Recommendations**: rule-based Scale/Change/Stop/Fix cards with evidence, and a cash projection with an adjustable collection-rate assumption and weighted open deals. **Strategy**: target model and ranked bets |
| **4. Execute:** campaigns, tasks, owners, deadlines; edits update analytics | **Campaigns** (status, owner, budget, spend, targets, new campaigns), **Pipeline** (stage/value/owner changes append history versions; new opportunities), **Tasks** (kanban, owners, due dates, overdue against the as-of date), **Collections** (auto-planned invoices, record receipts). **Data**: import a changed workbook, reset, change log |
| **5. AI analyst & copilot** | Chat panel on every page (§6.3) |

**Time travel.** The as-of date in the top bar recomputes everything as at the end of that day (IST). Try `2025-03-15` for the mid-campaign view: the revised targets have just started, the stalled list is active and the projection is live.

### 6.2 Architecture
```
Browser: public/ (vanilla JS + Chart.js)
   │  REST
   ▼
server.js (Express)
 ├─ src/metrics.js      as-of snapshot engine, funnel, scorecards,
 │                      projection, recommendations
 ├─ src/actions.js      every write (tasks, campaigns, stage versions,
 │                      receipts) + audit log
 ├─ src/collections.js  invoice schedule + simulated-receipt demo toggle
 ├─ src/importer.js     xlsx → SQLite with dedupe + data-quality report
 ├─ src/tools.js        AI tools, read-only SQL, safe calculator
 └─ src/ai.js           Gemini/Claude tool-calling loop, model failover,
                        offline fallback
SQLite (node:sqlite): data/app.db (persistent)
```

### 6.3 AI Growth Analyst: design
* **Grounded, not a prompt dump.** Each turn the model calls tools that compute from the live database: `get_overview`, `get_funnel`, `get_campaign_scorecard`, `get_owner_scorecard`, `list_opportunities`, `get_entity_details`, `get_weekly_trend`, `get_targets`, `get_projection`, `get_recommendations`, `get_collections`, `list_tasks`, plus `query_data` (**read-only** SQL over the tables and latest-version views, for unfamiliar questions) and `calculate` (exact arithmetic). Changed or re-imported data is reflected on the next question.
* **Transparent.** Each answer shows a "Data used" list of the tool calls and arguments.
* **Honest about uncertainty.** The system prompt encodes the dataset rules (§3.2), requires an evidence / assumption / unknown split, and says to state plainly when the data cannot answer and offer the nearest proxy. Examples: ROI (no spend data), cash collected (no receipts), attendee uplift from activations (association only, not causal), small samples (n < 5).
* **Connected to execution, with confirmation.** `propose_action` creates a *pending* action (create/update task, update campaign, create campaign, update opportunity stage, create opportunity, record payment). It appears as a card with **Confirm / Dismiss**, and nothing is written until the user confirms. Confirmed actions are logged as `AI (confirmed)` in the change log.
* **Follow-ups.** The last 16 messages per session are kept, so "and for LinkedIn?" or "why?" resolve against the previous turn.

### 6.4 Demo workflow (insight → decision → action)
1. Ask: *"Which campaign should we scale and which should we stop?"* The AI calls the scorecard and recommends scaling warm intros, creator referrals and the inbound form (89–100% win rate) and stopping Brand Discovery Email (224 touches, 6.3% positive responses, 7 opt-outs, 0 deals).
2. Follow up: *"What was the ROI of Brand Discovery Email?"* The AI says the data cannot support an ROI because there is no spend, and offers proxies (touches per conversation, opt-out rate).
3. Go to **Campaigns**, enter a budget and spend for Brand Discovery Email, then ask again. The AI now computes cost per deal and return on spend from the new data.
4. Ask: *"Which stalled deals should we chase first? Create a task for the top one, owned by its deal owner, due in 2 days."* A confirmation card appears. Click **Confirm**, and the task shows on **Tasks**, the change log and the owner scorecard.
5. Ask: *"How much cash have we actually collected?"* The answer is ₹0 of recorded receipts, with ₹20.0L of cash-type value confirmed, and the explanation that confirmed value is not proof of receipt. Click **Collections → Load simulated receipts** and ask again: the AI separates simulated from real receipts.

Other good test questions: *"How did confirmed partnerships compare with the target on 1 March?"*, *"Which owner is overloaded?"*, *"Which qualified brands have no opportunity?"*, *"Tell me about Beardo"*, *"How many attendees did Beardo's activation bring?"* (it should say this cannot be answered).

### 6.5 Testing performed
* `npm test`: 8 regression tests. They cover dedupe counts, the final snapshot (24 deals / ₹22.4L / ₹20.0L cash / 60 qualified), the Cobalt Learning withdrawal across dates, the 15 March target switch, no future leakage, campaign health calls, a stage edit changing analytics without changing earlier snapshots, and SQL/calculator sandboxing.
* Baseline numbers were cross-checked against an independent pandas computation.
* All nine pages were rendered in a browser and the write endpoints exercised: stage change, budget entry → ROI, simulated receipts, and the propose→confirm action flow.
* **Live AI checked on the deployed app** with Gemini: scale/stop recommendations, the ROI question (correctly refused without spend data), cash collected (₹0 receipts, with the reason), targets on 1 March (10 vs 20), the Beardo attendee question (correctly refused), and a task proposal for the top stalled deal (Cedar Pantry, ₹1.1L) that waited for Confirm. Quoted numbers were cross-checked against the API.

---

## 7. Tools used
| Tool | Use | Plan |
|---|---|---|
| Node.js 22+/26, Express 4, `node:sqlite` | Server and persistence | Free / open source |
| ExcelJS | xlsx import | Open source (MIT) |
| Chart.js | Charts (served locally from `node_modules`) | Open source (MIT) |
| Google Gemini API (`gemini-2.5-flash`) | Embedded AI analyst (default) | Free tier via Google AI Studio |
| Anthropic Claude API | Optional alternative provider | Paid, optional |
| Python 3 + pandas | Independent baseline check; `model.py` | Open source |
| Microsoft Edge (headless) | HTML → PDF for the slides | Free |
| Claude Code (Anthropic) | AI pair-programming assistant for writing code and docs; every number was re-derived and verified by tests | Paid |

Nothing was copied from templates. All code is original to this repo, and the chart colours follow a colour-blind-validated categorical palette.

---

## 8. Known limitations
* **No real cash data.** The source has no receipts, so "cash collected" is ₹0 until receipts are recorded (or simulated for the demo, clearly flagged). The 85%/92% collection rates are assumptions.
* **No budgets or spend in the source.** ROI and cost per deal exist only after the team enters them.
* **Small samples.** Warm-channel win rates rest on 7–9 closed deals per campaign. Projections shrink each campaign toward the overall stage win rate (K = 3) and halve the odds of stalled deals, but mid-campaign projections are still optimistic (on 15 Mar the model expected more closes than happened).
* **Attribution is observational.** Activations do not prove attendee uplift.
* **Single-tenant demo.** There is no authentication or roles. Anyone with the link can edit, and every change is in the change log.
* **Free-tier hosting.** Without a persistent disk the SQLite file resets on restart. Gemini free-tier limits are per model and per minute. When the primary model hits its limit, the app switches to backup models (`GEMINI_FALLBACK_MODELS`). If all are busy, it answers from the rule-based analyst and says why.
* **LLM variability.** Answers are grounded in tool output, but the model can still phrase or pick tools imperfectly. The "Data used" trace makes that checkable.

---

## 9. Repository layout
```
server.js                  HTTP API + static hosting + bootstrap
src/                       metrics, actions, collections, importer, AI tools, AI loop
public/                    index.html, app.js, styles.css
data/Sponsor Dataset.xlsx  original dataset (kept for chatbot testing; app.db is generated)
strategy/model.py|json     target model (single source of truth)
strategy/build_slides.py   slide generator
submission/                3-slide PDF + HTML source
tests/                     node:test regression suite
```
