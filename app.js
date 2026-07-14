/* ============================================================
   EDGE v1.1 — terminal de value
   Toutes les compétitions foot (liste dynamique The Odds API)
   Tous les marchés par match : 1X2, O/U, handicap, BTTS,
   double chance, remboursé si nul — value sur chacun.
   Référence marché : Pinnacle (devig proportionnel par marché)
   ============================================================ */
"use strict";

/* ---------- persistance (localStorage + repli mémoire) ---------- */
const memStore = {};
const store = {
  get(k){ try { return localStorage.getItem(k); } catch(e){ return memStore[k] ?? null; } },
  set(k,v){ try { localStorage.setItem(k,v); } catch(e){ memStore[k]=v; } },
  del(k){ try { localStorage.removeItem(k); } catch(e){ delete memStore[k]; } }
};

const STARTER_LEAGUES = [
  { key:"soccer_france_ligue_one",   title:"Ligue 1" },
  { key:"soccer_uefa_champs_league", title:"Champions League" },
  { key:"soccer_epl",                title:"Premier League" },
  { key:"soccer_spain_la_liga",      title:"La Liga" }
];

const REF_BOOK = "pinnacle";
const SNAP_TTL = 24*3600*1000;
const MOVE_THRESHOLD = 0.08;
const EXTRA_MARKETS = "h2h,totals,spreads,btts,double_chance,draw_no_bet";
const MARKET_LABELS = {
  h2h:"Résultat (1X2)", totals:"Plus / Moins de buts", spreads:"Handicap",
  btts:"Les deux équipes marquent", double_chance:"Double chance", draw_no_bet:"Remboursé si nul"
};
const NAME_FR = { "Over":"Plus de", "Under":"Moins de", "Yes":"Oui", "No":"Non", "Draw":"Nul" };

let S = null;
let oddsCache = {};        // { leagueKey: {ts, events:[]} }
let eventMarkets = {};     // { eventId: {ts, data} } — session uniquement
let currentLeague = null;
let betsFilter = "pending";
let ticketCtx = null;

/* ---------- état ---------- */
function defaultState(){
  return {
    apiKey:"", kellyFrac:0.25, valThreshold:0.02,
    bankrolls:[], activeBankroll:null,
    myBooks:[], knownBooks:{},
    myLeagues: STARTER_LEAGUES.slice(),
    allLeagues:{ts:0, list:[]},
    bets:[], snapshots:{},
    creditsLeft:null, creditsUsed:null
  };
}
function load(){
  try { S = JSON.parse(store.get("edge_state_v1")) || defaultState(); }
  catch(e){ S = defaultState(); }
  for (const [k,v] of Object.entries(defaultState())) if (S[k]===undefined) S[k]=v;
  if (!S.myLeagues.length) S.myLeagues = STARTER_LEAGUES.slice();
  try { oddsCache = JSON.parse(store.get("edge_odds_v1")) || {}; } catch(e){ oddsCache = {}; }
}
function save(){ store.set("edge_state_v1", JSON.stringify(S)); }
function saveOdds(){ try { store.set("edge_odds_v1", JSON.stringify(oddsCache)); } catch(e){} }

/* ---------- utilitaires ---------- */
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const fmtE = n => (n<0?"−":"") + Math.abs(n).toFixed(2).replace(".",",") + " €";
const fmtPct = n => (n>=0?"+":"−") + Math.abs(n*100).toFixed(1).replace(".",",") + " %";
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,7);

function toast(msg){
  const t = $("#toast"); t.textContent = msg; t.classList.add("on");
  clearTimeout(t._h); t._h = setTimeout(()=>t.classList.remove("on"), 2400);
}
function fmtWhen(iso){
  const d = new Date(iso), now = new Date();
  const opts = {hour:"2-digit",minute:"2-digit"};
  if (d.toDateString()===now.toDateString()) return "Auj. " + d.toLocaleTimeString("fr-FR",opts);
  if (new Date(now.getTime()+864e5).toDateString()===d.toDateString()) return "Dem. " + d.toLocaleTimeString("fr-FR",opts);
  return d.toLocaleDateString("fr-FR",{weekday:"short",day:"numeric",month:"short"}) + " " + d.toLocaleTimeString("fr-FR",opts);
}
function activeBk(){ return S.bankrolls.find(b=>b.id===S.activeBankroll) || S.bankrolls[0] || null; }
function bkBalance(bk){
  if (!bk) return 0;
  let bal = bk.start;
  for (const b of S.bets){
    if (b.bankrollId!==bk.id) continue;
    if (b.status==="pending") bal -= b.stake;
    else if (b.status==="won") bal += b.stake*(b.odds-1);
    else if (b.status==="lost") bal -= b.stake;
  }
  return bal;
}

/* ---------- value : devig proportionnel par groupe de marché ---------- */
function fairProbs(outcomes){
  const inv = outcomes.map(o => 1/o.price);
  const sum = inv.reduce((a,b)=>a+b,0);
  const out = {};
  outcomes.forEach((o,i)=> out[outcomeKey(o)] = inv[i]/sum);
  return out;
}
function outcomeKey(o){ return o.name + (o.point!=null ? "@"+o.point : ""); }
function kellyStake(bank, p, odds, frac){
  const f = (p*odds - 1)/(odds-1);
  return Math.max(0, bank * frac * f);
}

