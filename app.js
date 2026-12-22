/* Orecchio meccanico: interfaccia dell'app installabile.
   - Registra dal microfono (campioni grezzi, senza filtri del telefono) o legge un file audio o video.
   - engine.js misura il suono; yamnet.js lo fa ascoltare a un modello addestrato; kb.js mette insieme i due ascolti
     e stima le cause con regole e probabilità. Tutto sul telefono, senza rete.
   - llm.js (facoltativo) aggiunge un modello linguistico locale per leggere la descrizione e spiegare il risultato. */
(() => {
"use strict";
const KB = window.KB, NoiseEngine = window.NoiseEngine;
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
const itNum = (x, d = 0) => Number(x).toLocaleString("it-IT", { maximumFractionDigits: d });
const fmtHz = f => f >= 1000 ? itNum(f / 1000, 1) + " kHz" : itNum(f) + " Hz";

// ---------- registro (1.5.1): che cosa fa l'app, passo per passo. Solo in memoria, per chi vuole capire. ----------
const REG = [], REG_MAX = 400, REG_CAT = { avvio: "AVVIO", audio: "AUDIO", misure: "MISURE", modello: "MODELLO", fusione: "FUSIONE", testo: "TESTO", indizi: "INDIZI", cause: "CAUSE", ia: "IA", archivio: "ARCHIVIO" };
const pc = x => Math.round(x * 100) + "%";
const fatt = lr => lr >= 1 ? "×" + itNum(lr, 1) : "÷" + itNum(1 / lr, 1);
const oraIt = t => t.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
function log(cat, testo) { REG.push({ t: new Date(), cat, testo }); if (REG.length > REG_MAX) REG.shift(); renderLog(); }
function renderLog() {
  const ol = document.getElementById("log"); if (!ol) return;
  document.getElementById("log-n").textContent = REG.length;
  if (!document.getElementById("log-box").open) return;
  ol.replaceChildren.apply(ol, REG.map(r => { const li = el("li"); li.appendChild(el("time", "", oraIt(r.t))); li.appendChild(el("b", "", REG_CAT[r.cat] || r.cat)); li.appendChild(document.createTextNode(r.testo)); return li; }));
  ol.scrollTop = ol.scrollHeight;
}
const testoLog = () => REG.map(r => oraIt(r.t) + " [" + (REG_CAT[r.cat] || r.cat) + "] " + r.testo).join("\n");
const REC_MAX = 45, FILE_MAX = 90, FS = 32000, STORE = "orecchio-stato-1", STORE_AI = "orecchio-ia-1", STORE_INST = "orecchio-install-1";
const GROUP_COLORS = ["#FF7A33", "#4DD0E1", "#B197FC", "#A9E34B"], EL_COLOR = "#8D99A6", NOISE_COLOR = "#5F6E7D";
// Da dove viene una risposta: u = l'hai toccata tu, t = letta nel testo, ia = proposta dall'IA. Vince sempre la tua.
const PRI = { u: 3, t: 2, ia: 1 }, SRC_LABEL = { t: "dal testo", ia: "dall'IA" };
// Dentro un'altra pagina (per esempio l'anteprima in Claude) microfono, installazione e IA locale non sono permessi: lì restano regole e file.
const INCORNICIATA = (() => { try { return window.self !== window.top; } catch (e) { return true; } })();
const HINT_REC = INCORNICIATA ? "Anteprima: qui il microfono non è permesso. Carica un video o un audio fatto col telefono. Nell'app installata c'è anche il tasto Registra."
  : "Telefono fermo e vicino al rumore, 10–30 secondi, senza parlare. Da fermo o con un passeggero che registra: mai mentre guidi.";

// ---------- stato (JSON semplice: sopravvive alla chiusura dell'app; l'audio no) ----------
const blank = () => ({ veh: "a", tipo: null, quando: {}, zona: null, saltate: {}, descrizione: "", audio: null, spet: null, eventi: [], gruppi: [], legenda: [], mainHz: null, note: [], durata: 0, spiegazione: "", firmaDiag: "", impronta: null });
let S = blank();
function save() {
  try { localStorage.setItem(STORE, JSON.stringify(S)); }
  catch (e) { try { localStorage.setItem(STORE, JSON.stringify(Object.assign({}, S, { spet: null, eventi: [] }))); } catch (e2) { /* memoria non disponibile */ } }
}
function load() {
  try {
    const j = JSON.parse(localStorage.getItem(STORE) || "null");
    if (j && typeof j === "object" && KB.VEICOLI.some(v => v.id === j.veh)) S = Object.assign(blank(), j);
  } catch (e) { S = blank(); }
}
const nomeTipo = id => (KB.TIPI.find(t => t.id === id) || {}).n || "";
const nomeZona = id => { const z = KB.ZONE.find(q => q.id === id) || {}; return (KB.isMoto(S.veh) && z.nm) || z.n || ""; };

// ---------- dalle risposte alle prove per il motore ----------
function applicabile(fid) { const F = KB.FEAT[fid]; return !!F && !F.auto && KB.okVeicolo(F.v, S.veh); }
function buildEv() {
  const f = {};
  // Se hai acceso almeno una casella, quelle lasciate spente valgono come un "no" debole.
  const anyYes = Object.keys(S.quando).some(k => applicabile(k) && KB.FEAT[k].chip && S.quando[k].v === 1);
  Object.keys(KB.FEAT).forEach(fid => {
    if (!applicabile(fid)) return;
    const F = KB.FEAT[fid], q = S.quando[fid];
    if (F.dopo && !(f[F.dopo] && f[F.dopo].v === 1 && f[F.dopo].w === 1)) return;
    if (q && (q.v === 1 || q.v === 0)) f[fid] = { v: q.v, w: 1 };
    else if (anyYes && F.chip && !S.saltate[fid]) f[fid] = { v: 0, w: 0.3 };
  });
  // Per un rumore che compare sterzando, "anche da fermo" e "sterzando da fermo" sono la stessa osservazione:
  // la conto una volta sola, nella forma più precisa, e non la chiedo due volte.
  const nascoste = {}, certo = k => f[k] && f[k].w === 1;
  if (certo("sterzo") && f.sterzo.v === 1 && applicabile("sterzo_fermo")) {
    if (!certo("sterzo_fermo") && certo("fermo")) f.sterzo_fermo = { v: f.fermo.v, w: 1 };
    delete f.fermo; nascoste.fermo = true;
  }
  if (S.audio && S.audio.sicuro && S.audio.regolare) f.a_regolare = S.audio.regolare;
  let tipo = null;
  if (S.tipo && S.tipo.id) tipo = KB.tipoScelto(S.tipo.id);
  else if (S.audio && S.audio.sicuro && S.audio.tipo) tipo = S.audio.tipo;
  const zona = S.zona && S.zona.id && KB.zoneDi(S.veh).some(z => z.id === S.zona.id) ? S.zona.id : null;
  // punteggi del modello dei guasti (dalla 1.3): contano solo se dalle caselle si capisce la situazione, lo decide kb.js
  const g = S.audio && S.audio.guasti, guasti = g && KB.GUASTI.classi.every(c => typeof g[c] === "number") ? KB.GUASTI.classi.map(c => g[c]) : null;
  const novita = S.audio && typeof S.audio.novita === "number" ? S.audio.novita : null; // rilevatore "non è un guasto che conosco" (1.4)
  const andamento = S.audio && S.audio.andamento ? S.audio.andamento : null; // andamento nel tempo letto dal suono (1.5)
  return { tipo, zona, andamento, f, nascoste, guasti, novita };
}
const haProve = ev => !!(ev.tipo || ev.zona || ev.andamento || Object.keys(ev.f).some(k => k !== "a_regolare" && ev.f[k].w >= 0.6));

// Unisce le risposte lette dal testo o proposte dall'IA, senza mai scavalcare quelle con priorità più alta.
function dropSrc(src) {
  Object.keys(S.quando).forEach(k => { if (S.quando[k].src === src) delete S.quando[k]; });
  if (S.tipo && S.tipo.src === src) S.tipo = null;
  if (S.zona && S.zona.src === src) S.zona = null;
}
function merge(parsed, src) {
  dropSrc(src);
  const can = cur => !cur || PRI[cur.src] < PRI[src];
  Object.keys(parsed.f || {}).forEach(fid => { if (KB.FEAT[fid] && !KB.FEAT[fid].auto && can(S.quando[fid])) S.quando[fid] = { v: parsed.f[fid] ? 1 : 0, src }; });
  if (parsed.tipo && nomeTipo(parsed.tipo) && can(S.tipo)) S.tipo = { id: parsed.tipo, src };
  if (parsed.zona && can(S.zona)) S.zona = { id: parsed.zona, src };
}
let firmaTesto = "";
function rileggi() {
  const parsed = KB.leggiDescrizione(S.descrizione, S.veh); merge(parsed, "t");
  const voci = Object.keys(parsed.f || {}).filter(f => KB.FEAT[f]).map(f => parsed.f[f] ? KB.FEAT[f].si : KB.FEAT[f].no);
  if (parsed.tipo && nomeTipo(parsed.tipo)) voci.unshift("tipo: " + nomeTipo(parsed.tipo).toLowerCase());
  if (parsed.zona) voci.push("zona: " + nomeZona(parsed.zona).toLowerCase());
  const firma = S.descrizione.trim() ? voci.join(" · ") || "-" : "";
  if (firma !== firmaTesto) { firmaTesto = firma; if (firma) log("testo", "Cerco parole chiave nella descrizione (regole fisse, nessuna IA): " + (voci.length ? voci.join("; ") + ". Le caselle corrispondenti si accendono «dal testo»." : "nessuna parola chiave riconosciuta.")); }
}
// Le caselle che hai spento a mano restano spente finché non riscrivi la descrizione.
function unstick() {
  Object.keys(S.quando).forEach(k => { if (S.quando[k].v === null) delete S.quando[k]; });
  if (S.tipo && !S.tipo.id) S.tipo = null;
  if (S.zona && !S.zona.id) S.zona = null;
}

// ---------- caselle ----------
function chip(label, pressed, key, onClick, opts) {
  opts = opts || {};
  const b = el("button", "chip" + (opts.no ? " no" : "")); b.type = "button"; b.dataset.k = key;
  b.setAttribute("aria-pressed", pressed ? "true" : "false");
  b.appendChild(document.createTextNode(label));
  if (opts.src) b.appendChild(el("span", "src", opts.src));
  b.addEventListener("click", onClick);
  return b;
}
const fill = (node, kids) => node.replaceChildren.apply(node, kids);

function renderVeicoli() {
  fill($("veicoli"), KB.VEICOLI.map(v => chip(v.n, v.id === S.veh, "v:" + v.id, () => {
    if (S.veh === v.id) return;
    S.veh = v.id;
    if (S.zona && S.zona.id && !KB.zoneDi(S.veh).some(z => z.id === S.zona.id)) S.zona = null;
    rileggi(); update();
  })));
}
function renderTipi() {
  const aud = S.audio && S.audio.sicuro ? S.audio.suggerito : null, mio = S.tipo && S.tipo.id;
  fill($("tipi"), KB.TIPI.map(t => {
    const mine = mio === t.id, sug = !mio && aud === t.id;
    return chip(t.n, mine || sug, "t:" + t.id, () => { S.tipo = mine ? { id: null, src: "u" } : { id: t.id, src: "u" }; update(); },
      { src: mine && S.tipo.src !== "u" ? SRC_LABEL[S.tipo.src] : sug ? (S.audio.incerto ? "dall'audio, incerto" : "dall'audio") : "" });
  }));
}
function renderQuando() {
  fill($("quando"), Object.keys(KB.FEAT).filter(fid => applicabile(fid) && KB.FEAT[fid].chip).map(fid => {
    const q = S.quando[fid], v = q ? q.v : null;
    return chip(KB.FEAT[fid].chip, v === 1, "q:" + fid, () => { S.quando[fid] = { v: v === 1 ? null : 1, src: "u" }; delete S.saltate[fid]; update(); },
      { no: v === 0, src: v === 0 ? "hai detto no" : v === 1 && q.src !== "u" ? SRC_LABEL[q.src] : "" });
  }));
  const zid = S.zona && S.zona.id;
  fill($("zone"), KB.zoneDi(S.veh).map(z => {
    const on = zid === z.id;
    return chip(nomeZona(z.id), on, "z:" + z.id, () => { S.zona = on ? { id: null, src: "u" } : { id: z.id, src: "u" }; delete S.saltate.zona; update(); },
      { src: on && S.zona.src !== "u" ? SRC_LABEL[S.zona.src] : "" });
  }));
}
function renderDescHint() {
  const parts = [];
  Object.keys(S.quando).forEach(fid => { const q = S.quando[fid]; if (q.src !== "u" && applicabile(fid) && q.v !== null) parts.push(q.v ? KB.FEAT[fid].si : KB.FEAT[fid].no); });
  if (S.tipo && S.tipo.id && S.tipo.src !== "u") parts.push(nomeTipo(S.tipo.id).toLowerCase());
  if (S.zona && S.zona.id && S.zona.src !== "u") parts.push("zona " + nomeZona(S.zona.id).toLowerCase());
  $("desc-hint").textContent = parts.length ? "Ho capito: " + parts.join(" · ") + ". Se sbaglio, correggi nelle caselle qui sotto."
    : S.descrizione.trim().length > 12 ? "Non ho riconosciuto condizioni precise: scegli dalle caselle qui sotto."
      : "Scrivi come parli: capisco da solo quando succede.";
  const n = Object.keys(S.quando).filter(k => applicabile(k) && S.quando[k].v !== null).length + (S.tipo && S.tipo.id ? 1 : 0) + (S.zona && S.zona.id ? 1 : 0);
  $("caselle-n").textContent = n ? n + (n === 1 ? " scelta" : " scelte") : "";
}

// ---------- risultati ----------
const TAPE_MIX = [100, 82, 66, 52, 40, 30];
const URG_TITOLO = { tranquillo: "Puoi stare tranquillo", presto: "Fallo controllare presto", fermati: "Non usare il veicolo" };
let lastDiag = null, lastEv = null;
// Riquadro "Dal solo suono" (1.5): le famiglie calcolate con i soli indizi venuti dall'audio, senza zona né risposte.
// Così si vede che cosa dice il suono da solo, anche dopo che le risposte hanno stretto la classifica qui sotto.
function renderFamiglie() {
  const tipoAudio = S.audio && S.audio.sicuro && S.audio.tipo ? S.audio.tipo : null, and = S.audio && S.audio.andamento ? S.audio.andamento : null;
  const box = $("fam"); box.hidden = !(tipoAudio || and);
  if (box.hidden) return;
  const r = KB.famiglie(S.veh, { tipo: tipoAudio, andamento: and, f: {} }), top = r.famiglie.slice(0, 3);
  const nomeAnd = and ? KB.ANDAMENTI.slice().sort((a, b) => and[b.id] - and[a.id])[0].n : "";
  $("fam-v").textContent = r.sicura ? "Il suono fa pensare a: " + top[0].nome.toLowerCase() + "." : "Dal solo suono non riesco a dire che parte è: servono le risposte qui sotto.";
  fill($("fam-l"), top.map(f => {
    const li = el("li"); li.appendChild(el("b", "", f.nome)); li.appendChild(el("span", "", f.prob + "%"));
    const bar = el("i"); bar.style.setProperty("--w", Math.min(100, f.prob) + "%"); li.appendChild(bar);
    li.appendChild(el("small", "", "per esempio: " + f.cause.slice(0, 2).join("; ").toLowerCase())); return li;
  }));
  $("fam-n").textContent = "Indizi usati: " + [tipoAudio ? "tipo di rumore" : "", and ? "andamento nel tempo (" + nomeAnd + ")" : ""].filter(Boolean).join(" e ") +
    ". Il suono da solo arriva al più alla famiglia: il componente preciso lo dicono le risposte e il controllo in officina.";
}
function riga(etichetta, testo) { const p = el("p"); p.appendChild(el("b", "", etichetta)); p.appendChild(document.createTextNode(testo)); return p; }
function risposta(fid, v) { S.quando[fid] = { v, src: "u" }; delete S.saltate[fid]; update(); }
// ---------- "Come ci sono arrivato" (1.6): chi ha fatto cosa e il calcolo un indizio alla volta ----------
let tutteCause = false, causaCalc = null; const causeAperte = new Set();
const FONTE = { u: ["f-tu", "tu"], t: ["f-testo", "dal testo"], ia: ["f-ia", "IA"], suono: ["f-suono", "suono"], calc: ["f-calc", ""] };
// Le caselle accese dall'IA, e la stessa stima rifatta senza di esse: è l'effetto vero dell'IA sulle percentuali.
function vociIA() {
  const L = Object.keys(S.quando).filter(k => S.quando[k].src === "ia" && S.quando[k].v !== null && applicabile(k)).map(k => S.quando[k].v ? KB.FEAT[k].si : KB.FEAT[k].no);
  if (S.tipo && S.tipo.src === "ia" && S.tipo.id) L.push("rumore: " + nomeTipo(S.tipo.id).toLowerCase());
  if (S.zona && S.zona.src === "ia" && S.zona.id) L.push("zona: " + nomeZona(S.zona.id).toLowerCase());
  return L;
}
function senzaIA(id) {
  const vero = S;
  try {
    S = Object.assign({}, vero, { quando: Object.assign({}, vero.quando) }); dropSrc("ia");
    const x = KB.percorso(S.veh, buildEv(), id); return Math.round(x[x.length - 1].p * 100);
  } finally { S = vero; }
}
function apriIA() { $("card-ai").open = true; $("card-ai").scrollIntoView({ behavior: "smooth", block: "start" }); }
function renderCome(ev, d) {
  const vere = d.cause.filter(c => c.id !== "altro").slice(0, 3);
  $("sec-come").hidden = !vere.length; if (!vere.length) return;
  const c = vere.find(x => x.id === causaCalc) || vere[0];
  const chi = (fonte, titolo, testo) => { const li = el("li", FONTE[fonte][0]); li.appendChild(el("b", "", titolo)); li.appendChild(el("p", "", testo)); return li; };
  const A = S.audio, usatoSuono = !!(A && A.sicuro && A.suggerito), corretto = S.tipo && S.tipo.id;
  const orecchio = chi("suono", "1. L'orecchio: IA che ascolta", !A ? "Non ha lavorato: manca una registrazione."
    : !usatoSuono ? "Ha ascoltato, ma non è sicura del tipo di rumore: su questo non la uso."
      : "Ha sentito: " + nomeTipo(A.suggerito).toLowerCase() + (typeof A.prob === "number" ? ", sicura al " + pc(A.prob) : "") + "." + (corretto ? " Conta però il tipo indicato da te o dal racconto: " + nomeTipo(corretto).toLowerCase() + "." : ""));
  const iaV = vociIA(); let tIA;
  if (iaV.length) { const s0 = senzaIA(c.id); tIA = "Dal racconto ha capito: " + iaV.join("; ") + ". Effetto su «" + c.nome + "»: " + s0 + "% senza IA, " + c.prob + "% con l'IA."; }
  else if (!AI.on) tIA = "Spenta. Al suo posto cerco parole note nel racconto, come «freno» o «buche».";
  else if (S.iaLetto) tIA = "Ha letto il racconto, ma non ha aggiunto niente a quello che sapevo già.";
  else tIA = "Accesa, ma non ancora usata per i dati. Scrivi il racconto e tocca «Fai leggere all'IA».";
  const lettrice = chi("ia", "2. La lettrice: IA che capisce le frasi", tIA);
  if (!AI.on && navigator.gpu && !INCORNICIATA) { const b = el("button", "btn", "Attiva l'IA"); b.type = "button"; b.dataset.k = "ia-apri"; b.addEventListener("click", apriIA); lettrice.appendChild(b); }
  const conto = chi("calc", "3. Il calcolo: nessuna IA", "Confronta gli indizi con le schede di " + KB.causeDi(S.veh).length + " guasti e dà le percentuali. A parità di indizi il risultato è sempre lo stesso.");
  fill($("chi"), [orecchio, lettrice, conto]);

  fill($("calc-cause"), vere.map(x => chip(x.nome, x.id === c.id, "calc:" + x.id, () => { causaCalc = x.id; update(); })));
  const passi = KB.percorso(S.veh, ev, c.id), srcDi = o => o && FONTE[o.src] ? o.src : "u";
  const migliore = o => Object.keys(o).sort((a, b) => o[b] - o[a])[0];
  const righe = passi.map((q, i) => {
    let t = "", f = "calc";
    if (q.k === "inizio") t = "Partenza: quanto è comune questo guasto";
    else if (q.k === "tipo") { t = "Rumore: " + nomeTipo(S.tipo && S.tipo.id ? S.tipo.id : A.suggerito).toLowerCase(); f = S.tipo && S.tipo.id ? srcDi(S.tipo) : "suono"; }
    else if (q.k === "andamento") { t = "Andamento: " + (KB.ANDAMENTI.find(z => z.id === migliore(ev.andamento)) || {}).n; f = "suono"; }
    else if (q.k === "zona") { t = "Zona: " + nomeZona(ev.zona).toLowerCase(); f = srcDi(S.zona); }
    else if (q.k === "f") { t = q.v ? KB.FEAT[q.fid].si : KB.FEAT[q.fid].no; t = t.charAt(0).toUpperCase() + t.slice(1); f = q.fid === "a_regolare" ? "suono" : srcDi(S.quando[q.fid]); }
    else if (q.k === "spente") t = "Caselle lasciate spente: valgono un «no» leggero";
    else if (q.k === "guasti") { t = "Il suono confrontato con guasti registrati"; f = "suono"; }
    const ultimo = i === passi.length - 1, val = ultimo ? c.prob : Math.round(q.p * 100), prima = i ? Math.round(passi[i - 1].p * 100) : val, delta = val - prima;
    const li = el("li", FONTE[f][0] + (ultimo ? " fine" : "")), sp = el("span", "", t); if (FONTE[f][1]) sp.appendChild(el("small", "", FONTE[f][1])); li.appendChild(sp);
    const b = el("b"); if (i) b.appendChild(el("em", delta > 0 ? "su" : delta < 0 ? "giu" : "", delta > 0 ? "+" + delta : delta < 0 ? "−" + -delta : "=")); b.appendChild(document.createTextNode(val + "%")); li.appendChild(b);
    const bar = el("i"); bar.style.setProperty("--w", val + "%"); li.appendChild(bar); return li;
  });
  fill($("calc"), righe);
  $("calc-n").textContent = "Ogni riga aggiunge un indizio e rifà la stima: la percentuale sale se l'indizio è tipico di questo guasto, scende se è più tipico di altri. L'ultima riga è il risultato finale.";
}
const SRC_LOG = { u: "scelto da te", t: "letto nel testo", ia: "proposto dall'IA" };
let firmaLog = "";
function logIndizi(ev, d, qs) {
  const veh = KB.VEICOLI.find(v => v.id === S.veh), L = [];
  L.push("veicolo: " + (veh ? veh.n : S.veh).toLowerCase() + " (" + KB.causeDi(S.veh).length + " cause possibili)");
  if (S.tipo && S.tipo.id) L.push("tipo: " + nomeTipo(S.tipo.id).toLowerCase() + " (" + (SRC_LOG[S.tipo.src] || "scelto") + ")");
  else if (ev.tipo && S.audio && S.audio.suggerito) L.push("tipo: " + nomeTipo(S.audio.suggerito).toLowerCase() + " (dal suono" + (typeof S.audio.fiducia === "number" ? ", peso " + pc(S.audio.fiducia) : "") + ")");
  if (ev.zona) L.push("zona: " + nomeZona(ev.zona).toLowerCase() + " (" + (SRC_LOG[S.zona && S.zona.src] || "scelta") + ")");
  if (ev.andamento) { const b = Object.keys(ev.andamento).sort((x, y) => ev.andamento[y] - ev.andamento[x])[0], a = KB.ANDAMENTI.find(q => q.id === b); L.push("andamento: " + (a ? a.n : b) + " (dal suono)"); }
  const deboli = [];
  Object.keys(ev.f).forEach(fid => {
    const F = KB.FEAT[fid], e = ev.f[fid]; if (!F) return;
    if (fid === "a_regolare" && ev.andamento) return;
    if (fid !== "a_regolare" && e.w < 1) { deboli.push((F.chip || fid).toLowerCase()); return; }
    L.push((e.v ? F.si : F.no) + " (" + (fid === "a_regolare" ? "dal suono" : SRC_LOG[S.quando[fid] && S.quando[fid].src] || "risposta") + ")");
  });
  if (deboli.length) L.push("caselle lasciate spente, contano come un «no» debole: " + deboli.join(", "));
  const g = KB.probGuasti(S.veh, ev);
  if (g) L.push("modello dei guasti usato: " + g.classi.map(c => [c, g.p[c]]).sort((x, y) => y[1] - x[1]).slice(0, 2).map(x => (KB.GUASTI.nomi[x[0]] || x[0]) + " " + pc(x[1])).join(", "));
  else if (ev.guasti) L.push("modello dei guasti calcolato ma non usato (dalle caselle non si capisce se è frenata, minimo o avviamento)");
  const top = d.cause.filter(c => c.id !== "altro").slice(0, 4).map(c => c.nome + " " + c.prob + "%");
  const altro = d.cause.find(c => c.id === "altro");
  const contr = d.cause[0] && d.cause[0].id !== "altro" ? KB.contributi(S.veh, ev, d.cause[0].id).filter(i => i.lr >= 1.15 || i.lr <= 0.87).slice(0, 6).map(i => i.testo + " " + fatt(i.lr)) : [];
  const dom = qs.length ? qs[0].testo : "";
  const firma = L.join("|") + "#" + top.join("|") + "#" + dom;
  if (firma === firmaLog) return; firmaLog = firma;
  log("indizi", "Indizi usati: " + L.join("; ") + ".");
  log("cause", "Ogni causa parte dalla sua frequenza; ogni indizio la moltiplica per quanto è tipico di lei rispetto alle altre; poi tutto viene riportato a 100%. Risultato: " + top.join(", ") + (altro ? ", altre " + altro.prob + "%" : "") + ". Affidabilità " + d.fiducia + " (" + d.prove + " indizi)."
    + (contr.length ? " Perché «" + d.cause[0].nome + "» è in testa: " + contr.join("; ") + "." : "")
    + (dom ? " Prossima domanda proposta (quella che separa meglio le cause in testa): «" + dom + "»" : ""));
}
function renderResults() {
  const ev = buildEv(), ok = haProve(ev);
  $("sec-cause").hidden = $("sec-officina").hidden = !ok;
  if (!ok) { lastDiag = lastEv = null; $("sec-domande").hidden = true; $("sec-ai").hidden = true; $("sec-come").hidden = true; if (firmaLog !== "vuoto") { firmaLog = "vuoto"; log("indizi", "Nessun indizio ancora: servono una registrazione, un tipo di rumore o una risposta. Finché non ce ne sono, non calcolo le cause."); } return; }
  const d = KB.diagnosi(S.veh, ev); lastDiag = d; lastEv = ev;

  fill($("tape"), d.cause.filter(c => c.prob >= 1).map((c, i) => {
    const s = el("i", "", c.prob >= 9 ? String(c.prob) : ""); s.style.flex = "0 0 " + c.prob + "%"; s.title = c.nome + " " + c.prob + "%";
    if (c.id === "altro") s.style.background = "#6B7885";
    else { s.style.background = "#C2410C"; s.style.background = "color-mix(in srgb, #C2410C " + TAPE_MIX[Math.min(i, 5)] + "%, #2B1608)"; }
    return s;
  }));
  $("tape").setAttribute("aria-label", "Ripartizione: " + d.cause.map(c => c.nome + " " + c.prob + "%").join(", "));

  fill($("cause"), d.cause.map((c, i) => {
    const li = el("li"); li.hidden = !tutteCause && (i >= 3 || c.id === "altro"); li.appendChild(el("span", "rk", String(i + 1)));
    const head = el("div"); head.appendChild(el("h3", "", c.nome));
    if (c.gravita) head.appendChild(el("span", "tag " + c.gravita, "gravità " + c.gravita));
    li.appendChild(head);
    const pct = el("span", "pct", String(c.prob)); pct.appendChild(el("small", "", "%")); li.appendChild(pct);
    const det = el("div", "det");
    if (c.torna.length) det.appendChild(riga("Torna", c.torna.join("; ")));
    if (c.non_torna.length) det.appendChild(riga("Non torna", c.non_torna.join("; ")));
    if (c.verifica) det.appendChild(riga("Per capirlo", c.verifica));
    if (c.id === "altro") det.appendChild(el("p", "", "Cause meno comuni, o che questa base non conosce."));
    if (det.childNodes.length) {
      const dd = el("details"); dd.open = causeAperte.has(c.id); dd.addEventListener("toggle", () => { if (dd.open) causeAperte.add(c.id); else causeAperte.delete(c.id); });
      dd.appendChild(el("summary", "", c.id === "altro" ? "Che cosa vuol dire" : "Perché, e come capirlo")); dd.appendChild(det); li.appendChild(dd);
    }
    return li;
  }));
  const viste = d.cause.filter((c, i) => i < 3 && c.id !== "altro"), resto = 100 - viste.reduce((t, c) => t + c.prob, 0);
  $("cause-tutte").hidden = d.cause.length <= viste.length; $("cause-tutte").textContent = tutteCause ? "Mostra solo le prime" : "Altre cause: " + resto + "% in tutto. Mostrale";
  const c0 = d.cause[0], c1 = d.cause[1] && d.cause[1].id !== "altro" ? d.cause[1] : null, nome0 = c0.nome.toLowerCase();
  $("verdetto").textContent = c0.id === "altro" ? "Non ho abbastanza elementi: dimmi qualcosa in più."
    : c0.prob < 25 ? "È presto per dirlo. Per ora la più probabile è: " + nome0 + ", ma solo al " + c0.prob + "%."
    : c1 && c0.prob - c1.prob < 10 ? "Due cause quasi alla pari: " + nome0 + " (" + c0.prob + "%) e " + c1.nome.toLowerCase() + " (" + c1.prob + "%)."
    : (c0.prob >= 55 && d.fiducia !== "bassa" ? "Molto probabilmente: " : "La più probabile: ") + nome0 + " (" + c0.prob + "%).";
  try { renderCome(ev, d); } catch (e) { $("sec-come").hidden = true; }
  renderFamiglie();
  const tg = KB.testoGuasti(S.veh, ev); $("guasti-audio").hidden = !tg; $("guasti-audio").textContent = tg;
  $("fiducia").textContent = "Affidabilità della stima: " + d.fiducia + " (" + d.prove + (d.prove === 1 ? " indizio" : " indizi") + ")." + (d.fiducia === "alta" ? "" : " Più indizi dai, più la classifica si stringe.");
  $("urg").className = "urg " + d.urgenza.livello; $("urg-t").textContent = URG_TITOLO[d.urgenza.livello]; $("urg-x").textContent = d.urgenza.testo;

  const qs = KB.domande(S.veh, ev, 12).filter(q => !S.saltate[q.id] && !ev.nascoste[q.id]).slice(0, 1); // una domanda alla volta: la più utile
  try { logIndizi(ev, d, qs); } catch (e) { /* il registro non deve mai fermare l'app */ }
  // Le risposte date alle domande (quelle senza casella qui sopra) restano visibili e si possono togliere.
  const date = Object.keys(S.quando).filter(fid => applicabile(fid) && !KB.FEAT[fid].chip && S.quando[fid].v !== null && S.quando[fid].src === "u");
  const salt = Object.keys(S.saltate).filter(k => k === "zona" || applicabile(k));
  const tolte = date.map(fid => chip((S.quando[fid].v ? KB.FEAT[fid].si : KB.FEAT[fid].no) + "  ✕", true, "r:" + fid, () => { delete S.quando[fid]; update(); }));
  if (salt.length) tolte.push(chip(salt.length === 1 ? "Riproponi la domanda saltata" : "Riproponi le " + salt.length + " domande saltate", false, "r:salt", () => { S.saltate = {}; update(); }));
  fill($("risposte"), tolte); $("risposte-box").hidden = !tolte.length;
  $("sec-domande").hidden = !qs.length && !tolte.length;
  fill($("qs"), qs.map(q => {
    const box = el("div", "q"); box.appendChild(el("p", "", q.testo)); if (q.come) box.appendChild(el("small", "", q.come));
    const row = el("div", "chips");
    if (q.tipo === "zona") KB.zoneDi(S.veh).forEach(z => row.appendChild(chip(nomeZona(z.id), false, "dz:" + z.id, () => { S.zona = { id: z.id, src: "u" }; update(); })));
    else { row.appendChild(chip("Sì", false, "d:" + q.id + ":1", () => risposta(q.id, 1))); row.appendChild(chip("No", false, "d:" + q.id + ":0", () => risposta(q.id, 0))); }
    row.appendChild(chip("Non so", false, "d:" + q.id + ":x", () => { S.saltate[q.id] = true; update(); }));
    box.appendChild(row); return box;
  }));

  $("dock-t").textContent = d.cause[0].nome; $("dock-p").textContent = d.cause[0].prob + "%";
  $("officina").textContent = KB.fraseTecnico(ev, d);
  $("share").hidden = !navigator.share || INCORNICIATA;

  const sig = S.veh + "|" + d.cause.map(c => c.id + c.prob).join(",");
  if (S.firmaDiag !== sig) { S.spiegazione = ""; S.firmaDiag = sig; }
  $("sec-ai").hidden = !AI.on;
  if (!AI.busy) { $("ai-text").textContent = S.spiegazione || "Tocca «Spiega» per avere il risultato a parole."; $("ai-explain").textContent = S.spiegazione ? "Spiega di nuovo" : "Spiega"; }
}

// La barra in basso compare solo quando i risultati esistono ma sono ancora sotto lo schermo.
function dock() { $("dock").hidden = !lastDiag || $("sec-cause").getBoundingClientRect().top < window.innerHeight - 70; }
function update() {
  const act = document.activeElement, key = act && act.dataset ? act.dataset.k : null;
  renderVeicoli(); renderTipi(); renderQuando(); renderDescHint(); renderResults(); renderArchivio(); renderSomiglia(); dock();
  $("ai-desc").hidden = !AI.on;
  if (key) { const again = Array.prototype.find.call(document.querySelectorAll("[data-k]"), n => n.dataset.k === key); if (again) again.focus({ preventScroll: true }); }
  save();
}

// ---------- base64 per conservare lo spettrogramma ----------
function b64enc(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
function b64dec(b) { const s = atob(b), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }

// ---------- messaggi e avanzamento ----------
function recStatus(msg, err) { const n = $("rec-status"); n.textContent = msg || ""; n.classList.toggle("err", !!err); }
function prog(p) { const bar = $("prog"); bar.hidden = p === null; if (p !== null) bar.firstElementChild.style.width = Math.round(p * 100) + "%"; }
let occupato = false;
function busy(b) { occupato = b; $("rec").disabled = b; $("file").disabled = b; }

// ---------- lettura di un file audio o video ----------
async function decodeFile(file) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Ctx) throw new Error("no-audio");
  const bytes = await file.arrayBuffer();
  let last = null;
  for (const sr of [FS, 44100, 48000]) {
    let ctx;
    try { ctx = new Ctx(1, 2, sr); } catch (e) { last = e; continue; }
    try { return await new Promise((res, rej) => { const p = ctx.decodeAudioData(bytes.slice(0), res, rej); if (p && p.then) p.then(res, rej); }); }
    catch (e) { last = e; break; } // il formato non si legge: cambiare frequenza non aiuta
  }
  throw last || new Error("decode");
}
function mixdown(audio, maxS) {
  const n = Math.min(audio.length, Math.floor(maxS * audio.sampleRate)), out = new Float32Array(n), ch = audio.numberOfChannels;
  for (let c = 0; c < ch; c++) { const d = audio.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ch; }
  return out;
}
// Porta la registrazione alla frequenza su cui il motore è stato tarato (32 kHz).
function resample(x, sr, to) {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Ctx(1, Math.max(1, Math.ceil(x.length * to / sr)), to), buf = ctx.createBuffer(1, x.length, sr);
  buf.getChannelData(0).set(x);
  const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination); s.start();
  return new Promise((res, rej) => { ctx.oncomplete = e => res(e.renderedBuffer.getChannelData(0).slice()); const p = ctx.startRendering(); if (p && p.catch) p.catch(rej); });
}

