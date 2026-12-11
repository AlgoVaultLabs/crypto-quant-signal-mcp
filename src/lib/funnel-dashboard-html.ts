/**
 * FUNNEL-SCOREBOARD-V2 — operator dual-funnel dashboard shell for GET /dashboard/funnel.
 *
 * Server-rendered static shell ONLY (no data embedded). Cookie-gated exactly like
 * /dashboard (route enforces auth); this HTML fetches the scoreboard JSON from the
 * gated /dashboard/api/funnel-scoreboard?window=<w> via a same-origin XHR carrying
 * the admin cookie. INTERNAL metrics — never public.
 *
 * Two side-by-side funnels (human web→Stripe · agent MCP→x402) with step-% + drop +
 * RAG benchmark bands + auto biggest-leak; a HOLD-monetization upside panel
 * (external calls only); the bridge note; channel breakdown inside each; cross-cutting
 * flags; a 7D/30D/90D/180D/365D/All timeframe filter; and the retained detail panels
 * (retention by tier/channel, client-activity 24h, daily timeseries).
 *
 * NO backticks / ${} inside the embedded <script> — avoids template-literal collision
 * per CLAUDE.md. All render logic is string concatenation.
 */
// CH3: the ONE set of intent labels, shared with the scoreboard payload.
import { INTENT_LABELS } from './signup-intent.js';
// SEC-07 (OPS-AUDIT-REMEDIATION-HIGH-W3): the ONE escaper, injected into the page script below.
import { ESCAPE_HTML_CLIENT_SRC } from './html-escape.js';