/* ---------- API ---------- */
function apiGuard(){
  if (!S.apiKey){ toast("Ajoute ta clé API dans Réglages"); switchView("v-set"); return false; }
  return true;
}
function readCredits(r){
  const rem = r.headers.get("x-requests-remaining"), used = r.headers.get("x-requests-used");
  if (rem!==null){ S.creditsLeft = rem; S.creditsUsed = used; renderCredits(); save(); }
}
async function fetchSportsList(force=false){
  if (!apiGuard()) return null;
  if (!force && S.allLeagues.list.length && Date.now()-S.allLeagues.ts < 24*3600*1000) return S.allLeagues.list;
  try{
    const r = await fetch(`https://api.the-odds-api.com/v4/sports?apiKey=${encodeURIComponent(S.apiKey)}`);
    readCredits(r);
    if (!r.ok){ toast("Erreur API ("+r.status+")"); return null; }
    const all = await r.json();
    const soccer = all.filter(s => s.group==="Soccer" && s.active)
      .map(s => ({key:s.key, title:s.title, description:s.description||""}))
      .sort((a,b)=>a.title.localeCompare(b.title,"fr"));
    S.allLeagues = {ts:Date.now(), list:soccer};
    save();
    return soccer;
  }catch(e){ toast("Réseau indisponible"); return null; }
}
async function fetchLeague(key, {silent=false}={}){
  if (!apiGuard()) return null;
  const url = `https://api.the-odds-api.com/v4/sports/${key}/odds?apiKey=${encodeURIComponent(S.apiKey)}&regions=fr,eu&markets=h2h&oddsFormat=decimal`;
  try{
    const r = await fetch(url);
    readCredits(r);
    if (!r.ok){
      if (r.status===401) toast("Clé API invalide");
      else if (r.status===429) toast("Quota API épuisé");
      else if (r.status===422) toast("Compétition indisponible");
      else toast("Erreur API ("+r.status+")");
      return null;
    }
    const events = await r.json();
    oddsCache[key] = { ts: Date.now(), events };
    recordSnapshots(events);
    discoverBooks(events);
    save(); saveOdds();
    if (!silent) toast(events.length + " matchs chargés");
    return events;
  }catch(e){ if (!silent) toast("Réseau indisponible"); return null; }
}
/* Tous les marchés d'un match — appel ciblé, coût maîtrisé :
   si ≤9 books sélectionnés → param bookmakers (+pinnacle) = 1 « région »
   sinon → regions=fr,eu = 2 « régions ». Coût = nb marchés × régions. */
function detailCost(){
  const nMarkets = EXTRA_MARKETS.split(",").length;
  const useBookParam = S.myBooks.length>0 && S.myBooks.length<=9;
  return { credits: nMarkets * (useBookParam?1:2), useBookParam };
}
async function fetchEventMarkets(ev){
  if (!apiGuard()) return null;
  const cached = eventMarkets[ev.id];
  if (cached && Date.now()-cached.ts < 5*60*1000) return cached.data;
  const {useBookParam} = detailCost();
  const sel = useBookParam
    ? "bookmakers=" + encodeURIComponent([REF_BOOK, ...S.myBooks].join(","))
    : "regions=fr,eu";
  const url = `https://api.the-odds-api.com/v4/sports/${ev.sport_key}/events/${ev.id}/odds?apiKey=${encodeURIComponent(S.apiKey)}&${sel}&markets=${EXTRA_MARKETS}&oddsFormat=decimal`;
  try{
    const r = await fetch(url);
    readCredits(r);
    if (!r.ok){ toast("Marchés indisponibles ("+r.status+")"); return null; }
    const data = await r.json();
    eventMarkets[ev.id] = {ts:Date.now(), data};
    discoverBooks([data]);
    return data;
  }catch(e){ toast("Réseau indisponible"); return null; }
}
function discoverBooks(events){
  let added = false;
  for (const ev of events) for (const bm of (ev.bookmakers||[])){
    if (!S.knownBooks[bm.key]){ S.knownBooks[bm.key] = bm.title; added = true; }
  }
  if (added){ save(); renderBooksList(); }
}
function recordSnapshots(events){
  const now = Date.now();
  for (const ev of events){
    const best = bestTrio(ev);
    if (!best) continue;
    const o = {}; for (const k in best) o[k] = best[k].price;
    const arr = S.snapshots[ev.id] || [];
    arr.push({ts:now, o});
    S.snapshots[ev.id] = arr.filter(s => now - s.ts < SNAP_TTL);
  }
  const ids = new Set(events.map(e=>e.id));
  for (const id in S.snapshots) if (!ids.has(id) && S.snapshots[id].every(s=>now-s.ts>SNAP_TTL)) delete S.snapshots[id];
}
function movement(ev){
  const snaps = S.snapshots[ev.id];
  if (!snaps || snaps.length < 2) return null;
  const oldest = snaps[0], latest = snaps[snaps.length-1];
  let maxMove = 0;
  for (const sel in latest.o){
    if (!(sel in oldest.o)) continue;
    const d = (latest.o[sel] - oldest.o[sel]) / oldest.o[sel];
    if (Math.abs(d) > Math.abs(maxMove)) maxMove = d;
  }
  return Math.abs(maxMove) >= MOVE_THRESHOLD ? {pct:maxMove, dir:maxMove>0?1:-1} : null;
}

/* ---------- lecture des structures de cotes ---------- */
function marketOf(bm, key){ return (bm.markets||[]).find(m=>m.key===key); }
function myBookFilter(bm){
  if (bm.key===REF_BOOK) return false;
  return !S.myBooks.length || S.myBooks.includes(bm.key);
}
function bestTrio(ev){
  const best = {};
  for (const bm of (ev.bookmakers||[])){
    if (!myBookFilter(bm)) continue;
    const m = marketOf(bm,"h2h"); if (!m) continue;
    for (const o of m.outcomes){
      if (!best[o.name] || o.price > best[o.name].price)
        best[o.name] = {price:o.price, book:bm.key, bookTitle:bm.title};
    }
  }
  return Object.keys(best).length ? best : null;
}
function refProbsH2h(ev){
  const ref = (ev.bookmakers||[]).find(b=>b.key===REF_BOOK);
  if (!ref) return null;
  const m = marketOf(ref,"h2h");
  if (!m || m.outcomes.length<2) return null;
  return fairProbs(m.outcomes);
}
/* groupes de marché : pour totals/spreads on groupe par ligne (point) */
function groupKeyOf(mktKey, o){
  if (mktKey==="totals") return String(o.point);
  if (mktKey==="spreads") return String(Math.abs(o.point));
  return "-";
}
/* construit, pour un event détaillé :
   { mktKey: { groupKey: { fair:{outKey:p}|null, books:{bookKey:{title, outs:{outKey:price}}}, outcomes:[{name,point,key,label}] } } } */