// ---------- analisi: in un Worker se possibile, altrimenti qui ----------
function analyzeSamples(samples, sampleRate) {
  const opts = { maxSeconds: FILE_MAX, specWidth: 560, specHeight: 96 };
  return new Promise((resolve, reject) => {
    let w = null, done = false;
    const local = () => { if (done) return; done = true; setTimeout(() => { try { resolve(NoiseEngine.analyze(samples, sampleRate, opts)); } catch (e) { reject(e); } }, 30); };
    try { w = new Worker("engine.js"); } catch (e) { return local(); }
    w.onmessage = ev => {
      const d = ev.data;
      if (d.type === "progress") prog(0.15 + 0.8 * d.p);
      else if (d.type === "result") { done = true; w.terminate(); resolve(d.result); }
      else if (d.type === "error") { w.terminate(); done = true; reject(new Error(d.message)); }
    };
    w.onerror = () => { try { w.terminate(); } catch (e) { /* già chiuso */ } local(); };
    w.postMessage(Object.assign({ samples: samples.slice(), sampleRate, modello: document.documentElement.dataset.modello || "models/yamnet.bin", modelloEat: document.documentElement.dataset.modelloEat || "" }, opts));
  });
}

let pcm = null, audioBuf = null; // l'audio dell'ultima analisi, solo in memoria
function logAnalisi(res, m, a, ms) {
  const gr = (m.eventi && m.eventi.gruppi) || [];
  log("misure", "Regole sul suono (spettrogramma, colpi, ritmo, note stabili): " + (m.firma && m.firma.testo ? m.firma.testo.replace(/\.\s*$/, "") : "nessun suono caratteristico") + ". "
    + (gr.length ? "Gruppi di eventi: " + gr.slice(0, 4).map(g => fmtHz(g.frequenza_hz) + ", " + g.eventi + " eventi" + (g.probabile_segnale_elettronico ? " (bip elettronico: scartato)" : g.possibile_disturbo ? " (possibile disturbo: scartato)" : "")).join("; ") + "." : "Nessun gruppo di colpi."));
  const y = res.ascolto;
  if (!y || !y.tipi) { log("modello", "Il modello YAMNet non è disponibile su questo dispositivo: uso solo le regole."); }
  else {
    const tipi = Object.keys(y.tipi).sort((p, q) => y.tipi[q] - y.tipi[p]).slice(0, 3).map(t => (nomeTipo(t) || t).toLowerCase() + " " + pc(y.tipi[t]));
    log("modello", "YAMNet + classificatore del tipo (rete neurale sul telefono, non un'IA che scrive): " + y.finestre + " finestre in " + itNum(y.ms) + " ms. Livello " + itNum(y.livello_db, 1) + " dBFS, alzato di " + itNum(y.guadagno_db, 1) + " dB per confrontarlo con gli esempi. Tipi più probabili: " + tipi.join(", ") + "; non meccanico (voci, versi) " + pc(y.altro || 0) + "." + (y.debole ? " Registrazione molto debole." : ""));
    if (typeof y.novita === "number") log("modello", "Rilevatore «non somiglia ai guasti che conosco»: punteggio " + itNum(y.novita, 2) + ". Serve a decidere quanto fidarsi del modello dei guasti.");
  }
  log("fusione", (a.modello || "Nessuna indicazione dal suono.") + (a.andamento ? " Andamento nel tempo: " + Object.keys(a.andamento).sort((p, q) => a.andamento[q] - a.andamento[p]).slice(0, 1).map(k => (KB.ANDAMENTI.find(z => z.id === k) || {}).n || k)[0] + "." : "") + " Tempo totale dell'analisi: " + itNum(ms / 1000, 1) + " s.");
}
async function elabora(x, sr, decoded) {
  stopPlay(); busy(true); prog(0.05); recStatus("Analizzo il suono…");
  try {
    let peak = 0; for (let i = 0; i < x.length; i += 5) { const a = Math.abs(x[i]); if (a > peak) peak = a; }
    if (!(peak > 1e-5)) throw new Error("silenzio");
    if (x.length < sr * 1.5) throw new Error("corta");
    pcm = { x, sr }; audioBuf = decoded || null;
    let y = x, fs = sr;
    if (sr !== FS) { try { y = await resample(x, sr, FS); fs = FS; } catch (e) { y = x; fs = sr; } }
    log("audio", "Ricevuti " + itNum(x.length / sr, 1) + " s di audio a " + itNum(sr) + " Hz" + (fs !== sr ? ", ricampionati a " + itNum(fs) + " Hz" : "") + ". L'analisi gira sul telefono, l'audio non esce.");
    prog(0.15);
    const t0 = performance.now();
    const res = await analyzeSamples(y, fs), m = res.misure, a = KB.daAscolto(m, res.ascolto || null), sp = res.spettrogramma;
    try { logAnalisi(res, m, a, performance.now() - t0); } catch (e) { /* il registro non deve mai fermare l'app */ }
    S.audio = { tipo: a.tipo, suggerito: a.suggerito, regolare: a.regolare, sicuro: a.sicuro, incerto: !!a.incerto, fiducia: typeof a.fiducia === "number" ? a.fiducia : null, prob: res.ascolto && res.ascolto.tipi && typeof res.ascolto.tipi[a.suggerito] === "number" ? res.ascolto.tipi[a.suggerito] : null, firma: (m.firma && m.firma.testo) || "", modello: a.modello || "", avvisi: a.avvisi || [],
      andamento: a.andamento || null, guasti: (res.ascolto && res.ascolto.guasti) || null, novita: res.ascolto && typeof res.ascolto.novita === "number" ? res.ascolto.novita : null };
    S.spet = { w: sp.w, h: sp.h, fmin: sp.fmin, fmax: sp.fmax, dur: sp.dur, b64: b64enc(sp.data) };
    S.impronta = res.ascolto && res.ascolto.impronta ? Array.from(res.ascolto.impronta, v => Math.round(v * 10000) / 10000) : null;
    S.eventi = (res.eventi || []).slice(0, 800).map(e => ({ t: Math.round(e.t * 1000) / 1000, g: e.g }));
    const gr = m.eventi.gruppi || [];
    S.gruppi = gr.map(g => g.probabile_segnale_elettronico ? "el" : g.possibile_disturbo ? "dis" : "ok");
    const visti = {};
    S.legenda = gr.slice(0, 5).map((g, i) => ({ c: groupColor(i), t: S.gruppi[i] === "el" ? "bip elettronico" : S.gruppi[i] === "dis" ? "possibile disturbo" : fmtHz(g.frequenza_hz) + " · " + g.eventi + " eventi" }))
      .filter(l => !visti[l.t] && (visti[l.t] = true));
    const main = gr.find(q => !q.probabile_segnale_elettronico && !q.possibile_disturbo && q.tipo === "tonale");
    S.mainHz = main ? main.frequenza_hz : null; S.note = m.note_qualita || []; S.durata = m.durata_s;
    recStatus("Analizzati " + itNum(m.durata_s, 1) + " secondi.");
    renderAudio(); update();
  } catch (e) {
    const k = e && e.message;
    log("audio", "Analisi non riuscita: " + (k === "silenzio" ? "nessun suono dal microfono" : k === "corta" ? "registrazione troppo breve" : String(k || e)) + ".");
    recStatus(k === "silenzio" ? "Non è arrivato alcun suono dal microfono. Controlla il permesso e riprova."
      : k === "corta" ? "Registrazione troppo breve: servono almeno 2 o 3 secondi."
        : "Non riesco ad analizzare questo audio. Prova a registrare di nuovo o con un altro file.", true);
  } finally { prog(null); busy(false); }
}