export function renderFunnelDashboardHtml(): string {
  const css = [
    ':root{color-scheme:dark}*{margin:0;padding:0;box-sizing:border-box}',
    "body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#0d1117;color:#c9d1d9;padding:22px;max-width:1200px;margin:0 auto;font-size:14px}",
    'h1{font-size:20px;font-weight:600;color:#f0f6fc}',
    '.sub{font-size:12.5px;color:#8b949e;margin-top:3px;line-height:1.5}',
    '.topbar{display:flex;justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:14px;margin-bottom:14px}',
    '.tf{display:flex;gap:6px;flex-wrap:wrap}',
    '.tf button{background:#161b22;border:1px solid #30363d;color:#8b949e;border-radius:8px;padding:6px 13px;font-size:13px;font-weight:500;cursor:pointer}',
    '.tf button:hover{border-color:#58a6ff;color:#c9d1d9}',
    '.tf button.on{background:#1f6feb;border-color:#1f6feb;color:#fff}',
    '.tf-label{font-size:11px;color:#6e7681;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px}',
    '.g{color:#56d364}.a{color:#d29922}.r{color:#ff7b72}.b{color:#58a6ff}.o{color:#EF9F27}',
    '.warnbox{background:#3a2a12;border:1px solid #6b4b1a;color:#f0c674;border-radius:8px;padding:9px 13px;font-size:12px;margin-bottom:14px;display:none}',
    '.splitnote{background:#0e1a2d;border:1px solid #1f4d80;border-left:4px solid #58a6ff;border-radius:0 8px 8px 0;padding:9px 14px;font-size:12px;line-height:1.5;margin-bottom:16px}',
    '.splitnote b{color:#58a6ff}',
    '.duo{display:grid;grid-template-columns:1fr 1fr;gap:16px}',
    '.fcard{background:#0f141a;border:1px solid #21262d;border-radius:12px;padding:16px 18px}',
    '.fhead{display:flex;justify-content:space-between;align-items:baseline;border-bottom:1px solid #21262d;padding-bottom:10px;margin-bottom:12px}',
    '.fhead .ft{font-size:15px;font-weight:600;color:#f0f6fc}.fhead .fp{font-size:11px;color:#8b949e;margin-top:2px}',
    '.money{font-size:10.5px;font-weight:600;padding:3px 9px;border-radius:9px}',
    '.money-stripe{background:#132a1e;color:#56d364;border:1px solid #1b5e3a}',
    '.money-x402{background:#3d2b06;color:#EF9F27;border:1px solid #5e4914}',
    '.proxyband{background:#12161c;border:1px dashed #30363d;border-radius:7px;padding:7px 11px;font-size:11px;color:#8b949e;margin-bottom:10px}',
    '.proxyband b{color:#c9d1d9}.proxyband .hint{color:#6e7681}',
    '.stage{margin:0 auto;border-radius:6px;padding:9px 13px;display:flex;justify-content:space-between;align-items:center;border:1px solid}',
    '.stage .snm{font-size:12px;font-weight:600;color:#f0f6fc}',
    '.stage .sst{font-size:10px;color:#8b949e;text-transform:uppercase;letter-spacing:.3px}',
    '.stage .scount{font-size:19px;font-weight:700}',
    '.conn{text-align:center;font-size:11.5px;color:#8b949e;padding:4px 0}.conn .rate{font-weight:700;font-size:13px}',
    '.pill{display:inline-block;font-size:9.5px;font-weight:600;padding:1px 7px;border-radius:8px;letter-spacing:.3px;margin-left:5px}',
    '.pill-r{background:#3d1618;color:#ff7b72;border:1px solid #8b2828}.pill-g{background:#0d2d1a;color:#56d364;border:1px solid #1b5e3a}',
    '.leakline{margin-top:12px;background:#1c0f11;border:1px solid #8b2828;border-radius:7px;padding:9px 12px;font-size:11.5px;line-height:1.5}.leakline b{color:#ff7b72}',
    '.fixline{margin-top:8px;background:#111a12;border:1px solid #1b5e3a;border-radius:7px;padding:9px 12px;font-size:11.5px;line-height:1.5}.fixline b{color:#56d364}',
    '.chsec{margin-top:13px;border-top:1px dashed #21262d;padding-top:11px}',
    '.chlab{font-size:10px;color:#6e7681;text-transform:uppercase;letter-spacing:.5px;margin-bottom:8px}',
    '.chan{display:flex;align-items:center;gap:9px;margin-bottom:7px}',
    '.chan .nm{width:64px;font-size:11.5px;color:#c9d1d9;white-space:nowrap}',
    '.chan .track{flex:1;background:#0d1117;border-radius:4px;height:19px;overflow:hidden;border:1px solid #21262d}',
    '.chan .fill{height:100%;display:flex;align-items:center;padding-left:7px;font-size:10.5px;font-weight:600;color:#0d1117;white-space:nowrap}',
    '.chan .n{width:64px;text-align:right;font-size:10.5px;color:#8b949e}',
    '.bridge{background:#161b22;border:1px solid #21262d;border-left:4px solid #bc8cff;border-radius:0 10px 10px 0;padding:12px 16px;margin:16px 0;font-size:12.5px;line-height:1.6}.bridge b{color:#bc8cff}',
    '.st{font-size:14px;font-weight:600;color:#f0f6fc;margin:20px 0 8px;padding-bottom:7px;border-bottom:1px solid #21262d}',
    '.hold{background:#0f141a;border:1px solid #21262d;border-radius:12px;padding:16px 18px}',
    '.hold-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:12px}',
    '.hm{background:#161b22;border:1px solid #21262d;border-radius:9px;padding:11px 13px}',
    '.hm .lab{font-size:10px;color:#8b949e;text-transform:uppercase;letter-spacing:.5px}',
    '.hm .val{font-size:21px;font-weight:700;color:#f0f6fc;margin-top:3px}.hm .hint{font-size:10.5px;color:#8b949e;margin-top:3px}',
    '.upside{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}',
    '.up{background:#12100a;border:1px solid #5e4914;border-radius:9px;padding:11px 13px;text-align:center}',
    '.up .pr{font-size:11px;color:#EF9F27;font-weight:600}.up .amt{font-size:20px;font-weight:700;color:#EF9F27;margin-top:3px}.up .yr{font-size:10.5px;color:#8b949e;margin-top:2px}',
    '.cross{display:grid;grid-template-columns:1fr 1fr;gap:14px}',
    '.warn{background:#2d2206;border:1px solid #5e4914;border-radius:8px;padding:10px 13px;font-size:12px;line-height:1.55}.warn b{color:#EF9F27}',
    'table{border-collapse:collapse;width:100%;font-size:12px}',
    'th,td{text-align:right;padding:5px 10px;border-bottom:1px solid #161d26}th:first-child,td:first-child{text-align:left}',
    'th{color:#8b949e;font-weight:500}',
    '.tblwrap{overflow-x:auto;border:1px solid #21262d;border-radius:8px}',
    '.muted{color:#8b949e;font-size:11.5px;margin-top:6px}',
    '.foot{font-size:11px;color:#6e7681;margin-top:20px;line-height:1.6;border-top:1px solid #21262d;padding-top:12px}',
    '.err{color:#ff7b72}',
    '@media(max-width:840px){.duo,.cross{grid-template-columns:1fr}.hold-grid,.upside{grid-template-columns:1fr}}',
  ].join('');

  const js = [
    "var API='/dashboard/api/funnel-scoreboard';",
    "var COL={r:'#ff7b72',a:'#d29922',g:'#56d364',b:'#58a6ff'};",
    "var BAR={r:{bg:'#231316',bd:'#8b2828'},a:{bg:'#231d0e',bd:'#5e4914'},g:{bg:'#0e2318',bd:'#1b5e3a'},b:{bg:'#0e1a2d',bd:'#1f4d80'}};",
    "function f(n){return n==null?'\\u2014':Math.round(n).toLocaleString();}",
    "function pct(x){return x==null?'\\u2014':(x*100).toFixed(1)+'%';}",
    "function el(id){return document.getElementById(id);}",
    // The page's escaper is the shared one (src/lib/html-escape.ts), never a local copy: the
    // retired `esc` here left `>` and quotes alone.
    ESCAPE_HTML_CLIENT_SRC,
    "function table(container,cols,rows){var w=document.createElement('div');w.className='tblwrap';var t=document.createElement('table');var th=document.createElement('thead');var htr=document.createElement('tr');cols.forEach(function(c){var e=document.createElement('th');e.textContent=c;htr.appendChild(e);});th.appendChild(htr);t.appendChild(th);var tb=document.createElement('tbody');rows.forEach(function(r){var tr=document.createElement('tr');r.forEach(function(c){var td=document.createElement('td');td.textContent=(c==null?'\\u2014':String(c));tr.appendChild(td);});tb.appendChild(tr);});t.appendChild(tb);w.appendChild(t);container.innerHTML='';container.appendChild(w);}",
    // Generic funnel renderer, driven by the live JSON stages+transitions+leak+channels.
    // OPS-AUDIT-REMEDIATION-HIGH-W3 review 4 (SEC-07): the two fix lines are page constants that funnel()
    // places itself, so no caller-built markup travels through `cfg` into the HTML.
    "var FIX_HUMAN='<div class=\"fixline\"><b>\\u2705 Fix shipped (FUNNEL-FIX-HUMAN-SIGNUP-W1, live):</b> OAuth/one-tap + defer email/referral to after first value. <b>\\u26a0 Its \\u201cleak persists \\u2192 demand, not friction\\u201d conclusion is WITHDRAWN</b> (FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1): it was computed on an UNCLASSIFIED denominator \\u2014 a public URL fetch minted a funnel row, and isbot flagged 42.2% of the 28d population. The human series starts 2026-09-07; re-read this after \\u226514 days of it.</div>';",
    "var FIX_AGENT='<div class=\"fixline\"><b>\\u2705 Fix shipped (FUNNEL-FIX-AGENT-X402-NUDGE-W1, live):</b> x402 pay-per-call surfaced in-protocol at the quota edge. Flat billing since 2026-08-08 meters every verdict, HOLD included, so agents now consume metered calls and reach the daily/monthly wall \\u2014 willingness-to-pay is the constraint, not the gate.</div>';",
    "function funnel(elm,cfg){",
    "  var n=cfg.stages.length;var W=n===4?[100,70,44,26]:(n===3?[100,60,32]:[100,50]);",
    "  var h='<div class=\"fhead\"><div><div class=\"ft\">'+escapeHtml(cfg.title)+'</div><div class=\"fp\">'+escapeHtml(cfg.path)+'</div></div><span class=\"money '+escapeHtml(cfg.moneyCls)+'\">'+escapeHtml(cfg.money)+'</span></div>';",
    "  var ep=cfg.proxy;if(ep)h+='<div class=\"proxyband\">Engagement (proxy \\u00b7 not a funnel parent): track-record views <b>'+f(ep.track_record_viewed)+'</b> \\u00b7 landing CTA <b>'+f(ep.landing_cta_clicked)+'</b><div class=\"hint\">'+escapeHtml(ep.caveat)+'</div></div>';",
    "  for(var i=0;i<n;i++){var s=cfg.stages[i];var bc=BAR.b,cc=COL.b;if(i>0){var v=cfg.transitions[i-1].verdict;bc=BAR[v]||BAR.a;cc=COL[v]||COL.a;}",
    "    h+='<div class=\"stage\" style=\"width:'+Number(W[i])+'%;background:'+escapeHtml(bc.bg)+';border-color:'+escapeHtml(bc.bd)+'\"><div><div class=\"snm\">'+escapeHtml(s.label)+'</div><div class=\"sst\">'+escapeHtml(s.sublabel)+'</div></div><div class=\"scount\" style=\"color:'+escapeHtml(cc)+'\">'+f(s.count)+'</div></div>';",
    "    if(i<n-1){var t=cfg.transitions[i];",
    "      h+='<div class=\"conn\"><span class=\"rate '+escapeHtml(t.verdict)+'\">'+pct(t.rate)+'</span> \\u00b7 \\u2212'+f(t.drop)+(t.verdict==='r'?'<span class=\"pill pill-r\">LEAK</span>':(t.verdict==='g'?'<span class=\"pill pill-g\">healthy</span>':''))+(t.low_confidence?'<span class=\"pill\" style=\"background:#22233a;color:#8b949e;border:1px solid #30363d\">n&lt;30</span>':'')+'</div>';}}",
    "  if(cfg.leak){h+='<div class=\"leakline\"><b>Biggest leak: '+escapeHtml(cfg.leak.from)+' \\u2192 '+escapeHtml(cfg.leak.to)+' ('+pct(cfg.leak.rate)+').</b> '+escapeHtml(cfg.leakExtra)+'</div>';}",
    "  h+=(cfg.fix==='human'?FIX_HUMAN:FIX_AGENT);",
    "  h+='<div class=\"chsec\"><div class=\"chlab\">'+escapeHtml(cfg.chLab)+'</div>';",
    "  cfg.chans.forEach(function(c){h+='<div class=\"chan\"><div class=\"nm\">'+escapeHtml(c.nm)+'</div><div class=\"track\"><div class=\"fill\" style=\"width:'+Number(c.w)+'%;background:'+escapeHtml(c.col)+'\">'+escapeHtml(c.txt)+'</div></div><div class=\"n\">'+escapeHtml(c.n)+'</div></div>';});",
    "  h+='</div>';elm.innerHTML=h;",
    "}",
    "function render(d){",
    "  var hf=d.human_funnel,af=d.agent_funnel,hu=d.hold_upside;",
    // human channels
    "  var hc=(hf.by_channel||[]).slice(0,4).map(function(c){return {nm:c.channel,w:Math.max(4,Math.round((c.pct||0)*100)),col:(c.channel==='direct'?'#8b949e':(c.channel==='tg_bot'?'#58a6ff':'#bc8cff')),txt:f(c.count),n:pct(c.pct)};});",
    "  var ep=hf.engagement_proxy;",
    "  funnel(el('human'),{title:'Human funnel',path:'Web \\u2192 account \\u2192 subscription',money:'Stripe',moneyCls:'money-stripe',stages:hf.stages,transitions:hf.transitions,leak:hf.biggest_leak,proxy:ep,",
    // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 R2 — both annotations REWRITTEN. They asserted a
    // CONCLUSION ("the binding constraint is traffic/demand, not signup friction") drawn from a
    // ratio whose denominator counted every crawler that fetched a public URL. Measured on the 28d
    // window to 2026-09-05: 268 rows into that denominator, 113 isbot-flagged, against THREE human
    // pricing-CTA clicks in Plausible. A wave was dispatched against that conclusion. It is
    // WITHDRAWN here rather than softened, and the replacement states what is now measured and
    // what is not yet — never a new conclusion on a series that is days old.
    "    leakExtra:'Human web-flow friction, not traffic. vs the 30\\u201355% signup-form norm. Denominator is CLASSIFIED-HUMAN since 2026-09-07 \\u2014 not comparable to pre-cutover ratios.',",
    "    fix:'human',",
    "    chLab:'By channel (human source)',chans:hc});",
    // OPS-ATTRIBUTION-AI-REFERRAL-W1 — AI-referral family (human funnel · floor): AI-referred signups
    "  var air=hf.ai_referral;if(air){var airRows=(air.by_source||[]).map(function(s){return [String(s.source).replace('ai_',''),f(s.count),pct(s.pct)];});if(!airRows.length)airRows=[['\\u2014 none yet',0,'\\u2014']];table(el('aireferral'),['AI surface','Signups','Share'],airRows);el('aireferral-note').textContent='AI-referred signups (floor): '+f(air.total)+'. '+air.floor_note;}",
    // agent channels = retention.by_channel (d7 quality signal)
    "  var ac=(d.retention&&d.retention.by_channel||[]).slice(0,4).map(function(x){return {nm:x.channel,w:Math.max(6,Math.round((x.curve.d7||0)*100)),col:(x.curve.d7>=0.3?'#56d364':(x.curve.d7>0?'#d29922':'#ff7b72')),txt:pct(x.curve.d7)+' d7',n:'n='+f(x.curve.cohort_size)};});",
    "  funnel(el('agent'),{title:'Agent funnel',path:'MCP / API \\u2192 x402 \\u00b7 no signup',money:'x402',moneyCls:'money-x402',stages:af.stages,transitions:af.transitions,leak:af.biggest_leak,",
    "    leakExtra:'quota\\u2192paid rate is unit-approximate (keys vs payment events) \\u2014 '+af.paid_note.split('.')[0]+'. Quota detail: hard/block '+f(af.quota_detail.windowed_hard_block)+' \\u00b7 approaching(soft) '+f(af.quota_detail.soft_approaching)+' \\u00b7 all-time PQLs '+f(af.quota_detail.all_time_pqls)+'.',",
    "    fix:'agent',",
    "    chLab:'By channel (retention d7 \\u2014 quality signal)',chans:ac});",
    // OPS-QUOTA-FUNNEL-WALL-SPLIT-W1 — each wall on its own terms. `unknown` is its own bucket and
    // is never folded into `monthly`; a suppressed cell shows its n and the reason, never a number.
    "  var qws=af.quota_wall_split;",
    "  if(!qws){el('wallsplit-note').textContent='Wall split unavailable \\u2014 the query failed for this window.';}else{",
    "    var wrows=qws.cells.map(function(c){",
    "      var rate=c.suppressed_reason?('\\u2014 '+c.suppressed_reason):pct(c.activated_to_wall);",
    "      return [c.bucket,f(c.sessions)+(c.low_confidence?' (n<30)':''),f(c.rows),rate];});",
    "    table(el('wallsplit'),['Wall','Sessions','Events','Activated \\u2192 wall'],wrows);",
    "    var mix=qws.mix;",
    "    var mixTxt=mix.suppressed_reason?('Wall mix suppressed \\u2014 '+mix.suppressed_reason+'.'):('Wall mix: daily '+pct(mix.daily_pct)+' \\u00b7 monthly '+pct(mix.monthly_pct)+'.');",
    "    el('wallsplit-mix').innerHTML='<b>'+escapeHtml(mixTxt)+'</b> '+escapeHtml(mix.denominator_note)+' (n='+f(mix.denominator)+', '+f(mix.excluded_unknown)+' unknown excluded).'",
    "      +' Pooled quota-crossing n='+f(qws.pooled_sessions)+(qws.pooled_low_confidence?' (n<30)':'')+'; '+f(qws.multi_bucket_sessions)+' session(s) hit BOTH walls, so the cells do not sum to the pooled stage.';",
    "    var srows=qws.stages.map(function(s){var cv=s.discriminator_cutover;",
    "      return [s.event_type,f(s.sessions.daily),f(s.sessions.monthly),f(s.sessions.unknown),",
    "        (cv.absent_until==null&&cv.live_since==null)?'\\u2014':((cv.absent_until||'?')+' \\u2192 '+(cv.live_since||'?')),",
    "        s.window_predates_cutover?'window predates cutover':'post-cutover'];});",
    "    table(el('wallsplit-stages'),['Stage','Daily','Monthly','Unknown','Discriminator cutover (bounds, UTC)','Window'],srows);",
    "    var cl=qws.claim;",
    "    el('wallsplit-claim').innerHTML='<b>Claim stage (free_key_claimed):</b> '+f(cl.claims)+' claim(s) this window'",
    "      +(cl.first_claim_at?' \\u00b7 first ever '+escapeHtml(cl.first_claim_at):'')",
    "      +' \\u00b7 inherited usage: '+(cl.inherited_usage_total==null?'\\u2014':(f(cl.inherited_usage_total)+' calls across '+f(cl.with_inherited_usage)+' claim(s), max '+f(cl.inherited_usage_max)))+'.';",
    "    var prows=qws.pending.map(function(p){return [p.question,p.blocker,p.evidence];});",
    "    table(el('wallsplit-pending'),['PENDING \\u2014 not derivable','Blocker','Evidence'],prows);",
    "    var notes=escapeHtml(qws.unit_note)+' '+escapeHtml(qws.cutover_note)+' '+escapeHtml(qws.guard_note);",
    "    if(qws.warnings&&qws.warnings.length)notes+=' \\u26a0 '+qws.warnings.map(escapeHtml).join(' \\u00b7 ');",
    "    el('wallsplit-note').innerHTML=notes;",
    "  }",
    // HOLD volume + per-price revenue sensitivity (post-cutover HOLDs are metered calls)
    // CH3 R3: the `up` price-card builder is retired with the panel it fed. `hu.upside` is still
    // COMPUTED and still in the JSON (add before you remove \u2014 nothing else derives from it,
    // but a consumer might, and removing a payload key is a separate, auditable act). It is simply
    // no longer RENDERED, because a projection at a price that no longer exists is not a number an
    // operator should be reading beside real metered counts.
    "  el('hold').innerHTML='<div class=\"hold-grid\">'",
    "    +'<div class=\"hm\"><div class=\"lab\">Avg calls / active agent</div><div class=\"val b\">'+(hu.avg_calls_per_active_agent==null?'\\u2014':Number(hu.avg_calls_per_active_agent).toFixed(1))+'</div><div class=\"hint\">'+f(hu.external_calls)+' external \\u00f7 '+f(hu.active_agents)+' active</div></div>'",
    "    +'<div class=\"hm\"><div class=\"lab\">HOLD calls (metered)</div><div class=\"val o\">'+f(hu.hold_calls)+'</div><div class=\"hint\">'+pct(hu.hold_rate)+' HOLD \\u00b7 one metered call each</div></div>'",
    "    +'<div class=\"hm\"><div class=\"lab\">Trade calls (metered)</div><div class=\"val g\">'+f(hu.trade_calls)+'</div><div class=\"hint\">BUY/SELL \\u00b7 same flat rate</div></div>'",
    "    +'<div class=\"hm\"><div class=\"lab\">Non-verdict calls</div><div class=\"val\">'+f(hu.non_verdict_calls)+'</div><div class=\"hint\">chat/search/regime \\u00b7 excl. from split</div></div>'",
    // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 R3 — the three-per-call-price REVENUE SENSITIVITY
    // panel is RETIRED. It modelled $0.001/$0.002/$0.005 per HOLD, a pricing shape that stopped
    // existing on 2026-08-08 when billing went flat with HOLD included. It was not merely stale:
    // it projected revenue from a counterfactual price, on an operator dashboard read for
    // decisions. The metered split it sat on is REAL and is kept verbatim in the grid above
    // (HOLD metered / trade metered / non-verdict excluded) \u2014 what goes is the projection,
    // not a measurement, so nothing is removed that anything else derives from.
    "    +'</div><div style=\"font-size:11.5px;color:#8b949e;margin-bottom:9px\">Flat per-call billing since 2026-08-08 \\u2014 every verdict is one metered call, HOLD included. No per-price projection: there is one price.</div>'",
    "    +'<div style=\"font-size:11px;color:#6e7681;margin-top:10px;line-height:1.5\">'+escapeHtml(hu.caveat)+'</div>';",
    // bridge + cross-cutting
    "  el('bridge').innerHTML='<b>The bridge:</b> the two funnels connect through the API key \\u2014 a human signs up \\u2192 gets a key + referral code \\u2192 wires it into agents, which then appear \\u201crecognized\\u201d in the agent funnel. Most agents never enter the human funnel (free tier needs no signup). <b>Humans are the buyers; agents are the consumers.</b>';",
    "  var directPct=null,tot=0,direct=0;(hf.by_channel||[]).forEach(function(c){tot+=c.count;if(c.channel==='direct')direct=c.count;});if(tot>0)directPct=direct/tot;",
    "  el('cross').innerHTML='<div class=\"warn\"><b>Attribution is '+pct(directPct)+' blind.</b> Most human clicks + agent connects are untagged \\u201cdirect\\u201d \\u2014 you can\\u2019t yet tell which channel produces payers. \\u2705 Fix shipped (FUNNEL-FIX-ATTRIBUTION-W1 + OPS-UTM-SHORTEN-W1, live): server-side ?src= first-touch + owned-link tags. Coverage is new-traffic-forward (see the source-classified panel below) \\u2014 it climbs as tagged traffic accrues. A time/volume gap now, not a build gap.</div>'"
    ,
    "    +'<div class=\"warn\"><b>No activation-timing stage.</b> Neither funnel measures time-to-first-call (TTFC) \\u2014 the documented precursor to retention + payment. Activated counts \\u22651 call but not <em>how fast</em>. (the one remaining instrumentation gap)</div>';",
    "  var lc=d.lifecycle;if(lc){",
    "    table(el('lcsends'),['Step','State','Would send','Sent','Suppressed','Capped','Expired'],lc.sends_by_step.map(function(x){return [x.step,x.state,f(x.would_send),f(x.sent),f(x.suppressed),f(x.capped),f(x.expired||0)];}));",
    "    el('lcsupp').textContent='Master '+(lc.master_mode||'shadow')+' · unsubscribes '+f(lc.unsubscribes)+' · bounces+complaints '+f(lc.bounces_complaints)+' · bounce rate '+(lc.bounce_rate_pct===null?'n/a (nothing sent yet)':lc.bounce_rate_pct.toFixed(1)+'%');",
    "    var ic=lc.identity_claim_rate;",
    "    var ic30=lc.identity_claim_rate_30d||{bound:0,activated:0,pct:null,window_days:30};",
    "    table(el('lcident'),['Metric','Value'],[['Identity claim rate (30d)',pct(ic30.pct)+' ('+f(ic30.bound)+' bound / '+f(ic30.activated)+' activated, one '+f(ic30.window_days)+'-day window)'],['identity_claims_all_time',f(ic.bound)+' email-bound keys (all-time count, not a rate)'],['Lifecycle-attributed upgrades',lc.attributed_upgrades===null?'unavailable':f(lc.attributed_upgrades)]]);",
    "    var e=lc.elicitation;",
    "    el('lcelicit').textContent='Elicitation-capable '+(e.capable_share===null?'n/a':pct(e.capable_share))+' of '+f(e.handshaking)+' handshaking sessions'+(e.low_sample?' (n<30 — not yet decisive)':'')+' · '+f(e.no_handshake)+' sessions never sent initialize, which is NOT the same as not capable.';",
    "  }",
    "  var sc=d.source_channels;if(sc){var scrows=sc.by_source.map(function(x){return [x.source,x.medium,f(x.count),pct(x.pct)+(x.low_confidence?' n<30':'')];});table(el('srcchan'),['Source','Medium','Sessions','Share'],scrows);el('srccov').textContent='Coverage '+pct(sc.coverage_pct)+' classified ('+f(sc.classified)+' of '+f(sc.total)+' sessions). '+sc.note;}",
    // detail panels (retained)
    "  var rt=d.retention;if(rt){var d90=function(c){return c.d90==null?'\\u2014':pct(c.d90);};",
    "    table(el('rt-tier'),['Tier','d7','d14','d30','d90','sessions'],[['\\ud83d\\udfe2 Free',pct(rt.by_tier.free.d7),pct(rt.by_tier.free.d14),pct(rt.by_tier.free.d30),d90(rt.by_tier.free),f(rt.by_tier.free.cohort_size)],['\\ud83d\\udcb3 Paid',pct(rt.by_tier.paid.d7),pct(rt.by_tier.paid.d14),pct(rt.by_tier.paid.d30),d90(rt.by_tier.paid),f(rt.by_tier.paid.cohort_size)]]);",
    "    table(el('rt-channel'),['Channel (conn ?src=)','d7','d14','d30','d90','sessions'],rt.by_channel.map(function(x){return [x.channel,pct(x.curve.d7),pct(x.curve.d14),pct(x.curve.d30),d90(x.curve),f(x.curve.cohort_size)];}));",
    "    el('rt-note').textContent='Overall (excl. bot) d7 '+pct(rt.overall.d7)+' \\u00b7 internal excluded '+f(rt.internal_excluded)+' \\u00b7 '+rt.coverage_caveat;}",
    // GROWTH-METER-PRINCIPAL-W1 CH2 R2.3 — the principal panel, built in script and only when the
    // payload carries the key: a payload without it renders the same document as before.
    "  var pf=d.principal_funnel,pw=el('pf-wrap');",
    "  if(pf===undefined){if(pw)pw.parentNode.removeChild(pw);}else{",
    "    if(!pw){pw=document.createElement('div');pw.id='pf-wrap';var rn=el('rt-note');rn.parentNode.insertBefore(pw,rn.nextSibling);}",
    "    pw.innerHTML='';var ph=document.createElement('div');ph.className='st';ph.textContent='Principals \\u2014 activation & retention by channel, counted in people where a principal is recorded';pw.appendChild(ph);",
    "    if(pf===null){var pu=document.createElement('div');pu.className='muted';pu.textContent='Principal panel unavailable: its read failed (see warnings).';pw.appendChild(pu);}else{",
    "      var pc=document.createElement('div');pw.appendChild(pc);table(pc,['Channel (principal)','Activated','Principals','d7','d14','d30','d90'],(pf.by_channel||[]).map(function(c){var r=c.retention||{};return [c.channel,f(c.activated),f(c.principals)+(c.low_confidence?' n<30':''),pct(r.d7),pct(r.d14),pct(r.d30),pct(r.d90)];}));",
    "      var pl=document.createElement('div');pl.className='muted';pl.textContent='ChatGPT activations by country (of the first recorded call)';pw.appendChild(pl);",
    "      var pk=document.createElement('div');pw.appendChild(pk);table(pk,['Country','Activated'],(pf.chatgpt_by_country||[]).map(function(x){return [x.country,f(x.activated)];}));",
    "      var pn=document.createElement('div');pn.className='muted';pn.textContent='Activated '+f(pf.activated)+' \\u00b7 recorded from '+(pf.recorded_from||'\\u2014')+' \\u00b7 '+pf.basis;pw.appendChild(pn);}",
    "  }",
    "  var ca=d.client_activity_24h;if(ca){var rawTop=f(ca.calls.raw_api)+(ca.calls.raw_api_top1_pct!=null?(' (top client '+ca.calls.raw_api_top1_pct+'%)'):'');var tgb=ca.calls.tg_bot_breakdown;",
    "    table(el('client'),['Client type','Calls (24h)','Sessions (24h)'],[['Total',f(ca.calls.total),f(ca.sessions.total)],['\\ud83d\\udfe2 Recognized',f(ca.calls.recognized),f(ca.sessions.recognized)],['\\ud83d\\udd0c Raw API',rawTop,f(ca.sessions.raw_api)],['\\ud83d\\udcb3 Paid',f(ca.calls.paid),f(ca.sessions.paid)],['\\u00a0\\u00a0\\u21b3 subscription',f(ca.calls.paid_subscription),f(ca.sessions.paid_subscription)],['\\u00a0\\u00a0\\u21b3 x402/a2mcp',f(ca.calls.paid_x402),f(ca.sessions.paid_x402)],['\\ud83d\\udd01 TG bot',f(ca.calls.tg_bot)+' (W'+f(tgb.watch)+'\\u00b7SW'+f(tgb.scanwatch)+'\\u00b7S'+f(tgb.scan)+')',f(ca.sessions.tg_bot_subscribers)+' subs']]);}",
    "  var dr=(d.daily||[]).slice().reverse().map(function(x){return [x.date,x.signup_intent,x.conversions];});table(el('daily'),['Date','Subscribe clicks','Conversions'],dr);",
    "  el('foot').innerHTML='Window: <b style=\"color:#c9d1d9\">'+escapeHtml(d.window.days)+'d ('+escapeHtml(CURW)+')</b> \\u00b7 computed '+escapeHtml(d.computed_at)+'<br>Guards: benchmark bands (vs dev-tool medians) \\u00b7 n&lt;30 flagged \\u00b7 retention = cohort curve (d90 maturing) \\u00b7 channel = server-side ?src= \\u00b7 internal vs external calls separated \\u00b7 HOLD upside = external-only estimate.';",
    "  var wb=el('warnbox');if(d.warnings&&d.warnings.length){wb.style.display='block';wb.textContent='warnings: '+d.warnings.slice(0,6).join('  |  ');}else{wb.style.display='none';}",
    "}",
    "var CURW='all';",
    "function load(w){CURW=w;el('foot').textContent='loading\\u2026';fetch(API+'?window='+encodeURIComponent(w),{credentials:'same-origin'}).then(function(r){if(!r.ok)throw new Error('HTTP '+r.status);return r.json();}).then(render).catch(function(e){var wb=el('warnbox');wb.style.display='block';wb.className='warnbox err';wb.textContent='Failed to load: '+e.message;});}",
    "document.addEventListener('DOMContentLoaded',function(){document.getElementById('tf').addEventListener('click',function(e){if(e.target.tagName!=='BUTTON')return;document.querySelectorAll('#tf button').forEach(function(b){b.classList.remove('on');});e.target.classList.add('on');load(e.target.getAttribute('data-w'));});load('all');});",
  ].join('\n');

  const body = [
    '<div class="topbar"><div><h1>AlgoVault — Funnel Scoreboard</h1>',
    '<p class="sub">Two audiences, two funnels, two leaks. Internal · operator-only · MEASUREMENT-ONLY.</p></div>',
    '<div><div class="tf-label">Timeframe</div><div class="tf" id="tf">',
    '<button data-w="7">7D</button><button data-w="30">30D</button><button data-w="90">90D</button>',
    '<button data-w="180">180D</button><button data-w="365">365D</button><button data-w="all" class="on">All</button>',
    '</div></div></div>',
    '<div id="warnbox" class="warnbox"></div>',
    '<div class="splitnote"><b>Primary split = Human vs Agent.</b> The journeys don\'t share stages — "signup / referral" is human-only, "x402 pay-per-call" is agent-only, on different rails (Stripe vs x402). Channel is the secondary breakdown inside each.</div>',
    '<div class="duo"><div class="fcard" id="human"></div><div class="fcard" id="agent"></div></div>',
    // FUNNEL-TRUTH-AND-PAID-ATTRIBUTION-W1 CH3 — the intent legend is SERVED, not fetched.
    //
    // Everything else on this page arrives from `/dashboard/api/funnel-scoreboard` and is rendered
    // client-side, so a `curl | grep` of this route sees only the shell. That is fine for numbers
    // and wrong for the DEFINITION: an operator (and the chapter gate) must be able to see what
    // the top stage now counts without executing JavaScript, because the whole point of the wave
    // is that the stage silently meant something other than what it was labelled.
    //
    // The three labels interpolate from `INTENT_LABELS` — the same constant the scoreboard emits
    // in its payload — so the legend and the rendered stage can never drift into naming one
    // quantity two ways.
    `<div class="splitnote" id="intentlegend"><b>${INTENT_LABELS.human}</b> is the human funnel's top stage since 2026-09-07: DISTINCT paid-tier <code>/signup?plan=</code> navigations classified <code>browser</code>. Shown beside it, never folded in \u2014 <b>${INTENT_LABELS.unknown}</b> (no positive bot signal, so it still reached Stripe) and <b>${INTENT_LABELS.raw}</b>, which keeps the pre-cutover series readable. A positively-identified bot no longer mints a Checkout Session or a funnel row.</div>`,
    '<div class="st">Quota wall split — daily vs monthly vs unknown <span style="font-size:11px;font-weight:400;color:#8b949e;float:right">a wall that clears at midnight and one that clears in weeks are different facts</span></div>',
    '<div id="wallsplit"></div><div class="muted" id="wallsplit-mix"></div>',
    '<div class="muted" style="margin-top:10px">Per stage — each with its OWN data-derived cutover bounds</div><div id="wallsplit-stages"></div>',
    '<div class="muted" id="wallsplit-claim"></div>',
    '<div id="wallsplit-pending"></div>',
    '<div class="muted" id="wallsplit-note"></div>',
    '<div class="st">AI referral (human funnel · floor) <span style="font-size:11px;font-weight:400;color:#8b949e;float:right">AI-referred signups · anonymous AI visitors surface once the self-hosted Plausible referrer view lands</span></div>',
    '<div id="aireferral"></div><div class="muted" id="aireferral-note"></div>',
    '<div class="st">Agent engagement + HOLD volume <span style="font-size:11px;font-weight:400;color:#8b949e;float:right">~99% of external calls are HOLD verdicts — metered as calls since 2026-08-08</span></div>',
    '<div class="hold" id="hold"></div>',
    '<div class="bridge" id="bridge"></div>',
    '<div class="st">Cross-cutting gaps (fix these to see clearly)</div><div class="cross" id="cross"></div>',
    '<div class="st">Source-classified channels (first-touch) <span style="font-size:11px;font-weight:400;color:#8b949e;float:right">new-traffic-forward · coverage grows as the log-sampler + owned-link tags land</span></div>',
    '<div id="srcchan"></div><div class="muted" id="srccov"></div>',
    '<div class="st">Lifecycle sends <span style="font-size:11px;font-weight:400;color:#8b949e;float:right">a step sends only when its own day-7 evidence AND the global master permit · blocked-master = evidence passed, master holds</span></div>',
    '<div id="lcsends"></div><div class="muted" id="lcsupp"></div>',
    '<div class="st">Identity claim rate &amp; elicitation</div>',
    '<div id="lcident"></div><div class="muted" id="lcelicit"></div>',
    '<div class="st">Retention detail — by tier &amp; by channel (internal bot excluded)</div>',
    '<div class="muted">By tier (free vs paid)</div><div id="rt-tier"></div>',
    '<div class="muted" style="margin-top:10px">By channel (connection ?src= source)</div><div id="rt-channel"></div>',
    '<div class="muted" id="rt-note"></div>',
    '<div class="st">Client activity (24h) — matches the Telegram daily digest</div><div id="client"></div>',
    '<div class="st">Daily timeseries (subscribe clicks + conversions)</div><div id="daily"></div>',
    '<div class="foot" id="foot">—</div>',
  ].join('');

  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta name="robots" content="noindex,nofollow">',
    '<title>Funnel Scoreboard v2 — AlgoVault (internal)</title>',
    '<style>', css, '</style></head><body>',
    body,
    '<script>', js, '</script></body></html>',
  ].join('');
}