function buildMarkets(evd){
  const M = {};
  for (const bm of (evd.bookmakers||[])){
    for (const m of (bm.markets||[])){
      if (!(m.key in MARKET_LABELS)) continue;
      M[m.key] = M[m.key] || {};
      // grouper les outcomes de ce book par ligne
      const groups = {};
      for (const o of m.outcomes){
        const g = groupKeyOf(m.key, o);
        (groups[g] = groups[g] || []).push(o);
      }
      for (const [g, outs] of Object.entries(groups)){
        const G = M[m.key][g] = M[m.key][g] || {fair:null, books:{}, outcomes:[]};
        // catalogue des sélections du groupe
        for (const o of outs){
          const k = outcomeKey(o);
          if (!G.outcomes.some(x=>x.key===k))
            G.outcomes.push({key:k, name:o.name, point:o.point!=null?o.point:null});
        }
        if (bm.key===REF_BOOK){
          if (outs.length>=2) G.fair = fairProbs(outs);
        } else if (myBookFilter(bm)){
          G.books[bm.key] = G.books[bm.key] || {title:bm.title, outs:{}};
          for (const o of outs) G.books[bm.key].outs[outcomeKey(o)] = o.price;
        }
      }
    }
  }
  return M;
}
function outcomeLabel(ev, mktKey, o){
  let n = o.name;
  if (n===ev.home_team) n = "1 · "+ev.home_team;
  else if (n===ev.away_team) n = "2 · "+ev.away_team;
  else if (NAME_FR[n]) n = NAME_FR[n];
  else n = n.replace(ev.home_team,"Dom.").replace(ev.away_team,"Ext.").replace("Draw","Nul");
  if (mktKey==="totals" && o.point!=null) n += " "+String(o.point).replace(".",",");
  if (mktKey==="spreads" && o.point!=null) n += " ("+(o.point>0?"+":"")+String(o.point).replace(".",",")+")";
  return n;
}

/* ============================================================
   RENDUS
   ============================================================ */
function renderCredits(){
  const el = $("#credits");
  el.textContent = S.creditsLeft!==null ? `crédits API\n${S.creditsLeft} restants` : "";
  el.style.whiteSpace = "pre";
  const sc = $("#set-credits");
  if (sc) sc.textContent = S.creditsLeft!==null ? `Crédits restants ce mois : ${S.creditsLeft} (utilisés : ${S.creditsUsed})` : "";
}
function renderBkPill(){
  const bk = activeBk();
  $("#bk-amount").textContent = bk ? fmtE(bkBalance(bk)) : "—";
}

/* ----- chips compétitions (mes favorites + bouton +) ----- */
function renderChips(){
  const box = $("#league-chips"); box.innerHTML = "";
  for (const lg of S.myLeagues){
    const b = document.createElement("button");
    b.className = "chip" + (lg.key===currentLeague ? " on":"");
    b.textContent = lg.title;
    b.onclick = async () => {
      currentLeague = lg.key; renderChips();
      const cached = oddsCache[lg.key];
      if (!cached || Date.now()-cached.ts > 10*60*1000){
        $("#match-list").innerHTML = '<div class="loader"><div></div></div>';
        await fetchLeague(lg.key, {silent:true});
      }
      renderMatches();
    };
    box.appendChild(b);
  }
  const plus = document.createElement("button");
  plus.className = "chip";
  plus.textContent = "+ Toutes les compétitions";
  plus.onclick = openLeaguePicker;
  box.appendChild(plus);
}

/* ----- sélecteur de toutes les compétitions ----- */
async function openLeaguePicker(){
  $("#lg-sheet").classList.add("on"); $("#sheet-mask").classList.add("on");
  $("#lg-body").innerHTML = '<div class="loader"><div></div></div>';
  const list = await fetchSportsList();
  if (!list){ $("#lg-body").innerHTML = '<div class="empty">Impossible de charger la liste. Vérifie ta clé API.</div>'; return; }
  renderLeaguePicker(list, "");
  $("#lg-search").value = "";
  $("#lg-search").oninput = e => renderLeaguePicker(list, e.target.value.trim().toLowerCase());
}
function renderLeaguePicker(list, q){
  const box = $("#lg-body"); box.innerHTML = "";
  const filtered = q ? list.filter(l => (l.title+" "+l.description).toLowerCase().includes(q)) : list;
  if (!filtered.length){ box.innerHTML = '<div class="empty">Aucune compétition trouvée</div>'; return; }
  for (const lg of filtered){
    const on = S.myLeagues.some(x=>x.key===lg.key);
    const row = document.createElement("div");
    row.className = "lg-item";
    row.innerHTML = `<div class="lg-name">${esc(lg.title)}<div class="lg-desc">${esc(lg.description)}</div></div>
      <button class="toggle ${on?"on":""}" aria-label="suivre"></button>`;
    row.querySelector(".toggle").onclick = ()=>{
      if (S.myLeagues.some(x=>x.key===lg.key)) S.myLeagues = S.myLeagues.filter(x=>x.key!==lg.key);
      else S.myLeagues.push({key:lg.key, title:lg.title});
      save(); renderChips(); renderLeaguePicker(list, q);
    };
    box.appendChild(row);
  }
}
function closeLeaguePicker(){
  $("#lg-sheet").classList.remove("on");
  if (!$("#sheet").classList.contains("on")) $("#sheet-mask").classList.remove("on");
  if (!currentLeague && S.myLeagues.length) currentLeague = S.myLeagues[0].key;
  renderChips();
}

