/* Orecchio meccanico: lavoratore di servizio.
   - All'installazione mette in memoria tutti i file dell'app, così si apre anche senza rete.
   - Risponde dalla memoria; quello che manca (la libreria dell'IA, solo se la attivi) lo prende dalla rete e lo conserva.
   - A ogni nuova versione butta la memoria vecchia, ma porta con sé la libreria dell'IA già scaricata (cartella vendor/).
   - Tocca solo le richieste GET verso questo stesso sito: i download del modello di IA passano diretti.
   Per pubblicare una nuova versione: cambia VERSIONE qui sotto. */
const VERSIONE = "1.6.0";
const CACHE = "orecchio-" + VERSIONE;
const FILE = [
  "./", "index.html", "app.js", "engine.js", "yamnet.js", "models/yamnet.bin", "kb.js", "archivio.js", "llm.js", "rec-worklet.js", "manifest.webmanifest",
  "fonts/barlow-condensed-latin-600-normal.woff2", "fonts/barlow-condensed-latin-700-normal.woff2",
  "fonts/barlow-latin-400-normal.woff2", "fonts/barlow-latin-500-normal.woff2", "fonts/barlow-latin-600-normal.woff2",
  "fonts/ibm-plex-mono-latin-400-normal.woff2", "fonts/ibm-plex-mono-latin-500-normal.woff2",
  "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png", "icons/apple-touch-icon.png", "icons/favicon-32.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(FILE.map((u) => new Request(u, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (e) => {
  e.waitUntil((async () => {
    const nuova = await caches.open(CACHE);
    const vecchie = (await caches.keys()).filter((n) => n.startsWith("orecchio-") && n !== CACHE);
    for (const nome of vecchie) {
      try {
        const v = await caches.open(nome);
        for (const req of await v.keys()) {
          if (new URL(req.url).pathname.includes("/vendor/") && !(await nuova.match(req))) { const res = await v.match(req); if (res) await nuova.put(req, res); }
        }
      } catch (err) { /* al peggio la libreria si riscarica */ }
      await caches.delete(nome);
    }
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    // la pagina dell'app: sempre quella in memoria, qualunque sia la query
    const radice = new URL(self.registration.scope).pathname;
    const paginaApp = req.mode === "navigate" && (url.pathname === radice || url.pathname === radice + "index.html");
    if (paginaApp) {
      const page = (await c.match("./")) || (await c.match("index.html"));
      if (page) return page;
    }
    const hit = await c.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res && res.ok && res.type === "basic") c.put(req, res.clone()).catch(() => {});
      return res;
    } catch (err) {
      if (paginaApp) { const page = await c.match("./"); if (page) return page; }
      throw err;
    }
  })());
});
