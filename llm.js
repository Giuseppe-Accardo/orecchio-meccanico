/* Orecchio meccanico: IA sul telefono (facoltativa, sperimentale).
   Usa WebLLM: un modello linguistico piccolo che gira nel browser con WebGPU, scaricato una volta e poi tenuto in memoria.
   Compiti, e solo questi:
   1. leggere la descrizione scritta e trasformarla in risposte sì/no per il motore a regole (uscita JSON vincolata da schema);
   2. riscrivere in parole semplici il risultato che il motore a regole ha già calcolato.
   Le percentuali non le decide mai il modello. */
import * as webllm from "./vendor/web-llm-0.2.89.js"; // il numero di versione è nel nome: il file non cambia mai sotto lo stesso nome

// Dalla 1.5.1: modelli piccoli del 2026. pensa: i Qwen 3.5 di norma "ragionano" prima di rispondere;
// sul telefono è troppo lento, quindi il ragionamento viene spento (enable_thinking: false).
export const MODELLI = [
  { key: "qwen35_2b", nome: "Qwen 3.5 · 2B", peso: "circa 2,2 GB", f16: "Qwen3.5-2B-q4f16_1-MLC", f32: "Qwen3.5-2B-q4f32_1-MLC", pensa: true },
  { key: "gemma4_e2b", nome: "Gemma 4 · E2B", peso: "circa 3,4 GB", f16: "gemma-4-E2B-it-q4f16_1-MLC", f32: "gemma-4-E2B-it-q4f32_1-MLC", pensa: false },
  { key: "qwen35_08b", nome: "Qwen 3.5 · 0.8B", peso: "circa 1,6 GB", f16: "Qwen3.5-0.8B-q4f16_1-MLC", f32: "Qwen3.5-0.8B-q4f32_1-MLC", pensa: true }
];
// Opzioni in più per la richiesta: spegne il ragionamento sui modelli che lo hanno.
function extra(engine) {
  const id = engine && engine._orecchioId, m = MODELLI.find((x) => x.f16 === id || x.f32 === id);
  return m && m.pensa ? { extra_body: { enable_thinking: false } } : {};
}

// C'è WebGPU? E i numeri a 16 bit, che dimezzano la memoria?
export async function supporto() {
  if (!navigator.gpu) return { ok: false, f16: false, motivo: "Questo browser non ha WebGPU." };
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }); } catch (e) { adapter = null; }
  if (!adapter) return { ok: false, f16: false, motivo: "WebGPU c'è, ma la scheda grafica di questo telefono non è utilizzabile." };
  return { ok: true, f16: adapter.features.has("shader-f16"), motivo: "" };
}

export function idModello(key, f16) {
  const m = MODELLI.find((x) => x.key === key) || MODELLI[0];
  return f16 ? m.f16 : m.f32;
}

export async function inMemoria(modelId) {
  try { return await webllm.hasModelInCache(modelId); } catch (e) { return false; }
}

export async function rimuovi(modelId) {
  try { await webllm.deleteModelAllInfoInCache(modelId); } catch (e) { /* niente da togliere */ }
}

// Scarica (la prima volta) e carica il modello. onProgress(frazione 0..1, testo).
export async function carica(modelId, onProgress) {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* facoltativo */ }
  const engine = await webllm.CreateMLCEngine(modelId, {
    initProgressCallback: (r) => { if (onProgress) onProgress(typeof r.progress === "number" ? r.progress : 0, r.text || ""); }
  });
  engine._orecchioId = modelId;
  return engine;
}

export async function scarica(engine) {
  try { if (engine) await engine.unload(); } catch (e) { /* già scaricato */ }
}

// ---------- 1. dalla descrizione alle risposte ----------
// Spiegazioni brevi: un modello piccolo sbaglia meno se ogni voce dice esattamente che cosa cercare.
const SPIEGA_F = {
  sterzo: "il rumore compare girando lo sterzo o il manubrio",
  sterzo_fermo: "il rumore compare girando lo sterzo anche a veicolo fermo",
  frenata: "il rumore compare o cambia frenando",
  buche: "il rumore compare su buche, dossi o strada sconnessa",
  accel: "il rumore compare o aumenta accelerando",
  rilascio: "il rumore compare rilasciando il gas o rallentando senza frenare",
  curva: "il rumore cambia in curva",
  velocita: "il rumore cambia con la velocità del veicolo",
  giri: "il rumore cambia con i giri del motore",
  fermo: "il rumore c'è anche a veicolo fermo",
  freddo: "il rumore è più forte a freddo",
  avvio: "il rumore c'è solo all'accensione",
  frizione: "il rumore cambia usando la frizione",
  partenza: "il rumore compare partendo da fermo",
  clima: "il rumore cambia con climatizzatore o ventola",
  mani: "si sente anche come vibrazione nel volante, manubrio o pedali"
};