/* ----- liste des matchs ----- */
function renderMatches(){
  const box = $("#match-list");
  if (!S.myLeagues.length){
    box.innerHTML = `<div class="empty"><div class="e-t">Aucune compétition suivie</div>Ajoute des compétitions avec le bouton « + » ci-dessus.</div>`;
    return;
  }
  const cache = oddsCache[currentLeague];
  $("#last-fetch").textContent = cache ? "Actualisé " + new Date(cache.ts).toLocaleTimeString("fr-FR",{hour:"2-digit",minute:"2-digit"}) : "";
  if (!cache || !cache.events.length){
    box.innerHTML = `<div class="empty"><div class="e-t">Aucun match</div>Actualise pour charger les cotes, ou reviens plus près des journées de match.</div>`;
    return;
  }
  box.innerHTML = "";
  const evs = [...cache.events].sort((a,b)=> new Date(a.commence_time)-new Date(b.commence_time));
  for (const ev of evs) box.appendChild(matchCard(ev));
}

function matchCard(ev){
  const card = document.createElement("div");
  card.className = "match";
  const best = bestTrio(ev);
  const probs = refProbsH2h(ev);
  const mv = movement(ev);
  const lg = S.myLeagues.find(l=>l.key===currentLeague);
  const labels = {[ev.home_team]:"1", "Draw":"N", [ev.away_team]:"2"};

  let trioHtml = "";
  if (best){
    const order = [ev.home_team,"Draw",ev.away_team].filter(n=>best[n]);
    for (const sel of order){
      const b = best[sel];
      const p = probs ? probs[sel] : null;
      const val = p!=null ? b.price*p - 1 : null;
      const hasVal = val!=null && val >= S.valThreshold;
      trioHtml += `
        <button class="q${hasVal?" hasval":""}" data-sel="${esc(sel)}">
          ${hasVal ? `<span class="val">${fmtPct(val)}</span>`:""}
          <div class="lab">${labels[sel]||"?"}</div>
          <div class="odd">${b.price.toFixed(2)}</div>
          <div class="bk">${esc(b.bookTitle)}</div>
        </button>`;
    }
  } else {
    trioHtml = `<div class="tiny" style="grid-column:1/4;text-align:center;padding:6px">Aucune cote chez tes books pour ce match</div>`;
  }
  const mvHtml = mv ? `<span class="move" title="Variation sur 24 h">
      <svg viewBox="0 0 24 24"><path d="${mv.dir>0?"M4 17l6-8 4 4 6-9":"M4 7l6 8 4-4 6 9"}"/></svg>${fmtPct(mv.pct)}</span>` : "";

  card.innerHTML = `
    <div class="head"><span class="lg">${esc(lg?lg.title:"")}</span><span class="when">${fmtWhen(ev.commence_time)}</span></div>
    <div class="teams">${esc(ev.home_team)}<span class="vs">vs</span>${esc(ev.away_team)}${mvHtml}</div>
    <div class="trio">${trioHtml}</div>
    <div class="cmp"></div>`;

  card.querySelectorAll(".q").forEach(q=>{
    q.addEventListener("click", e=>{
      e.stopPropagation();
      const sel = q.dataset.sel, b = best[sel];
      const p = probs ? probs[sel] : null;
      openTicket({ev, mktKey:"h2h", mktLabel:MARKET_LABELS.h2h,
        selName:sel, selPoint:null, label:outcomeLabel(ev,"h2h",{name:sel}),
        book:b.book, bookTitle:b.bookTitle, odds:b.price, p});
    });
  });
  card.addEventListener("click", ()=>{
    const wasOpen = card.classList.contains("open");
    if (!wasOpen) renderCmp(card.querySelector(".cmp"), ev, probs);
    card.classList.toggle("open");
  });
  return card;
}

/* ----- zone dépliée : comparatif 1X2 + bouton tous les marchés ----- */
function renderCmp(box, ev, probs){
  const cost = detailCost();
  box.innerHTML = cmpTableH2h(ev, probs) + `
    <button class="btn ghost loadmkt" data-load="1">Charger tous les marchés <span class="tiny mono">(−${cost.credits} crédits)</span></button>
    <div class="mkt-zone"></div>`;
  bindOddButtons(box, ev);
  box.querySelector("[data-load]").onclick = async e=>{
    e.stopPropagation();
    const btn = e.currentTarget;
    btn.disabled = true; btn.textContent = "Chargement…";
    const evd = await fetchEventMarkets(ev);
    if (!evd){ btn.disabled = false; btn.textContent = "Réessayer"; return; }
    btn.remove();
    renderAllMarkets(box.querySelector(".mkt-zone"), ev, evd);
  };
}
function cmpTableH2h(ev, probs){
  const sels = [ev.home_team,"Draw",ev.away_team];
  const best = {};
  for (const bm of (ev.bookmakers||[])){
    if (!myBookFilter(bm)) continue;
    const m = marketOf(bm,"h2h"); if (!m) continue;
    for (const o of m.outcomes) if (!best[o.name] || o.price>best[o.name]) best[o.name]=o.price;
  }
  const rows = [];
  for (const bm of (ev.bookmakers||[])){
    if (!myBookFilter(bm)) continue;
    const m = marketOf(bm,"h2h"); if (!m) continue;
    const byName = {}; m.outcomes.forEach(o=>byName[o.name]=o.price);
    const tds = sels.map(sel=>{
      const pr = byName[sel];
      if (pr==null) return "<td>—</td>";
      return `<td class="${best[sel]===pr?"best":""}"><button class="oddbtn" data-bk="${esc(bm.key)}" data-bt="${esc(bm.title)}" data-sel="${esc(sel)}" data-o="${pr}" data-mkt="h2h">${pr.toFixed(2)}</button></td>`;
    }).join("");
    rows.push(`<tr><td>${esc(bm.title)}</td>${tds}</tr>`);
  }
  const ref = (ev.bookmakers||[]).find(b=>b.key===REF_BOOK);
  let refRow = "";
  if (ref && probs){
    const m = marketOf(ref,"h2h"); const byName={}; m.outcomes.forEach(o=>byName[o.name]=o.price);
    const tds = sels.map(sel=>{
      const pr = byName[sel], p = probs[sel];
      return `<td>${pr!=null?pr.toFixed(2):"—"}<div class="fair">${p!=null?(p*100).toFixed(0)+" %":""}</div></td>`;
    }).join("");
    refRow = `<tr class="ref"><td>Réf. marché (Pinnacle)</td>${tds}</tr>`;
  }
  return `<table><thead><tr><th>Book</th><th>1 · Dom.</th><th>N · Nul</th><th>2 · Ext.</th></tr></thead>
    <tbody>${refRow}${rows.join("")}</tbody></table>`;
}
function bindOddButtons(scope, ev){
  scope.querySelectorAll(".oddbtn").forEach(btn=>{
    btn.onclick = e=>{
      e.stopPropagation();
      const mktKey = btn.dataset.mkt;
      const name = btn.dataset.sel;
      const point = btn.dataset.pt!==undefined && btn.dataset.pt!=="" ? parseFloat(btn.dataset.pt) : null;
      const p = btn.dataset.p!==undefined && btn.dataset.p!=="" ? parseFloat(btn.dataset.p) : (mktKey==="h2h" ? (refProbsH2h(ev)||{})[name] ?? null : null);
      openTicket({ev, mktKey, mktLabel:MARKET_LABELS[mktKey]||mktKey,
        selName:name, selPoint:point,
        label:outcomeLabel(ev, mktKey, {name, point}),
        book:btn.dataset.bk, bookTitle:btn.dataset.bt,
        odds:parseFloat(btn.dataset.o), p});
    };
  });
}