// ---------- schermo: spettrogramma, eventi, cursore ----------
const LUT = (() => {
  const stops = [[0, 11, 19, 28], [0.28, 24, 42, 96], [0.52, 122, 44, 140], [0.76, 240, 101, 43], [1, 255, 236, 170]], lut = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255; let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
    const a = stops[k], b = stops[k + 1], u = Math.min(1, Math.max(0, (t - a[0]) / (b[0] - a[0])));
    for (let c = 0; c < 3; c++) lut[i * 3 + c] = a[c + 1] + (b[c + 1] - a[c + 1]) * u;
  }
  return lut;
})();
let specImg = null, playhead = null, scopeGeom = null;
function groupColor(i) { const k = S.gruppi[i]; return !k || k === "el" ? EL_COLOR : k === "dis" ? NOISE_COLOR : GROUP_COLORS[i % GROUP_COLORS.length]; }
function buildSpecImage() {
  const sp = S.spet; specImg = null; if (!sp || !sp.b64) return;
  let data; try { data = b64dec(sp.b64); } catch (e) { return; }
  if (data.length < sp.w * sp.h) return;
  const c = document.createElement("canvas"); c.width = sp.w; c.height = sp.h;
  const g = c.getContext("2d"), im = g.createImageData(sp.w, sp.h);
  for (let x = 0; x < sp.w; x++) for (let y = 0; y < sp.h; y++) {
    const v = data[x * sp.h + (sp.h - 1 - y)], o = (y * sp.w + x) * 4;
    im.data[o] = LUT[v * 3]; im.data[o + 1] = LUT[v * 3 + 1]; im.data[o + 2] = LUT[v * 3 + 2]; im.data[o + 3] = 255;
  }
  g.putImageData(im, 0, 0); specImg = c;
}
function drawScope() {
  const canvas = $("scope"), sp = S.spet, W = canvas.clientWidth, H = canvas.clientHeight;
  if (!sp || !specImg || !W) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
  const g = canvas.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pl = 48, pr = 6, pt = 12, pb = 18, pw = W - pl - pr, ph = H - pt - pb;
  g.fillStyle = "#0B131C"; g.fillRect(0, 0, W, H);
  g.imageSmoothingEnabled = true; g.drawImage(specImg, pl, pt, pw, ph);
  g.font = "10px 'IBM Plex Mono', monospace"; g.textBaseline = "middle"; g.textAlign = "right";
  const fy = f => pt + ph * (1 - Math.log(f / sp.fmin) / Math.log(sp.fmax / sp.fmin));
  [100, 1000, 10000].forEach(f => {
    if (f <= sp.fmin || f >= sp.fmax) return;
    const y = fy(f); g.strokeStyle = "rgba(255,255,255,.14)"; g.lineWidth = 1; g.beginPath(); g.moveTo(pl, y + .5); g.lineTo(pl + pw, y + .5); g.stroke();
    g.fillStyle = "rgba(231,237,243,.75)"; g.fillText(f >= 1000 ? f / 1000 + " kHz" : f + " Hz", pl - 4, y);
  });
  g.textAlign = "center"; g.textBaseline = "top";
  const step = [0.5, 1, 2, 5, 10, 15, 30].find(s => sp.dur / s <= 7) || 30;
  for (let t = 0; t <= sp.dur + 1e-6; t += step) { const x = pl + pw * t / sp.dur; g.fillStyle = "rgba(231,237,243,.75)"; g.fillText(itNum(t, 1) + " s", Math.min(W - 14, Math.max(pl + 8, x)), pt + ph + 4); }
  S.eventi.forEach(e => { const x = pl + pw * e.t / sp.dur; g.fillStyle = groupColor(e.g); g.fillRect(x - .75, 2, 1.5, 8); });
  if (S.mainHz && S.mainHz > sp.fmin && S.mainHz < sp.fmax) {
    const y = fy(S.mainHz); g.strokeStyle = "rgba(255,122,51,.9)"; g.setLineDash([3, 4]); g.beginPath(); g.moveTo(pl, y + .5); g.lineTo(pl + pw, y + .5); g.stroke(); g.setLineDash([]);
    g.textAlign = "right"; g.textBaseline = "bottom"; g.fillStyle = "#FF7A33"; g.fillText(fmtHz(S.mainHz), pl + pw - 3, y - 2);
  }
  if (playhead !== null) { const x = pl + pw * playhead / sp.dur; g.fillStyle = "#fff"; g.fillRect(x - .5, pt, 1.5, ph); }
  scopeGeom = { pl, pw };
}
function renderAudio() {
  buildSpecImage();
  const has = !!(S.spet && specImg);
  $("scope-box").hidden = !has; $("det-suono").hidden = !(has || S.audio);
  const usa = S.audio && S.audio.sicuro && S.audio.suggerito; $("sentito").hidden = !S.audio;
  $("sentito").textContent = usa ? "Ho sentito: " + nomeTipo(S.audio.suggerito).toLowerCase() + (S.audio.incerto ? ", ma non ne sono sicuro." : ".") : S.audio ? "Non riconosco il tipo di rumore." : "";
  $("firma").hidden = !(S.audio && S.audio.firma);
  $("ascolto").hidden = !(S.audio && S.audio.modello); $("ascolto").textContent = S.audio && S.audio.modello ? S.audio.modello : "";
  $("play").hidden = !(pcm || audioBuf);
  if (S.audio) $("firma").textContent = S.audio.firma;
  fill($("legend"), (S.legenda || []).map(l => { const s = el("span"); const dot = el("i"); dot.style.background = l.c; s.appendChild(dot); s.appendChild(document.createTextNode(l.t)); return s; }));
  const note = (S.note || []).concat((S.audio && S.audio.avvisi) || []);
  if (S.audio && !S.audio.sicuro) note.unshift("Se puoi, scegli tu com'è nelle caselle del passo 3.");
  $("rec-hint").textContent = S.audio ? note.join(" ")
    : HINT_REC;
  $("rec-hint").hidden = !!S.audio && !note.length;
  if (has) requestAnimationFrame(drawScope);
}