export async function leggi(engine, testo, veh) {
  const KB = self.KB;
  const fids = Object.keys(SPIEGA_F).filter((f) => KB.FEAT[f] && KB.okVeicolo(KB.FEAT[f].v, veh));
  const tipi = KB.TIPI.map((t) => t.id), zone = KB.zoneDi(veh).map((z) => z.id);
  const props = {};
  fids.forEach((f) => { props[f] = { type: "string", enum: ["si", "no", "?"] }; });
  props.tipo = { type: "string", enum: tipi.concat(["?"]) };
  props.zona = { type: "string", enum: zone.concat(["?"]) };
  const schema = { type: "object", properties: props, required: Object.keys(props), additionalProperties: false };
  const istruzioni = [
    "Leggi la descrizione di un rumore di un veicolo e compila un JSON.",
    "Per ogni voce scrivi \"si\" se la descrizione lo afferma, \"no\" se la descrizione lo nega, \"?\" se non ne parla. Non tirare a indovinare: nel dubbio scrivi \"?\".",
    "Voci:",
    fids.map((f) => "- " + f + ": " + SPIEGA_F[f]).join("\n"),
    "- tipo: il tipo di suono, uno tra " + KB.TIPI.map((t) => t.id + " (" + t.n.toLowerCase() + ")").join(", ") + ", oppure \"?\"",
    "- zona: da dove viene, uno tra " + KB.zoneDi(veh).map((z) => z.id + " (" + z.n.toLowerCase() + ")").join(", ") + ", oppure \"?\""
  ].join("\n");
  const out = await engine.chat.completions.create({
    messages: [
      { role: "system", content: "Sei un assistente che estrae dati. Rispondi solo con il JSON richiesto, senza altro testo." },
      { role: "user", content: istruzioni + "\n\nDescrizione: «" + String(testo).slice(0, 900) + "»" }
    ],
    temperature: 0, max_tokens: 260,
    response_format: { type: "json_object", schema: JSON.stringify(schema) },
    ...extra(engine)
  });
  let j = {};
  try { j = JSON.parse(out.choices[0].message.content || "{}"); } catch (e) { j = {}; }
  const res = { tipo: null, zona: null, f: {} };
  fids.forEach((f) => { if (j[f] === "si") res.f[f] = 1; else if (j[f] === "no") res.f[f] = 0; });
  if (tipi.indexOf(j.tipo) >= 0) res.tipo = j.tipo;
  if (zone.indexOf(j.zona) >= 0) res.zona = j.zona;
  return res;
}

// ---------- 2. il risultato a parole ----------
export async function spiega(engine, riepilogo, onTesto) {
  const stream = await engine.chat.completions.create({
    messages: [
      { role: "system", content: "Sei un meccanico esperto che parla a una persona non del mestiere, in italiano semplice. Usa SOLO i dati che ricevi: non cambiare le percentuali, non aggiungere cause nuove, non dare istruzioni per smontare pezzi. Scrivi al massimo 6 frasi brevi, senza elenchi." },
      { role: "user", content: "Questi sono i risultati di una stima fatta da un programma:\n\n" + riepilogo + "\n\nSpiega in parole semplici: quale causa è la più probabile e perché, che cosa la distingue dalla seconda, e qual è la prossima cosa da controllare. Ricorda che è una stima." }
    ],
    temperature: 0.3, max_tokens: 320, stream: true,
    ...extra(engine)
  });
  let txt = "";
  for await (const pezzo of stream) {
    const d = pezzo.choices && pezzo.choices[0] && pezzo.choices[0].delta && pezzo.choices[0].delta.content;
    if (d) { txt += d; if (onTesto) onTesto(txt); }
  }
  return txt.trim();
}

export const versioneLibreria = "0.2.89";