/* ----- tous les marchés d'un match ----- */
function renderAllMarkets(zone, ev, evd){
  const M = buildMarkets(evd);
  const order = ["totals","double_chance","btts","draw_no_bet","spreads"];
  let html = "";
  for (const mk of order){
    if (!M[mk]) continue;
    const groups = Object.entries(M[mk]).sort((a,b)=>parseFloat(a[0])-parseFloat(b[0]));
    for (const [g, G] of groups){
      if (!Object.keys(G.books).length) continue;
      // meilleure cote + value par sélection
      const cells = G.outcomes.map(oc=>{
        let best = null;
        for (const [bkKey, bk] of Object.entries(G.books)){
          const pr = bk.outs[oc.key];
          if (pr!=null && (!best || pr>best.price)) best = {price:pr, book:bkKey, title:bk.title};
        }
        if (!best) return "";
        const p = G.fair ? G.fair[oc.key] ?? null : null;
        const val = p!=null ? best.price*p-1 : null;
        const hasVal = val!=null && val>=S.valThreshold;
        return `<button class="q${hasVal?" hasval":""}"
            data-mkt="${mk}" data-sel="${esc(oc.name)}" data-pt="${oc.point!=null?oc.point:""}"
            data-o="${best.price}" data-bk="${esc(best.book)}" data-bt="${esc(best.title)}" data-p="${p!=null?p:""}">
          ${hasVal?`<span class="val">${fmtPct(val)}</span>`:""}
          <div class="lab">${esc(outcomeLabel(ev,mk,oc))}</div>
          <div class="odd">${best.price.toFixed(2)}</div>
          <div class="bk">${esc(best.title)}${p!=null?` · ${(p*100).toFixed(0)} %`:""}</div>
        </button>`;
      }).filter(Boolean);
      if (!cells.length) continue;
      const n = G.outcomes.length;
      const pt = (mk==="totals"||mk==="spreads") ? `<span class="pt">ligne ${g.replace(".",",")}</span>` : "";
      html += `<div class="mkt"><div class="mkt-t"><span>${MARKET_LABELS[mk]}</span>${pt}</div>
        <div class="mkt-grid ${n>=3?"c3":"c2"}">${cells.join("")}</div></div>`;
    }
  }
  zone.innerHTML = html || `<div class="tiny" style="margin-top:10px">Aucun marché supplémentaire coté chez tes books pour ce match.</div>`;
  zone.innerHTML += `<div class="tiny" style="margin-top:10px">Meilleure cote affichée par sélection · % = probabilité marché (Pinnacle dévigé) quand disponible. La couverture des marchés varie selon les books.</div>`;
  // brancher les tuiles (utilisent .q → même flux ticket)
  zone.querySelectorAll(".q").forEach(q=>{
    q.addEventListener("click", e=>{
      e.stopPropagation();
      const mkt = q.dataset.mkt, name = q.dataset.sel;
      const point = q.dataset.pt!=="" ? parseFloat(q.dataset.pt) : null;
      const p = q.dataset.p!=="" ? parseFloat(q.dataset.p) : null;
      openTicket({ev, mktKey:mkt, mktLabel:MARKET_LABELS[mkt]||mkt,
        selName:name, selPoint:point, label:outcomeLabel(ev,mkt,{name,point}),
        book:q.dataset.bk, bookTitle:q.dataset.bt, odds:parseFloat(q.dataset.o), p});
    });
  });
}