// ---------- ascolto ----------
let actx = null, src = null, playT0 = 0, playOff = 0, raf = 0;
function stopPlay() { if (src) { try { src.onended = null; src.stop(); } catch (e) { /* già fermo */ } src = null; } cancelAnimationFrame(raf); playhead = null; $("play").textContent = "Ascolta"; drawScope(); }
function startPlay(from) {
  if (!pcm && !audioBuf) return;
  stopPlay();
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === "suspended") actx.resume();
    if (!audioBuf) { audioBuf = actx.createBuffer(1, pcm.x.length, pcm.sr); audioBuf.getChannelData(0).set(pcm.x); }
    const s = actx.createBufferSource(); s.buffer = audioBuf; s.connect(actx.destination);
    s.onended = () => { if (src === s) stopPlay(); };
    s.start(0, Math.max(0, from || 0)); src = s; playT0 = actx.currentTime; playOff = from || 0; $("play").textContent = "Ferma l'ascolto";
    const tick = () => { if (!src) return; playhead = playOff + actx.currentTime - playT0; if (playhead > S.spet.dur) return stopPlay(); drawScope(); raf = requestAnimationFrame(tick); };
    tick();
  } catch (e) { recStatus("L'ascolto non è partito.", true); }
}

// ---------- registrazione dal microfono ----------
let rec = null;
const mmss = s => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
async function startRec() {
  if (rec || occupato) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { recStatus("Da qui non si può registrare: carica un file audio o video.", true); return; }
  stopPlay();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  let ctx; try { ctx = new Ctx(); } catch (e) { recStatus("Il microfono non è disponibile: carica un file.", true); return; }
  $("rec").disabled = true; recStatus("Chiedo il microfono…");
  let stream;
  try {
    // Niente cancellazione d'eco, riduzione del rumore o volume automatico: cancellerebbero proprio il rumore che cerchiamo.
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 }, video: false });
  } catch (e) {
    try { ctx.close(); } catch (e2) { /* niente */ }
    $("rec").disabled = false;
    recStatus(e && (e.name === "NotAllowedError" || e.name === "SecurityError") ? "Microfono non autorizzato: consenti l'accesso nelle impostazioni del browser, oppure carica un file." : "Non trovo un microfono utilizzabile: carica un file.", true);
    return;
  }
  try { if (ctx.state === "suspended") await ctx.resume(); } catch (e) { /* riparte al primo campione */ }
  const r = rec = { ctx, stream, chunks: [], n: 0, sr: ctx.sampleRate, node: null, worklet: false, stopping: false, level: 0, wake: null, done: null };
  const onChunk = f32 => {
    if (r.stopping && !r.worklet) return;
    r.chunks.push(f32); r.n += f32.length;
    let s = 0; for (let i = 0; i < f32.length; i += 4) s += f32[i] * f32[i];
    const db = 10 * Math.log10(s / Math.ceil(f32.length / 4) + 1e-12); r.level = Math.max(0, Math.min(1, (db + 66) / 60));
    if (r.n / r.sr >= REC_MAX && !r.stopping) stopRec();
  };
  const input = ctx.createMediaStreamSource(stream), sink = ctx.createGain(); sink.gain.value = 0; sink.connect(ctx.destination);
  try {
    if (ctx.audioWorklet && window.AudioWorkletNode) {
      await ctx.audioWorklet.addModule("rec-worklet.js");
      const node = new AudioWorkletNode(ctx, "pcm-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit", channelInterpretation: "speakers" });
      node.port.onmessage = e => { if (e.data === "done") { if (r.done) r.done(); } else onChunk(e.data); };
      r.node = node; r.worklet = true;
    }
  } catch (e) { r.node = null; r.worklet = false; }
  if (!r.node) { // vecchi browser
    const node = ctx.createScriptProcessor(4096, 1, 1);
    node.onaudioprocess = e => onChunk(new Float32Array(e.inputBuffer.getChannelData(0)));
    r.node = node;
  }
  input.connect(r.node); r.node.connect(sink); r.input = input; r.sink = sink;
  try { if (navigator.wakeLock) r.wake = await navigator.wakeLock.request("screen"); } catch (e) { /* facoltativo */ }
  $("rec").disabled = false; $("rec").setAttribute("aria-pressed", "true"); $("meter").hidden = false; $("file").disabled = true;
  const ui = () => {
    if (rec !== r || r.stopping) return;
    const t = r.n / r.sr; $("rec").textContent = "Ferma · " + mmss(t); $("meter").firstElementChild.style.width = Math.round(r.level * 100) + "%";
    recStatus(t < 8 ? "Sto registrando: tieni il telefono fermo." : "Sto registrando: puoi fermare quando il rumore si è sentito bene.");
    r.raf = requestAnimationFrame(ui);
  };
  ui();
}
async function stopRec() {
  const r = rec; if (!r || r.stopping) return;
  r.stopping = true; cancelAnimationFrame(r.raf);
  $("rec").disabled = true;
  if (r.worklet) { // aspetta l'ultimo blocco
    await new Promise(res => { r.done = res; try { r.node.port.postMessage("stop"); } catch (e) { res(); } setTimeout(res, 400); });
  }
  try { r.input.disconnect(); r.node.disconnect(); r.sink.disconnect(); } catch (e) { /* già staccato */ }
  if (!r.worklet) r.node.onaudioprocess = null;
  r.stream.getTracks().forEach(t => { try { t.stop(); } catch (e) { /* niente */ } });
  try { if (r.wake) r.wake.release(); } catch (e) { /* niente */ }
  try { await r.ctx.close(); } catch (e) { /* niente */ }
  const x = new Float32Array(r.n); let off = 0; r.chunks.forEach(c => { x.set(c, off); off += c.length; });
  rec = null;
  $("rec").textContent = "Registra di nuovo"; $("rec").setAttribute("aria-pressed", "false"); $("meter").hidden = true; $("meter").firstElementChild.style.width = "0";
  await elabora(x, r.sr, null);
}

