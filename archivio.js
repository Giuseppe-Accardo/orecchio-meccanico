/* Orecchio meccanico: archivio degli esempi (dalla versione 1.5).
   Quando sai che cos'era il rumore (meglio se confermato dall'officina), salvi l'esempio sul telefono:
   l'impronta del suono (media e massimo delle impronte di YAMNet, 2048 numeri), la diagnosi, il veicolo e le risposte date;
   l'audio solo se lo chiedi. Le registrazioni nuove vengono confrontate con quelle salvate ("somiglia a...").
   Tutto resta nel telefono (IndexedDB). Esce solo con "Esporta", in un file che decidi tu a chi dare:
   è il modo per raccogliere, un po' alla volta, registrazioni con una diagnosi vera per addestrare i modelli futuri.
   Le funzioni di calcolo (simile, vicini, formato del file) non usano il browser e si provano in Node. */
(function (root) {
  "use strict";

  var FORMATO = "orecchio-esempi", VERSIONE_FORMATO = 1, IMPRONTA = "yamnet-media+max-2048";
  // Somiglianza del coseno fra impronte. Prova su ESC-50 (vedi README, versione 1.5): la registrazione più simile è della stessa
  // categoria nell'83% dei casi con suoni puliti e nel 63% con un rumore di motore sotto (a caso: 3%), ma un valore più alto
  // NON vuol dire più affidabile. SOGLIA serve solo a non accostare suoni molto diversi. Non è tarata su guasti veri, che ancora
  // non ci sono: per questo l'app la mostra come un'indicazione e non la mette nelle percentuali.
  var SOGLIA = 0.9;

  function norma(v) { var s = 0; for (var i = 0; i < v.length; i++) s += v[i] * v[i]; return Math.sqrt(s); }
  function simile(a, b) {
    if (!a || !b || a.length !== b.length) return 0;
    var s = 0; for (var i = 0; i < a.length; i++) s += a[i] * b[i];
    var n = norma(a) * norma(b); return n > 0 ? s / n : 0;
  }
  // I k esempi più simili (solo con la stessa impronta), dal più simile.
  function vicini(imp, esempi, k) {
    return (esempi || []).filter(function (e) { return e.impronta && e.impronta.length === imp.length; })
      .map(function (e) { return { esempio: e, sim: simile(imp, e.impronta) }; })
      .sort(function (p, q) { return q.sim - p.sim; }).slice(0, k || 3);
  }
  function arrotonda(v) { var o = new Array(v.length); for (var i = 0; i < v.length; i++) o[i] = Math.round(v[i] * 10000) / 10000; return o; }

  // Un esempio pronto da salvare. audio = { sr, pcm16 (stringa base64) } facoltativo.
  function nuovoEsempio(d) {
    return {
      id: d.id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 8)),
      data: d.data || new Date().toISOString(),
      veicolo: d.veicolo || null, causa: d.causa || null, famiglia: d.famiglia || null, nome_causa: d.nome_causa || "",
      confermata: !!d.confermata, nota: (d.nota || "").slice(0, 500),
      tipo: d.tipo || null, andamento: d.andamento || null, zona: d.zona || null, risposte: d.risposte || {},
      impronta: d.impronta ? arrotonda(d.impronta) : null, formato_impronta: IMPRONTA,
      durata_s: d.durata_s || null, audio: d.audio || null, versione_app: d.versione_app || ""
    };
  }
  function esporta(esempi, conAudio) {
    return JSON.stringify({ formato: FORMATO, versione: VERSIONE_FORMATO, impronta: IMPRONTA, creato: new Date().toISOString(),
      esempi: esempi.map(function (e) { var c = Object.assign({}, e); if (!conAudio) c.audio = null; return c; }) });
  }
  // Legge un file esportato; scarta le righe che non tornano invece di fermarsi.
  function leggi(testo) {
    var j = JSON.parse(testo);
    if (!j || j.formato !== FORMATO || !Array.isArray(j.esempi)) throw new Error("Non è un file di esempi di Orecchio meccanico.");
    return j.esempi.filter(function (e) { return e && typeof e.id === "string" && (e.causa === null || typeof e.causa === "string") && (!e.impronta || Array.isArray(e.impronta)); })
      .map(function (e) { return nuovoEsempio(e); });
  }

  // ---------- IndexedDB (solo nel browser) ----------
  var DB = "orecchio-archivio", STORE = "esempi", dbp = null;
  function apri() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      if (typeof indexedDB === "undefined") return rej(new Error("memoria del browser non disponibile"));
      var r = indexedDB.open(DB, 1);
      r.onupgradeneeded = function () { r.result.createObjectStore(STORE, { keyPath: "id" }); };
      r.onsuccess = function () { res(r.result); }; r.onerror = function () { dbp = null; rej(r.error); };
    });
    return dbp;
  }
  function tx(modo, fn) {
    return apri().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction(STORE, modo), s = t.objectStore(STORE), out = fn(s);
        t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); }; t.onerror = function () { rej(t.error); }; t.onabort = function () { rej(t.error); };
      });
    });
  }
  function salva(e) { return tx("readwrite", function (s) { s.put(e); return e; }); }
  function tutti() { return tx("readonly", function (s) { return s.getAll(); }).then(function (l) { return (l || []).sort(function (a, b) { return a.data < b.data ? 1 : -1; }); }); }
  function elimina(id) { return tx("readwrite", function (s) { s.delete(id); return true; }); }
  function svuota() { return tx("readwrite", function (s) { s.clear(); return true; }); }

  var api = { FORMATO: FORMATO, IMPRONTA: IMPRONTA, SOGLIA: SOGLIA, simile: simile, vicini: vicini, nuovoEsempio: nuovoEsempio, esporta: esporta, leggi: leggi,
    salva: salva, tutti: tutti, elimina: elimina, svuota: svuota };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Archivio = api;
})(typeof self !== "undefined" ? self : this);