/* ----- ticket ----- */
function openTicket(ctx){
  ticketCtx = ctx;
  const {ev, label, mktLabel, bookTitle, odds, p} = ctx;
  $("#t-sel").textContent = label + " @ " + odds.toFixed(2);
  $("#t-match").textContent = ev.home_team + " – " + ev.away_team;
  $("#t-book").textContent = bookTitle + " · " + mktLabel;
  $("#t-odds").textContent = odds.toFixed(2);
  $("#t-fair").textContent = p!=null ? (p*100).toFixed(1).replace(".",",")+" %" : "n.d.";
  const val = p!=null ? odds*p-1 : null;
  $("#t-val").textContent = val!=null ? fmtPct(val) : "n.d.";
  $("#t-val").style.color = val!=null && val>=0 ? "var(--gold)" : "var(--txt3)";
  const selBk = $("#t-bankroll"); selBk.innerHTML = "";
  for (const bk of S.bankrolls){
    const o = document.createElement("option");
    o.value = bk.id; o.textContent = `${bk.name} — ${fmtE(bkBalance(bk))}`;
    if (bk.id===S.activeBankroll) o.selected = true;
    selBk.appendChild(o);
  }
  updateKelly();
  $("#t-stake").value = "";
  $("#lg-sheet").classList.remove("on");
  $("#sheet").classList.add("on"); $("#sheet-mask").classList.add("on");
}
function updateKelly(){
  const {p, odds} = ticketCtx || {};
  const bk = S.bankrolls.find(b=>b.id===$("#t-bankroll").value);
  $("#t-kfrac").textContent = {1:"Kelly plein","0.5":"½","0.25":"¼","0.125":"⅛"}[String(S.kellyFrac)] || S.kellyFrac;
  if (p==null || !bk){ $("#t-kelly").textContent = "n.d."; $("#t-kelly-box").onclick=null; return; }
  const k = kellyStake(bkBalance(bk), p, odds, S.kellyFrac);
  $("#t-kelly").textContent = k>0 ? fmtE(k) : "0 € (pas de value)";
  $("#t-kelly-box").onclick = ()=>{ if (k>0) $("#t-stake").value = k.toFixed(2); };
}
function closeTicket(){
  $("#sheet").classList.remove("on"); $("#sheet-mask").classList.remove("on");
  ticketCtx = null;
}
function saveBet(){
  if (!ticketCtx) return;
  const stake = parseFloat($("#t-stake").value);
  if (!(stake>0)){ toast("Entre une mise"); return; }
  const bk = S.bankrolls.find(b=>b.id===$("#t-bankroll").value);
  if (!bk){ toast("Crée une bankroll dans Réglages"); return; }
  if (stake > bkBalance(bk)){ toast("Mise supérieure au solde"); return; }
  const {ev, mktKey, mktLabel, label, book, bookTitle, odds, p} = ticketCtx;
  S.bets.unshift({
    id:uid(), ts:Date.now(), bankrollId:bk.id,
    league: currentLeague, eventId: ev.id,
    match: ev.home_team+" – "+ev.away_team, commence: ev.commence_time,
    market: mktKey, marketLabel: mktLabel,
    selection: label, book, bookTitle, odds, stake,
    pFair: p ?? null, valuePct: p!=null ? odds*p-1 : null,
    status:"pending"
  });
  save(); closeTicket(); renderBkPill(); renderBets();
  toast("Pari enregistré — " + fmtE(stake));
}

/* ----- liste des paris ----- */
function renderBets(){
  const box = $("#bets-list");
  let list = S.bets;
  if (betsFilter==="pending") list = list.filter(b=>b.status==="pending");
  if (betsFilter==="settled") list = list.filter(b=>b.status!=="pending");
  if (!list.length){
    box.innerHTML = `<div class="empty"><div class="e-t">Rien ici</div>${betsFilter==="pending"?"Tape une cote dans l'onglet Cotes pour ouvrir un ticket.":"Aucun pari réglé pour l'instant."}</div>`;
    return;
  }
  box.innerHTML = "";
  for (const b of list){
    const el = document.createElement("div");
    el.className = "bet";
    const stLab = {pending:"EN COURS",won:"GAGNÉ",lost:"PERDU",void:"ANNULÉ"}[b.status];
    const pnl = b.status==="won" ? b.stake*(b.odds-1) : (b.status==="lost" ? -b.stake : 0);
    el.innerHTML = `
      <div class="b-top">
        <div class="grow">
          <div class="b-sel">${esc(b.selection)} <span class="mono" style="color:var(--txt2)">@ ${b.odds.toFixed(2)}</span></div>
          <div class="b-match">${esc(b.match)} · ${esc(b.marketLabel||"1X2")} · ${esc(b.bookTitle)}</div>
        </div>
        <span class="status ${b.status}">${stLab}</span>
      </div>
      <div class="b-meta">
        <span>Mise ${fmtE(b.stake)}</span>
        ${b.valuePct!=null?`<span class="gold">Value ${fmtPct(b.valuePct)}</span>`:""}
        ${b.status!=="pending"?`<span style="color:${pnl>0?"var(--win)":pnl<0?"var(--loss)":"var(--txt3)"}">${pnl>=0?"+":""}${pnl.toFixed(2).replace(".",",")} €</span>`:""}
        <span>${new Date(b.ts).toLocaleDateString("fr-FR",{day:"numeric",month:"short"})}</span>
      </div>
      ${b.status==="pending"?`
      <div class="settle">
        <button class="sw" data-s="won">Gagné</button>
        <button class="sl" data-s="lost">Perdu</button>
        <button class="sv" data-s="void">Annulé</button>
      </div>`:""}`;
    el.querySelectorAll(".settle button").forEach(btn=>{
      btn.onclick = ()=>{
        b.status = btn.dataset.s; b.settledTs = Date.now();
        save(); renderBets(); renderBkPill(); renderStats();
        toast("Pari " + {won:"gagné ✓",lost:"perdu",void:"annulé"}[b.status]);
      };
    });
    box.appendChild(el);
  }
}