// ---------- installazione e funzionamento senza rete ----------
function pwa() {
  if (INCORNICIATA) {
    $("rec").hidden = true; document.querySelector(".filebtn").classList.add("primary"); $("card-ai").hidden = true;
    $("install-text").textContent = "Anteprima: per registrare dal microfono, usarla senza rete e metterla sulla schermata Home serve la versione pubblicata a un tuo indirizzo.";
    $("install-btn").hidden = true; $("install").hidden = false;
    return;
  }
  const standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
  if ("serviceWorker" in navigator && location.protocol !== "file:") {
    navigator.serviceWorker.register("sw.js").catch(() => {});
    navigator.serviceWorker.ready.then(() => { const p = $("net"); p.hidden = false; p.classList.add("on"); }).catch(() => {});
  }
  let seen = false; try { seen = localStorage.getItem(STORE_INST) === "1"; } catch (e) { /* niente */ }
  let deferred = null, modo = "";
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault(); deferred = e; if (standalone) return;
    modo = "android"; $("install-text").textContent = "Mettila sulla schermata Home: si apre come un'app, anche senza rete.";
    $("install-btn").textContent = "Installa l'app"; $("install-btn").hidden = false; $("install").hidden = false;
  });
  $("install-btn").addEventListener("click", async () => {
    if (modo === "android" && deferred) { deferred.prompt(); try { await deferred.userChoice; } catch (e) { /* chiuso */ } deferred = null; }
    else { try { localStorage.setItem(STORE_INST, "1"); } catch (e) { /* niente */ } }
    $("install").hidden = true;
  });
  window.addEventListener("appinstalled", () => { $("install").hidden = true; });
  const ua = navigator.userAgent || "", ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios && !standalone && !seen) {
    modo = "ios"; $("install-text").textContent = "Per installarla su iPhone: tocca Condividi (il quadrato con la freccia in su), poi «Aggiungi alla schermata Home».";
    $("install-btn").textContent = "Ho capito"; $("install-btn").hidden = false; $("install").hidden = false;
  }
}

// ---------- IA sul telefono (facoltativa) ----------
// Stessi modelli elencati in llm.js: qui solo i nomi, per mostrarli senza caricare la libreria (6,8 MB).
const AI_MODELLI = [{ key: "qwen35_2b", nome: "Qwen 3.5 · 2B", peso: "circa 2,2 GB · consigliato" }, { key: "gemma4_e2b", nome: "Gemma 4 · E2B", peso: "circa 3,4 GB · più preciso, più pesante" }, { key: "qwen35_08b", nome: "Qwen 3.5 · 0.8B", peso: "circa 1,6 GB · leggero" }];
const AI = { on: false, key: "qwen35_2b", mod: null, engine: null, engineId: null, sup: null, busy: false };
function aiPrefs(write) {
  try {
    if (write) localStorage.setItem(STORE_AI, JSON.stringify({ on: AI.on, key: AI.key }));
    else { const j = JSON.parse(localStorage.getItem(STORE_AI) || "null"); if (j) { AI.on = !!j.on && !!navigator.gpu && !INCORNICIATA; if (AI_MODELLI.some(m => m.key === j.key)) AI.key = j.key; } }
  } catch (e) { /* niente */ }
}
function aiStatus(msg, err) { const n = $("ai-status"); n.textContent = msg || ""; n.classList.toggle("err", !!err); }
function aiProg(p) { const bar = $("ai-prog"); bar.hidden = p === null; if (p !== null) bar.firstElementChild.style.width = Math.round(p * 100) + "%"; }
function renderAI() {
  fill($("ai-models"), AI_MODELLI.map(m => chip(m.nome, m.key === AI.key, "ai:" + m.key, async () => {
    if (AI.busy || m.key === AI.key) return;
    AI.key = m.key; AI.on = false; aiPrefs(true); log("ia", "Scelto il modello " + m.nome + ".");
    if (AI.engine && AI.mod) { const e = AI.engine; AI.engine = null; AI.engineId = null; AI.mod.scarica(e); }
    renderAI(); update();
  }, { src: m.peso })));
  const gpu = !!navigator.gpu; $("ai-stato").textContent = AI.on ? "accesa" : gpu ? "spenta" : "non disponibile qui";
  $("ai-on").hidden = AI.on; $("ai-on").disabled = AI.busy || !gpu; $("ai-off").hidden = !AI.on; $("ai-off").disabled = AI.busy;
  if (!AI.busy) aiStatus(!gpu ? "Su questo browser l'IA locale non può girare (manca WebGPU). Il resto dell'app funziona lo stesso."
    : AI.on ? "Attiva. Dopo il primo scaricamento funziona anche senza rete." : "Scarica il modello una volta sola: meglio sotto Wi-Fi.");
}
async function aiEngine(onP) {
  if (!AI.mod) AI.mod = await import("./llm.js");
  if (!AI.sup) { AI.sup = await AI.mod.supporto(); log("ia", "Controllo WebGPU: " + (AI.sup.ok ? "disponibile" + (AI.sup.f16 ? ", con numeri a 16 bit (meno memoria)." : ", solo numeri a 32 bit (più memoria).") : "non disponibile. " + AI.sup.motivo)); }
  if (!AI.sup.ok) { const e = new Error(AI.sup.motivo); e.motivo = AI.sup.motivo; throw e; }
  const id = AI.mod.idModello(AI.key, AI.sup.f16);
  if (AI.engine && AI.engineId === id) return AI.engine;
  if (AI.engine) { await AI.mod.scarica(AI.engine); AI.engine = null; }
  const t0 = performance.now(); log("ia", "Carico il modello " + id + " (la prima volta lo scarica, poi lo prende dalla memoria del telefono).");
  AI.engine = await AI.mod.carica(id, onP); AI.engineId = id;
  log("ia", "Modello pronto in " + itNum((performance.now() - t0) / 1000, 1) + " s.");
  return AI.engine;
}
const aiErr = e => "Non sono riuscito a usare l'IA" + (e && e.motivo ? ": " + e.motivo : navigator.onLine === false ? ": per il primo scaricamento serve la rete." : ". Può mancare memoria o rete.") + " L'app continua con il motore a regole.";
async function aiRun(statusFn, job) {
  if (AI.busy) return;
  AI.busy = true; renderAI(); $("ai-read").disabled = $("ai-explain").disabled = true;
  try {
    const engine = await aiEngine((p, t) => { aiProg(p); aiStatus((p < 1 ? "Preparo il modello: " + Math.round(p * 100) + "%" : "Modello pronto.") + (/cache/i.test(t || "") ? " (dalla memoria del telefono)" : "")); });
    aiProg(null);
    await job(engine);
  } catch (e) {
    // Dopo un errore il motore può essere inutilizzabile (memoria finita, scheda grafica persa): lo butto, al prossimo tentativo si ricarica.
    const rotto = AI.engine; AI.engine = null; AI.engineId = null; if (rotto && AI.mod) Promise.resolve(AI.mod.scarica(rotto)).catch(() => {});
    aiProg(null); AI.busy = false; renderAI(); aiStatus(aiErr(e), true); statusFn(aiErr(e), true); log("ia", "Errore: " + (e && (e.motivo || e.message) || e) + ". Continuo senza IA."); return false; }
  finally { AI.busy = false; $("ai-read").disabled = $("ai-explain").disabled = false; }
  renderAI(); return true;
}
function aiRiepilogo() {
  const d = lastDiag, ev = lastEv, L = [KB.riepilogo(S.veh, ev, null, S.audio && S.audio.sicuro ? S.audio.firma : "", "")];
  L.push("CAUSE STIMATE (in ordine):");
  d.cause.filter(c => c.id !== "altro" && c.prob >= 5).slice(0, 4).forEach((c, i) => L.push((i + 1) + ". " + c.nome + ": " + c.prob + "%." + (c.torna.length ? " A favore: " + c.torna.join(", ") + "." : "") + (c.non_torna.length ? " Contro: " + c.non_torna.join(", ") + "." : "") + (c.verifica ? " Come si verifica: " + c.verifica : "")));
  L.push("URGENZA: " + d.urgenza.testo);
  return L.join("\n");
}
function aiWire() {
  const setRead = (m, err) => { const n = $("ai-read-status"); n.textContent = m || ""; n.classList.toggle("err", !!err); };
  const setExp = (m, err) => { const n = $("ai-explain-status"); n.textContent = m || ""; n.classList.toggle("err", !!err); };
  $("ai-on").addEventListener("click", async () => {
    const ok = await aiRun(() => {}, async () => { AI.on = true; aiPrefs(true); });
    if (ok) update();
  });
  $("ai-off").addEventListener("click", async () => {
    if (AI.busy) return;
    AI.busy = true; renderAI(); aiStatus("Rimuovo il modello…");
    try {
      if (!AI.mod) AI.mod = await import("./llm.js");
      if (AI.engine) { await AI.mod.scarica(AI.engine); AI.engine = null; AI.engineId = null; }
      await AI.mod.rimuovi(AI.mod.idModello(AI.key, true)); await AI.mod.rimuovi(AI.mod.idModello(AI.key, false));
    } catch (e) { /* comunque disattivata */ }
    dropSrc("ia"); S.iaLetto = false; AI.on = false; AI.busy = false; aiPrefs(true); renderAI(); update();
  });
  $("ai-read").addEventListener("click", async () => {
    const testo = S.descrizione.trim();
    if (testo.length < 8) { setRead("Scrivi prima una descrizione.", true); return; }
    setRead("Leggo la descrizione…");
    const ok = await aiRun(setRead, async engine => {
      log("ia", "Chiedo all'IA di leggere la descrizione. Può rispondere solo sì, no o «non detto» per ogni casella, più tipo e zona: niente percentuali.");
      const t0 = performance.now(), parsed = await AI.mod.leggi(engine, testo, S.veh); merge(parsed, "ia"); S.iaLetto = true;
      const voci = Object.keys(parsed.f).map(f => KB.FEAT[f] ? (parsed.f[f] ? KB.FEAT[f].si : KB.FEAT[f].no) : f);
      if (parsed.tipo) voci.unshift("tipo: " + nomeTipo(parsed.tipo).toLowerCase()); if (parsed.zona) voci.push("zona: " + nomeZona(parsed.zona).toLowerCase());
      log("ia", "L'IA ha letto in " + itNum((performance.now() - t0) / 1000, 1) + " s: " + (voci.length ? voci.join("; ") : "niente di utile") + ". Le sue proposte valgono meno delle tue scelte e del testo.");
    });
    if (ok) { setRead("Fatto: guarda «Come ci sono arrivato»."); update(); }
  });
  $("ai-explain").addEventListener("click", async () => {
    if (!lastDiag) return;
    setExp("Scrivo…"); const sig = S.firmaDiag;
    const ok = await aiRun(setExp, async engine => {
      $("ai-text").textContent = "";
      log("ia", "Chiedo all'IA di spiegare a parole il risultato già calcolato (non può cambiare le percentuali).");
      const t0 = performance.now(), txt = await AI.mod.spiega(engine, aiRiepilogo(), t => { $("ai-text").textContent = t; });
      const sec = (performance.now() - t0) / 1000; log("ia", "Spiegazione scritta in " + itNum(sec, 1) + " s (" + txt.split(/\s+/).filter(Boolean).length + " parole, circa " + itNum(txt.length / 4 / Math.max(sec, 0.1), 1) + " token al secondo).");
      if (S.firmaDiag === sig) S.spiegazione = txt;
    });
    if (ok) { setExp(""); update(); }
  });
}