/* ----- stats ----- */
function renderStats(){
  const box = $("#stats-body");
  const bk = activeBk();
  const settled = S.bets.filter(b=>b.status==="won"||b.status==="lost");
  if (!settled.length && !S.bets.length){
    box.innerHTML = `<div class="empty"><div class="e-t">Pas encore de données</div>Tes stats apparaîtront après tes premiers paris réglés.</div>`;
    return;
  }
  const staked = settled.reduce((a,b)=>a+b.stake,0);
  const pnl = settled.reduce((a,b)=> a + (b.status==="won"? b.stake*(b.odds-1) : -b.stake), 0);
  const yieldPct = staked>0 ? pnl/staked : 0;
  const hit = settled.length ? settled.filter(b=>b.status==="won").length/settled.length : 0;
  const withVal = S.bets.filter(b=>b.valuePct!=null);
  const avgVal = withVal.length ? withVal.reduce((a,b)=>a+b.valuePct,0)/withVal.length : null;
  const oddsAvg = settled.length ? settled.reduce((a,b)=>a+b.odds,0)/settled.length : 0;

  let sparkHtml = "";
  if (bk){
    const events = S.bets.filter(b=>b.bankrollId===bk.id && (b.status==="won"||b.status==="lost"))
      .sort((a,b)=>(a.settledTs||a.ts)-(b.settledTs||b.ts));
    let bal = bk.start; const pts = [bal];
    for (const b of events){ bal += b.status==="won" ? b.stake*(b.odds-1) : -b.stake; pts.push(bal); }
    if (pts.length>1){
      const min = Math.min(...pts), max = Math.max(...pts), range = (max-min)||1;
      const W=300,H=70,P=4;
      const path = pts.map((v,i)=>{
        const x = P + i*(W-2*P)/(pts.length-1);
        const y = H-P - (v-min)*(H-2*P)/range;
        return (i?"L":"M")+x.toFixed(1)+" "+y.toFixed(1);
      }).join(" ");
      const up = pts[pts.length-1] >= pts[0];
      sparkHtml = `<div class="card"><div style="font-size:10.5px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--txt3)">Bankroll « ${esc(bk.name)} »</div>
        <svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
          <path d="${path}" fill="none" stroke="${up?"var(--win)":"var(--loss)"}" stroke-width="2" stroke-linejoin="round"/>
        </svg>
        <div class="row between"><span class="tiny mono">${fmtE(pts[0])}</span><span class="tiny mono">${fmtE(pts[pts.length-1])}</span></div></div>`;
    }
  }
  // P&L par marché et par book
  function pnlBars(keyFn, title){
    const agg = {};
    for (const b of settled){
      const k = keyFn(b);
      agg[k] = agg[k] || {pnl:0,n:0};
      agg[k].pnl += b.status==="won"? b.stake*(b.odds-1) : -b.stake;
      agg[k].n++;
    }
    const rows = Object.entries(agg).sort((a,b)=>b[1].pnl-a[1].pnl);
    if (!rows.length) return "";
    const maxAbs = Math.max(1, ...rows.map(([,v])=>Math.abs(v.pnl)));
    return `<div class="section-t">${title}</div><div class="card bars">${
      rows.map(([name,v])=>`
        <div class="bar-row">
          <div class="bar-lab">${esc(name)} <span class="tiny">(${v.n})</span></div>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.abs(v.pnl)/maxAbs*100}%;background:${v.pnl>=0?"var(--win)":"var(--loss)"}"></div></div>
          <div class="bar-val" style="color:${v.pnl>=0?"var(--win)":"var(--loss)"}">${v.pnl>=0?"+":""}${v.pnl.toFixed(0)} €</div>
        </div>`).join("")
    }</div>`;
  }
  box.innerHTML = `
    ${sparkHtml}
    <div class="kpis">
      <div class="kpi"><div class="k-lab">P&L net</div><div class="k-val ${pnl>0?"pos":pnl<0?"neg":""}">${pnl>=0?"+":""}${pnl.toFixed(2).replace(".",",")} €</div></div>
      <div class="kpi"><div class="k-lab">Yield</div><div class="k-val ${yieldPct>0?"pos":yieldPct<0?"neg":""}">${fmtPct(yieldPct)}</div></div>
      <div class="kpi"><div class="k-lab">Réussite</div><div class="k-val">${(hit*100).toFixed(0)} %<span class="tiny" style="font-family:var(--body)"> · ${settled.length} réglés</span></div></div>
      <div class="kpi"><div class="k-lab">Value moy. prise</div><div class="k-val gold">${avgVal!=null?fmtPct(avgVal):"—"}</div></div>
      <div class="kpi"><div class="k-lab">Cote moyenne</div><div class="k-val">${oddsAvg?oddsAvg.toFixed(2):"—"}</div></div>
      <div class="kpi"><div class="k-lab">Misé (réglés)</div><div class="k-val">${staked.toFixed(0)} €</div></div>
    </div>
    ${pnlBars(b=>b.marketLabel||"1X2","P&L par marché")}
    ${pnlBars(b=>b.bookTitle,"P&L par bookmaker")}
    <div class="tiny" style="margin-top:14px">La « value moyenne prise » mesure la qualité de tes décisions indépendamment des résultats : positive sur la durée = tu bats le marché.</div>`;
}