// ---------- avvio ----------
function wire() {
  $("rec").addEventListener("click", () => { if (rec) stopRec(); else startRec(); });
  $("file").addEventListener("change", async () => {
    const f = $("file").files && $("file").files[0]; $("file").value = "";
    if (!f || occupato || rec) return;
    busy(true); prog(0.03); recStatus("Leggo il file…");
    let audio = null;
    try { audio = await decodeFile(f); } catch (e) { prog(null); busy(false); recStatus("Non riesco a leggere l'audio di questo file. Prova con un altro formato (mp4, m4a, mp3, wav).", true); return; }
    const cut = audio.length > FILE_MAX * audio.sampleRate;
    await elabora(mixdown(audio, FILE_MAX), audio.sampleRate, cut ? null : audio);
  });
  $("play").addEventListener("click", () => { if (src) stopPlay(); else startPlay(0); });
  $("scope").addEventListener("click", e => {
    if (!S.spet || !scopeGeom || !(pcm || audioBuf)) return;
    const r = $("scope").getBoundingClientRect(), t = (e.clientX - r.left - scopeGeom.pl) / scopeGeom.pw * S.spet.dur;
    startPlay(Math.max(0, Math.min(S.spet.dur - 0.05, t)));
  });
  $("det-suono").addEventListener("toggle", drawScope); // da chiuso il grafico ha larghezza zero
  $("cause-tutte").addEventListener("click", () => { tutteCause = !tutteCause; update(); });
  let tDesc = 0;
  $("descrizione").addEventListener("input", () => {
    S.descrizione = $("descrizione").value;
    clearTimeout(tDesc); tDesc = setTimeout(() => { unstick(); dropSrc("ia"); S.iaLetto = false; rileggi(); update(); }, 350);
  });
  $("copy").addEventListener("click", async () => {
    if (!lastDiag) return;
    const txt = KB.riepilogo(S.veh, lastEv, lastDiag, S.audio ? S.audio.firma : "", S.descrizione.trim());
    let ok = false;
    try { await navigator.clipboard.writeText(txt); ok = true; }
    catch (e) { try { const ta = el("textarea"); ta.value = txt; ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select(); ok = document.execCommand("copy"); ta.remove(); } catch (e2) { ok = false; } }
    $("copy-ok").textContent = ok ? "Copiato." : "Copia non riuscita: seleziona il testo a mano."; setTimeout(() => { $("copy-ok").textContent = ""; }, 2500);
  });
  $("share").addEventListener("click", async () => {
    if (!lastDiag || !navigator.share) return;
    try { await navigator.share({ title: "Rumore del veicolo", text: KB.riepilogo(S.veh, lastEv, lastDiag, S.audio ? S.audio.firma : "", S.descrizione.trim()) }); } catch (e) { /* annullato */ }
  });
  $("reset").addEventListener("click", () => {
    if (rec || occupato) return;
    stopPlay(); const veh = S.veh; S = blank(); S.veh = veh; tutteCause = false; causaCalc = null; causeAperte.clear(); pcm = null; audioBuf = null; specImg = null;
    $("descrizione").value = ""; $("rec").textContent = "Registra"; recStatus("");
    renderAudio(); update(); window.scrollTo({ top: 0, behavior: "smooth" });
  });
  document.addEventListener("visibilitychange", () => { if (document.hidden) { if (rec) stopRec(); if (src) stopPlay(); } });
  let tR = 0; window.addEventListener("resize", () => { clearTimeout(tR); tR = setTimeout(() => { drawScope(); dock(); }, 120); });
  let rafD = 0; window.addEventListener("scroll", () => { if (!rafD) rafD = requestAnimationFrame(() => { rafD = 0; dock(); }); }, { passive: true });
  $("dock").addEventListener("click", () => { $("sec-cause").scrollIntoView({ behavior: "smooth", block: "start" }); });
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(drawScope).catch(() => {});
}

// ---------- archivio degli esempi (1.5) ----------
let ESEMPI = [], archOk = typeof Archivio !== "undefined";
async function archCarica() { if (!archOk) return; try { ESEMPI = await Archivio.tutti(); } catch (e) { archOk = false; $("arch-stato").textContent = "Memoria del browser non disponibile: l'archivio non si può usare qui."; } renderArchivio(); renderSomiglia(); }
const dataBreve = iso => { try { return new Date(iso).toLocaleDateString("it-IT", { day: "numeric", month: "short", year: "numeric" }); } catch (e) { return iso.slice(0, 10); } };
const nomeEsempio = e => e.causa === "normale" ? "Nessun guasto (suono normale)" : (e.nome_causa || e.causa || "?");
function renderArchivio() {
  if (!$("card-arch")) return;
  const ha = !!(S.impronta && S.impronta.length);
  $("arch-nuovo").hidden = !ha || !archOk; $("arch-vuoto").hidden = ha || !archOk;
  const sel = $("arch-causa");
  if (ha && sel.dataset.veh !== S.veh) { // l'elenco cambia con il veicolo
    const opz = [el("option", "", "— scegli —")]; opz[0].value = "";
    const n = el("option", "", "Nessun guasto: era un suono normale"); n.value = "normale"; opz.push(n);
    const ids = KB.causeDi(S.veh).map(c => c.id);
    KB.FAMIGLIE.forEach(f => {
      const cs = KB.CAUSE.filter(c => f.c.includes(c.id) && ids.includes(c.id)); if (!cs.length) return;
      const g = el("optgroup"); g.label = f.n; cs.forEach(c => { const o = el("option", "", c.n); o.value = c.id; g.appendChild(o); }); opz.push(g);
    });
    fill(sel, opz); sel.dataset.veh = S.veh;
  }
  $("arch-salva").disabled = !sel.value;
  $("arch-conta").textContent = !archOk ? "" : ESEMPI.length ? ESEMPI.length + (ESEMPI.length === 1 ? " esempio salvato" : " esempi salvati") + " su questo telefono, " + ESEMPI.filter(e => e.confermata).length + " confermati da un meccanico." : "Nessun esempio salvato.";
  fill($("arch-l"), ESEMPI.slice(0, 8).map(e => {
    const li = el("li"); li.appendChild(el("span", "", nomeEsempio(e)));
    li.appendChild(el("small", "", dataBreve(e.data) + (e.confermata ? " · confermato" : "") + (e.audio ? " · con audio" : "")));
    const b = el("button", "btn", "Togli"); b.type = "button"; b.setAttribute("aria-label", "Togli l'esempio " + nomeEsempio(e));
    b.addEventListener("click", async () => { try { await Archivio.elimina(e.id); } catch (er) { /* niente */ } archCarica(); }); li.appendChild(b); return li;
  }));
  $("arch-esporta").disabled = $("arch-svuota").disabled = !ESEMPI.length;
}
// "Somiglia a...": solo un'indicazione, non entra nelle percentuali (la soglia non è tarata su guasti veri).
let firmaSom = "";
function renderSomiglia() {
  const n = $("somiglia"); if (!n) return;
  const v = S.impronta && ESEMPI.length ? Archivio.vicini(S.impronta, ESEMPI, 2).filter(x => x.sim >= Archivio.SOGLIA) : [];
  n.hidden = !v.length;
  const fs = v.map(x => x.esempio.id + x.sim.toFixed(2)).join(",");
  if (fs !== firmaSom) { firmaSom = fs; if (v.length) log("archivio", "Confronto con gli esempi salvati: il più simile è «" + nomeEsempio(v[0].esempio) + "» (somiglianza " + itNum(v[0].sim, 2) + "). Solo un'indicazione: non entra nelle percentuali."); }
  n.textContent = v.length ? "Somiglia " + v.map(x => "all'esempio del " + dataBreve(x.esempio.data) + " (" + nomeEsempio(x.esempio).toLowerCase() + (x.esempio.confermata ? ", confermato" : "") + ", somiglianza " + x.sim.toFixed(2).replace(".", ",") + ")").join(" e ") + ". È un'indicazione: non entra nelle percentuali." : "";
}
function pcm16b64(x) { const u = new Int16Array(x.length); for (let i = 0; i < x.length; i++) u[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))); return b64enc(new Uint8Array(u.buffer)); }
function archWire() {
  if (!$("card-arch")) return;
  $("arch-causa").addEventListener("change", renderArchivio);
  $("arch-salva").addEventListener("click", async () => {
    const id = $("arch-causa").value; if (!id || !S.impronta) return;
    const c = KB.CAUSE.find(q => q.id === id), f = KB.FAMIGLIE.find(q => q.c.includes(id));
    let audio = null;
    if ($("arch-audio").checked && pcm) { try { const y = await resample(pcm.x, pcm.sr, 16000); audio = { sr: 16000, pcm16: pcm16b64(y) }; } catch (e) { audio = null; } }
    const risposte = {}; Object.keys(S.quando).forEach(k => { if (S.quando[k] && S.quando[k].v !== null) risposte[k] = S.quando[k].v; });
    const e = Archivio.nuovoEsempio({ veicolo: S.veh, causa: id, nome_causa: c ? c.n : "", famiglia: f ? f.id : null, confermata: $("arch-conf").checked,
      tipo: S.audio && S.audio.suggerito, andamento: S.audio && S.audio.andamento, zona: S.zona && S.zona.id, risposte, impronta: S.impronta,
      durata_s: pcm ? Math.round(pcm.x.length / pcm.sr * 10) / 10 : null, audio, versione_app: KB.version });
    try { await Archivio.salva(e); $("arch-salva-ok").textContent = "Salvato."; log("archivio", "Salvato l'esempio «" + nomeEsempio(e) + "»" + (e.confermata ? ", confermato da un meccanico" : "") + (audio ? ", con l'audio" : ", solo l'impronta del suono") + "."); } catch (er) { $("arch-salva-ok").textContent = "Non riesco a salvare: memoria piena o non disponibile."; }
    setTimeout(() => { $("arch-salva-ok").textContent = ""; }, 2500); archCarica();
  });
  $("arch-esporta").addEventListener("click", () => {
    const txt = Archivio.esporta(ESEMPI, true), a = el("a"); a.href = URL.createObjectURL(new Blob([txt], { type: "application/json" }));
    a.download = "orecchio-esempi-" + new Date().toISOString().slice(0, 10) + ".json"; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    $("arch-stato").textContent = "File pronto. Contiene le impronte, le diagnosi e gli audio che hai scelto di conservare: decidi tu a chi darlo.";
  });
  $("arch-file").addEventListener("change", async ev => {
    const f = ev.target.files && ev.target.files[0]; ev.target.value = ""; if (!f) return;
    try { const l = Archivio.leggi(await f.text()), ids = new Set(ESEMPI.map(e => e.id)); let k = 0; for (const e of l) if (!ids.has(e.id)) { await Archivio.salva(e); k++; } $("arch-stato").textContent = k + (k === 1 ? " esempio importato." : " esempi importati.") + (l.length > k ? " " + (l.length - k) + " c'erano già." : ""); }
    catch (er) { $("arch-stato").textContent = "Non riesco a leggere il file: " + (er && er.message ? er.message : "formato sconosciuto") + ""; }
    archCarica();
  });
  $("arch-svuota").addEventListener("click", async () => {
    if (!confirm("Cancellare tutti gli esempi salvati su questo telefono? Non si può annullare.")) return;
    try { await Archivio.svuota(); } catch (e) { /* niente */ } $("arch-stato").textContent = "Archivio vuoto."; archCarica();
  });
}

function logWire() {
  const box = document.getElementById("log-box"); if (!box) return;
  box.addEventListener("toggle", renderLog);
  document.getElementById("log-copia").addEventListener("click", async () => {
    const t = testoLog(), st = document.getElementById("log-stato");
    try { await navigator.clipboard.writeText(t); st.textContent = "Copiato."; }
    catch (e) { const a = el("textarea"); a.value = t; document.body.appendChild(a); a.select(); try { document.execCommand("copy"); st.textContent = "Copiato."; } catch (er) { st.textContent = "Non riesco a copiare."; } a.remove(); }
    setTimeout(() => { st.textContent = ""; }, 2500);
  });
  document.getElementById("log-svuota").addEventListener("click", () => { REG.length = 0; firmaLog = ""; firmaTesto = ""; renderLog(); });
}
let avviata = false;
function start(d) {
  if (avviata) return; avviata = true;
  if (d && typeof d === "object" && KB.VEICOLI.some(v => v.id === d.veh)) S = Object.assign(blank(), d); else load();
  aiPrefs(false);
  $("ver").textContent = KB.version; $("descrizione").value = S.descrizione;
  log("avvio", "Orecchio meccanico " + KB.version + ". Base di " + KB.CAUSE.length + " cause e " + KB.TIPI.length + " tipi di rumore. Le cause si calcolano con una tabella scritta a mano e la regola di Bayes: nessuna IA in questo calcolo.");
  log("avvio", "IA sul telefono: " + (AI.on ? "attiva (" + (AI_MODELLI.find(m => m.key === AI.key) || {}).nome + "), usata solo se tocchi «Fai leggere all'IA» o «Spiega»" : "spenta") + (navigator.gpu ? "." : "; questo browser non ha WebGPU, quindi non può girare.")
    + " Senza rete: " + (navigator.serviceWorker && navigator.serviceWorker.controller ? "sì, i file sono già sul telefono." : "non ancora (prima apertura)."));
  if (S.audio) log("avvio", "Ho ripreso la registrazione e le risposte della volta scorsa.");
  wire(); aiWire(); archWire(); logWire(); renderAI(); renderAudio(); update(); pwa(); archCarica();
}
// Dentro Claude la pagina viene ricaricata a ogni nuova versione: lì lo stato passa anche da claude.hot. Altrove questo oggetto non esiste.
const hot = window.claude && window.claude.hot;
try { if (hot && hot.snapshot) hot.snapshot(() => S); } catch (e) { /* facoltativo */ }
if (hot && hot.ready) { try { hot.ready(start); } catch (e) { start(null); } setTimeout(() => start(null), 2000); }
else start(hot && hot.data ? hot.data : null);
})();