/* ----- réglages ----- */
function renderBankrolls(){
  const card = $("#bankrolls-card");
  card.innerHTML = "";
  for (const bk of S.bankrolls){
    const row = document.createElement("div");
    row.className = "set-row";
    const isActive = bk.id===S.activeBankroll;
    row.innerHTML = `
      <div><b>${esc(bk.name)}</b>${isActive?' <span class="tiny" style="color:var(--gold)">· active</span>':""}
        <div class="tiny mono">Solde ${fmtE(bkBalance(bk))} · départ ${fmtE(bk.start)}</div></div>
      <div class="row" style="gap:6px">
        ${!isActive?`<button class="btn small ghost act">Activer</button>`:""}
        <button class="btn small ghost del" style="color:var(--loss)">✕</button>
      </div>`;
    row.querySelector(".act")?.addEventListener("click",()=>{ S.activeBankroll=bk.id; save(); renderBankrolls(); renderBkPill(); });
    row.querySelector(".del").addEventListener("click",()=>{
      if (S.bets.some(b=>b.bankrollId===bk.id)){ toast("Bankroll liée à des paris"); return; }
      S.bankrolls = S.bankrolls.filter(x=>x.id!==bk.id);
      if (S.activeBankroll===bk.id) S.activeBankroll = S.bankrolls[0]?.id ?? null;
      save(); renderBankrolls(); renderBkPill();
    });
    card.appendChild(row);
  }
  const addRow = document.createElement("div");
  addRow.className = "set-row";
  addRow.innerHTML = `
    <input type="text" id="new-bk-name" placeholder="Nom" style="flex:1">
    <input type="number" id="new-bk-start" placeholder="€" inputmode="decimal" style="width:84px">
    <button class="btn small" id="new-bk-add">+</button>`;
  card.appendChild(addRow);
  $("#new-bk-add").onclick = ()=>{
    const name = $("#new-bk-name").value.trim();
    const start = parseFloat($("#new-bk-start").value);
    if (!name || !(start>0)){ toast("Nom et capital requis"); return; }
    const bk = {id:uid(), name, start};
    S.bankrolls.push(bk);
    if (!S.activeBankroll) S.activeBankroll = bk.id;
    save(); renderBankrolls(); renderBkPill();
  };
}
function renderBooksList(){
  const box = $("#books-list");
  if (!box) return;
  const keys = Object.keys(S.knownBooks).filter(k=>k!==REF_BOOK).sort((a,b)=>S.knownBooks[a].localeCompare(S.knownBooks[b]));
  if (!keys.length) return;
  box.innerHTML = "";
  for (const k of keys){
    const row = document.createElement("div");
    row.className = "bkitem";
    row.innerHTML = `<span>${esc(S.knownBooks[k])}</span><button class="toggle ${S.myBooks.includes(k)?"on":""}" aria-label="activer"></button>`;
    row.querySelector(".toggle").onclick = ()=>{
      if (S.myBooks.includes(k)) S.myBooks = S.myBooks.filter(x=>x!==k);
      else S.myBooks.push(k);
      save(); renderBooksList(); renderMatches();
    };
    box.appendChild(row);
  }
  const hint = document.createElement("div");
  hint.className = "tiny"; hint.style.marginTop = "8px";
  hint.textContent = S.myBooks.length
    ? S.myBooks.length+" book(s) sélectionné(s)" + (S.myBooks.length<=9 ? " — coût des marchés réduit de moitié":"")
    : "Aucune sélection = tous les books affichés";
  box.appendChild(hint);
}

/* ---------- navigation ---------- */
function switchView(id){
  $$(".view").forEach(v=>v.classList.toggle("on", v.id===id));
  $$("nav.tabs button").forEach(b=>b.classList.toggle("on", b.dataset.v===id));
  if (id==="v-stats") renderStats();
  if (id==="v-bets") renderBets();
  if (id==="v-set"){ renderBankrolls(); renderBooksList(); $("#set-key").value = S.apiKey; }
}

/* ---------- init ---------- */
function init(){
  load();
  if (!S.bankrolls.length){
    $("#onb").classList.add("on");
    $("#onb-go").onclick = ()=>{
      const key = $("#onb-key").value.trim();
      const name = $("#onb-bkname").value.trim() || "Principale";
      const start = parseFloat($("#onb-bkstart").value) || 100;
      if (key) S.apiKey = key;
      const bk = {id:uid(), name, start};
      S.bankrolls = [bk]; S.activeBankroll = bk.id;
      save();
      $("#onb").classList.remove("on");
      boot();
    };
  } else boot();

  $$("nav.tabs button").forEach(b=> b.onclick = ()=>switchView(b.dataset.v));
  $("#bk-pill").onclick = ()=>switchView("v-set");
  $("#refresh").onclick = async ()=>{
    if (!currentLeague) return;
    $("#match-list").innerHTML = '<div class="loader"><div></div></div>';
    await fetchLeague(currentLeague);
    renderMatches();
  };
  $$("#bets-seg button").forEach(b=> b.onclick = ()=>{
    betsFilter = b.dataset.f;
    $$("#bets-seg button").forEach(x=>x.classList.toggle("on", x===b));
    renderBets();
  });
  $("#t-close").onclick = closeTicket;
  $("#sheet-mask").onclick = ()=>{ closeTicket(); closeLeaguePicker(); };
  $("#t-save").onclick = saveBet;
  $("#t-bankroll").onchange = updateKelly;
  $("#lg-close").onclick = closeLeaguePicker;
  $("#set-key").addEventListener("change", e=>{ S.apiKey = e.target.value.trim(); save(); toast("Clé enregistrée"); });
  $("#kelly-frac").onchange = e=>{ S.kellyFrac = parseFloat(e.target.value); save(); };
  $("#val-threshold").onchange = e=>{ S.valThreshold = parseFloat(e.target.value); save(); renderMatches(); };
  $("#export-btn").onclick = ()=>{
    const blob = new Blob([JSON.stringify(S,null,2)],{type:"application/json"});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "edge-export-"+new Date().toISOString().slice(0,10)+".json";
    a.click(); URL.revokeObjectURL(a.href);
  };
  $("#wipe-btn").onclick = ()=>{
    if (!confirm("Effacer toutes les données EDGE ? Cette action est irréversible.")) return;
    store.del("edge_state_v1"); store.del("edge_odds_v1");
    location.reload();
  };
}
function boot(){
  $("#kelly-frac").value = String(S.kellyFrac);
  $("#val-threshold").value = String(S.valThreshold);
  renderCredits(); renderBkPill();
  currentLeague = S.myLeagues[0]?.key ?? null;
  renderChips();
  renderMatches();
  const c = currentLeague ? oddsCache[currentLeague] : null;
  if (S.apiKey && currentLeague && (!c || Date.now()-c.ts > 10*60*1000)){
    $("#match-list").innerHTML = '<div class="loader"><div></div></div>';
    fetchLeague(currentLeague,{silent:true}).then(renderMatches);
  }
}
if ("serviceWorker" in navigator){
  window.addEventListener("load", ()=> navigator.serviceWorker.register("sw.js").catch(()=>{}));
}
document.addEventListener("DOMContentLoaded", init);
