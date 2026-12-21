/* Orecchio meccanico: motore di analisi audio.
   Funzioni pure, senza DOM. Gira nella pagina (thread principale o Worker) e in Node per i test.
   Ingresso: campioni mono Float32 + frequenza di campionamento.
   Uscita: misure oggettive del suono (eventi impulsivi, toni stabili, armoniche, modulazione, livelli)
   più uno spettrogramma ridotto per il disegno. Nessuna diagnosi qui dentro: solo misure. */
(function (root) {
  "use strict";

  // ---------- utilità ----------
  function dB(x) { return 10 * Math.log10(x + 1e-30); }
  function r(x, n) { var m = Math.pow(10, n || 0); return Math.round(x * m) / m; }
  function sortedCopy(a) { var c = Float64Array.from(a); c.sort(); return c; }
  function quantileSorted(s, q) {
    if (!s.length) return 0;
    var i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  }
  function quantile(a, q) { return quantileSorted(sortedCopy(a), q); }
  function median(a) { return quantile(a, 0.5); }
  function robustCV(a) {
    if (a.length < 2) return 0;
    var m = median(a); if (!(m > 0)) return 0;
    var d = new Float64Array(a.length);
    for (var i = 0; i < a.length; i++) d[i] = Math.abs(a[i] - m);
    return 1.4826 * median(d) / m;
  }
  function nextPow2(n) { var p = 1; while (p < n) p <<= 1; return p; }
  function nearPow2(n) { return Math.pow(2, Math.round(Math.log2(n))); }

  // ---------- FFT radix-2 ----------
  function FFT(N) {
    this.N = N;
    var bits = Math.round(Math.log2(N));
    this.rev = new Uint32Array(N);
    for (var i = 0; i < N; i++) {
      var x = i, y = 0;
      for (var b = 0; b < bits; b++) { y = (y << 1) | (x & 1); x >>= 1; }
      this.rev[i] = y;
    }
    this.cos = new Float64Array(N / 2);
    this.sin = new Float64Array(N / 2);
    for (var k = 0; k < N / 2; k++) {
      this.cos[k] = Math.cos(2 * Math.PI * k / N);
      this.sin[k] = Math.sin(2 * Math.PI * k / N);
    }
  }
  FFT.prototype.transform = function (re, im) {
    var N = this.N, rev = this.rev, cos = this.cos, sin = this.sin, i, j, t;
    for (i = 0; i < N; i++) {
      j = rev[i];
      if (j > i) { t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (var size = 2; size <= N; size <<= 1) {
      var half = size >> 1, step = N / size;
      for (i = 0; i < N; i += size) {
        for (j = 0; j < half; j++) {
          var c = cos[j * step], s = sin[j * step], a = i + j, b = a + half;
          var tr = re[b] * c + im[b] * s, ti = im[b] * c - re[b] * s;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
      }
    }
  };
  function hann(N) {
    var w = new Float64Array(N);
    for (var n = 0; n < N; n++) w[n] = 0.5 - 0.5 * Math.cos(2 * Math.PI * n / N);
    return w;
  }

  // ---------- STFT (potenza) ----------
  function stft(x, fs, N, hop) {
    var fft = new FFT(N), win = hann(N), bins = N / 2 + 1;
    var frames = Math.max(1, Math.floor((x.length - N) / hop) + 1);
    var P = new Float32Array(frames * bins);
    var re = new Float64Array(N), im = new Float64Array(N);
    var wsum = 0; for (var n = 0; n < N; n++) wsum += win[n] * win[n];
    var norm = 1 / wsum;
    for (var t = 0; t < frames; t++) {
      var o = t * hop;
      for (n = 0; n < N; n++) { re[n] = (o + n < x.length ? x[o + n] : 0) * win[n]; im[n] = 0; }
      fft.transform(re, im);
      var base = t * bins;
      for (var k = 0; k < bins; k++) P[base + k] = (re[k] * re[k] + im[k] * im[k]) * norm;
    }
    return { P: P, frames: frames, bins: bins, N: N, hop: hop, fs: fs, df: fs / N, dt: hop / fs };
  }

  // Fondo locale: quantile basso su finestra mobile, per ogni banda.
  // Il rumore di fondo in un bin ha potenza ~esponenziale: il quantile q vale -ln(1-q) volte la media.
  // Un quantile basso (0,15) resta sul fondo anche quando gli eventi occupano gran parte del tempo.
  function background(S, winSec, stepSec) {
    var q = 0.15, qFactor = 0.1625; // -ln(1-q)
    var stepF = Math.max(1, Math.round(stepSec / S.dt));
    var halfF = Math.max(2, Math.round(winSec / 2 / S.dt));
    var sub = Math.max(1, Math.round(0.016 / S.dt));
    var G = Math.max(1, Math.ceil(S.frames / stepF));
    var out = new Float32Array(G * S.bins);
    var buf = new Float32Array(Math.ceil((2 * halfF + 1) / sub) + 4);
    for (var g = 0; g < G; g++) {
      var c = Math.min(S.frames - 1, g * stepF + (stepF >> 1));
      var a = Math.max(0, c - halfF), b = Math.min(S.frames - 1, c + halfF);
      for (var k = 0; k < S.bins; k++) {
        var n = 0;
        for (var t = a; t <= b; t += sub) buf[n++] = S.P[t * S.bins + k];
        var v = buf.subarray(0, n); v.sort();
        out[g * S.bins + k] = v[Math.floor(q * (n - 1))] / qFactor + 1e-20;
      }
    }
    return { grid: out, G: G, stepF: stepF };
  }
  function bgIndex(B, t) { return Math.min(B.G - 1, Math.floor(t / B.stepF)); }

  // ---------- eventi impulsivi ----------
  var THR_ABS = 6;
  function onsetCurve(S, B, kmin, kmax) {
    var O = new Float32Array(S.frames), bins = S.bins, LZ0 = Math.log(5);
    for (var t = 0; t < S.frames; t++) {
      var pb = t * bins, gb = bgIndex(B, t) * bins, acc = 0;
      for (var k = Math.max(1, kmin); k < kmax; k++) {
        var z = (S.P[pb + k - 1] / B.grid[gb + k - 1] + 2 * S.P[pb + k] / B.grid[gb + k] + S.P[pb + k + 1] / B.grid[gb + k + 1]) * 0.25;
        if (z > 5) acc += Math.log(z) - LZ0;
      }
      O[t] = acc;
    }
    var Os = new Float32Array(S.frames);
    for (t = 0; t < S.frames; t++) {
      var a = O[Math.max(0, t - 1)], c = O[Math.min(S.frames - 1, t + 1)];
      Os[t] = (a + 2 * O[t] + c) * 0.25;
    }
    return Os;
  }

  function pickPeaks(curve, thr, minDist) {
    var peaks = [];
    for (var t = 1; t < curve.length - 1; t++) {
      var v = curve[t];
      if (v < thr || v < curve[t - 1] || v < curve[t + 1]) continue;
      var ok = true;
      for (var d = 1; d <= minDist && ok; d++) {
        if (t - d >= 0 && curve[t - d] > v) ok = false;
        if (t + d < curve.length && curve[t + d] >= v && d > 0 && !(curve[t + d] === v && d === 1)) ok = false;
      }
      if (ok) peaks.push(t);
    }
    return peaks;
  }

  // Frequenza fine di un evento: FFT lunga con zero-padding su un tratto breve attorno al picco.
  function fineFrequency(x, fs, tCenter, durSec, fGuess, tol, cache) {
    var L = Math.round(Math.min(0.06, Math.max(0.024, durSec + 0.02)) * fs);
    var NF = 8192;
    if (!cache.fft || cache.fft.N !== NF) { cache.fft = new FFT(NF); cache.re = new Float64Array(NF); cache.im = new Float64Array(NF); }
    var re = cache.re, im = cache.im, start = Math.round(tCenter * fs - L / 2);
    re.fill(0); im.fill(0);
    for (var n = 0; n < L; n++) {
      var i = start + n;
      if (i >= 0 && i < x.length) re[n] = x[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * n / L));
    }
    cache.fft.transform(re, im);
    var df = fs / NF, k0 = Math.max(1, Math.floor(fGuess * (1 - tol) / df)), k1 = Math.min(NF / 2 - 2, Math.ceil(fGuess * (1 + tol) / df));
    var best = k0, bv = -1;
    for (var k = k0; k <= k1; k++) { var p = re[k] * re[k] + im[k] * im[k]; if (p > bv) { bv = p; best = k; } }
    var pm = Math.log(re[best - 1] * re[best - 1] + im[best - 1] * im[best - 1] + 1e-30);
    var p0 = Math.log(bv + 1e-30);
    var pp = Math.log(re[best + 1] * re[best + 1] + im[best + 1] * im[best + 1] + 1e-30);
    var den = pm - 2 * p0 + pp, off = den !== 0 ? 0.5 * (pm - pp) / den : 0;
    if (!(off > -1 && off < 1)) off = 0;
    return (best + off) * df;
  }

  // Banda utile: molte registrazioni (messaggi vocali, video compressi, file a 16 o 22 kHz) non contengono nulla sopra una certa
  // frequenza. Lì il fondo è quasi zero e i residui del ricampionamento sembrerebbero note fortissime: vanno esclusi dall'analisi.
  // Cerco un "muro": fasce in alto quasi vuote, e un crollo di almeno 40 dB concentrato in non più di 3 kHz.
  function effectiveBand(S, fs) {
    var bins = S.bins, F = S.frames, step = Math.max(1, Math.floor(F / 400)), mean = new Float64Array(bins), n = 0, t, k, b;
    for (t = 0; t < F; t += step) { for (k = 0; k < bins; k++) mean[k] += S.P[t * bins + k]; n++; }
    var bw = 500, nb = Math.floor((fs / 2) / bw), L = [];
    for (b = 0; b < nb; b++) {
      var a = Math.max(1, Math.round(b * bw / S.df)), e = Math.min(bins - 1, Math.round((b + 1) * bw / S.df)), sum = 0, c = 0;
      for (k = a; k < e; k++) { sum += mean[k]; c++; }
      L.push(10 * Math.log10(sum / Math.max(1, c) / n + 1e-30));
    }
    if (nb < 12) return fs / 2;
    var top = L.slice(nb - 3).sort(function (p, q) { return p - q; })[1], mx = Math.max.apply(null, L);
    if (mx - top < 60) return fs / 2;                       // niente vuoto in alto: spettro naturale
    var edge = -1; for (b = nb - 1; b >= 4; b--) if (L[b] > top + 15) { edge = b; break; }
    if (edge < 5 || edge >= nb - 2) return fs / 2;
    var body = L.slice(4, edge).sort(function (p, q) { return p - q; }), ref = body[Math.floor(body.length / 2)];
    var lo = edge + 1; while (lo - 1 >= 4 && L[lo - 1] < ref - 15) lo--;  // fasce di transizione: molto sotto il corpo del suono
    if (lo < 1 || (edge + 1 - lo) * bw > 3000 || L[lo - 1] - L[Math.min(nb - 1, edge + 1)] < 40) return fs / 2; // discesa dolce: nessun muro
    return lo * bw;
  }

  function detectEvents(x, S, B, cache, fmax) {
    var kmin = Math.max(2, Math.ceil(120 / S.df)), kmax = Math.min(S.bins - 1, Math.floor(Math.min(8000, fmax || 8000) / S.df));
    var O = onsetCurve(S, B, kmin, kmax);
    // Soglia ancorata alla parte bassa della curva: con eventi fitti la mediana non rappresenta più il fondo.
    var so = sortedCopy(O), q25 = quantileSorted(so, 0.25);
    var thr = Math.max(THR_ABS, 3 * q25 + THR_ABS);
    var minDist = Math.max(2, Math.round(0.024 / S.dt));
    var peaks = pickPeaks(O, thr, minDist), events = [], bins = S.bins;
    for (var pi = 0; pi < peaks.length; pi++) {
      var tp = peaks[pi], lim = Math.max(thr * 0.5, O[tp] * 0.25), maxSpan = Math.round(0.5 / S.dt);
      var a = tp, b = tp;
      while (a > 0 && tp - a < maxSpan && O[a - 1] > lim) a--;
      while (b < S.frames - 1 && b - tp < maxSpan && O[b + 1] > lim) b++;
      // spettro dell'eccesso sull'evento
      var Se = new Float64Array(bins), tot = 0, cen = 0;
      for (var t = a; t <= b; t++) {
        var pb = t * bins, gb = bgIndex(B, t) * bins;
        for (var k = kmin; k <= kmax; k++) { var e = S.P[pb + k] / B.grid[gb + k] - 1; if (e > 0) Se[k] += e; }
      }
      var kb = kmin, kv = 0;
      for (k = kmin; k <= kmax; k++) { tot += Se[k]; cen += Se[k] * k; if (Se[k] > kv) { kv = Se[k]; kb = k; } }
      if (!(tot > 0)) continue;
      var conc = (Se[Math.max(kmin, kb - 1)] + Se[kb] + Se[Math.min(kmax, kb + 1)]) / tot;
      var tonal = conc > 0.3;
      // inviluppo nella banda dominante, per durata e istante d'inizio
      var k0 = Math.max(kmin, kb - 1), k1 = Math.min(bins - 1, kb + 1);
      var envPeak = 0, envT = tp, env = [];
      var a2 = Math.max(0, a - 4), b2 = Math.min(S.frames - 1, b + 4);
      for (t = a2; t <= b2; t++) {
        var s = 0, bg = 0; pb = t * bins; gb = bgIndex(B, t) * bins;
        for (k = k0; k <= k1; k++) { s += S.P[pb + k]; bg += B.grid[gb + k]; }
        var ratio = s / bg; env.push(ratio);
        if (ratio > envPeak) { envPeak = ratio; envT = t; }
      }
      var half = envPeak * 0.25, li = envT - a2, ri = envT - a2;
      while (li > 0 && env[li - 1] > half) li--;
      while (ri < env.length - 1 && env[ri + 1] > half) ri++;
      var top = 0; for (var q0 = li; q0 <= ri; q0++) if (env[q0] > envPeak * 0.7) top++;
      var flat = top / (ri - li + 1);
      var onFrac = li > 0 ? (half - env[li - 1]) / (env[li] - env[li - 1] + 1e-12) : 1;
      var onT = (a2 + li - 1 + Math.min(1, Math.max(0, onFrac))) * S.dt + S.N / S.fs / 2;
      var dur = Math.max(S.dt, (ri - li + 1) * S.dt);
      var tSec = envT * S.dt + S.N / S.fs / 2;
      var fCoarse = tonal ? kb * S.df : (cen / tot) * S.df, f = fCoarse;
      if (tonal) f = fineFrequency(x, S.fs, tSec, dur, fCoarse, Math.min(0.6, (fCoarse >= 300 ? 1.6 : 1.0) * S.df / fCoarse), cache);
      var levDb = dB(envPeak);
      if (levDb < (f < 300 ? 10 : 7)) continue;
      var dup = false;
      for (var q = events.length - 1; q >= 0 && events[q].t > tSec - 0.03; q--) {
        if (Math.abs(events[q].t - tSec) < 0.012 && Math.abs(Math.log(events[q].f / f)) < 0.2) {
          dup = true; if (O[tp] > events[q].str) events[q].str = O[tp]; break;
        }
      }
      if (!dup) events.push({ t: tSec, on: onT, dur: dur, f: f, tonal: tonal, lev: levDb, str: O[tp], flat: flat });
    }
    return { events: events, thr: thr, curve: O };
  }

  // Ricerca mirata: una volta trovato un gruppo tonale, si riascolta solo quella banda.
  function matchedDetect(x, S, B, f0, cache, seedLevDb) {
    var kc = f0 / S.df, k0 = Math.max(1, Math.floor(kc / 1.06) ), k1 = Math.min(S.bins - 1, Math.ceil(kc * 1.06));
    if (k1 - k0 < 2) { k0 = Math.max(1, Math.round(kc) - 1); k1 = Math.min(S.bins - 1, Math.round(kc) + 1); }
    var R = new Float32Array(S.frames), bins = S.bins;
    for (var t = 0; t < S.frames; t++) {
      var s = 0, bg = 0, pb = t * bins, gb = bgIndex(B, t) * bins;
      for (var k = k0; k <= k1; k++) { s += S.P[pb + k]; bg += B.grid[gb + k]; }
      R[t] = s / bg;
    }
    var Rs = new Float32Array(S.frames);
    for (t = 0; t < S.frames; t++) Rs[t] = (R[Math.max(0, t - 1)] + 2 * R[t] + R[Math.min(S.frames - 1, t + 1)]) * 0.25;
    // accetta eventi fino a 14 dB sotto quelli già trovati, mai sotto 8 dB dal fondo
    var thrR = Math.pow(10, Math.max(8, (seedLevDb || 0) - 14) / 10);
    var peaks = pickPeaks(Rs, thrR, Math.max(2, Math.round(0.024 / S.dt))), out = [];
    var lastRi = -1, lastIdx = -1;
    for (var i = 0; i < peaks.length; i++) {
      var tp = peaks[i], half = Rs[tp] * 0.25, li = tp, ri = tp, lim = Math.round(3 / S.dt);
      while (li > 0 && tp - li < lim && Rs[li - 1] > half) li--;
      while (ri < S.frames - 1 && ri - tp < lim && Rs[ri + 1] > half) ri++;
      if (li <= lastRi && lastIdx >= 0) { // stesso tratto continuo del precedente: tieni il picco più alto
        if (Rs[tp] > out[lastIdx].str) { out[lastIdx].str = Rs[tp]; out[lastIdx].lev = dB(Rs[tp]); out[lastIdx].t = tp * S.dt + S.N / S.fs / 2; }
        if (ri > lastRi) { lastRi = ri; out[lastIdx].dur = Math.max(out[lastIdx].dur, (ri - out[lastIdx]._li + 1) * S.dt); }
        continue;
      }
      var top = 0; for (var q = li; q <= ri; q++) if (Rs[q] > Rs[tp] * 0.7) top++;
      var onFrac = li > 0 ? (half - Rs[li - 1]) / (Rs[li] - Rs[li - 1] + 1e-12) : 1;
      var dur = Math.max(S.dt, (ri - li + 1) * S.dt), tSec = tp * S.dt + S.N / S.fs / 2;
      out.push({ t: tSec, on: (li - 1 + Math.min(1, Math.max(0, onFrac))) * S.dt + S.N / S.fs / 2, dur: dur, f: f0, tonal: true, lev: dB(Rs[tp]), str: Rs[tp], flat: top / (ri - li + 1), _li: li });
      lastRi = ri; lastIdx = out.length - 1;
    }
    // frequenza fine sui più forti
    var idx = out.map(function (e, j) { return j; }).sort(function (p, q) { return out[q].lev - out[p].lev; }).slice(0, 40);
    idx.forEach(function (j) { out[j].f = fineFrequency(x, S.fs, out[j].t, out[j].dur, f0, 0.06, cache); out[j].fine = true; });
    return out;
  }

  function groupEvents(events) {
    var groups = [];
    function cluster(list, tol, tonal) {
      list.sort(function (a, b) { return a.f - b.f; });
      var cur = null;
      list.forEach(function (e) {
        if (!cur || e.f > cur.fmed * tol) { cur = { tonal: tonal, ev: [], fmed: e.f }; groups.push(cur); }
        cur.ev.push(e);
        cur.fmed = median(cur.ev.map(function (v) { return v.f; }));
      });
    }
    var low = events.filter(function (e) { return e.tonal && e.f < 300; });
    if (low.length) groups.push({ tonal: true, low: true, ev: low, fmed: median(low.map(function (v) { return v.f; })) });
    cluster(events.filter(function (e) { return e.tonal && e.f >= 300; }), 1.10, true);
    cluster(events.filter(function (e) { return !e.tonal; }), 1.6, false);
    return groups;
  }

  function describeGroup(g, duration) {
    var ev = g.ev.slice().sort(function (a, b) { return a.on - b.on; });
    var n = ev.length, fine = ev.filter(function (e) { return e.fine || !g.tonal; });
    var fs = (fine.length >= 3 ? fine : ev).map(function (e) { return e.f; });
    var fmed = median(fs), fSpread = fs.length > 1 ? (quantile(fs, 0.84) - quantile(fs, 0.16)) / 2 / fmed : 0;
    var durs = ev.map(function (e) { return e.dur; }), levs = ev.map(function (e) { return e.lev; });
    var gaps = [], i;
    for (i = 1; i < n; i++) gaps.push(ev[i].on - ev[i - 1].on);
    var gapMed = gaps.length ? median(gaps) : 0;
    // treni: sequenze senza pause lunghe
    var breakGap = Math.max(0.5, gapMed * 3), trains = [], cur = [ev[0]];
    for (i = 1; i < n; i++) { if (ev[i].on - ev[i - 1].on > breakGap) { trains.push(cur); cur = []; } cur.push(ev[i]); }
    trains.push(cur);
    var inGaps = [];
    trains.forEach(function (tr) { for (var j = 1; j < tr.length; j++) inGaps.push(tr[j].on - tr[j - 1].on); });
    var inMed = inGaps.length ? median(inGaps) : 0, cv = inGaps.length >= 3 ? robustCV(inGaps) : null;
    var durCV = robustCV(durs);
    var trainOut = trains.filter(function (tr) { return tr.length >= 2; }).map(function (tr) {
      var t0 = tr[0].on, t1 = tr[tr.length - 1].on, m = tr.length, sx = 0, sy = 0, sxx = 0, sxy = 0;
      tr.forEach(function (e) { sx += e.on; sy += e.lev; sxx += e.on * e.on; sxy += e.on * e.lev; });
      var den = m * sxx - sx * sx, slope = den > 1e-9 ? (m * sxy - sx * sy) / den : 0;
      return { da_s: r(t0, 2), a_s: r(t1, 2), n: m, variazione_volume_db: r(slope * (t1 - t0), 1) };
    });
    var durMed = median(durs), flatMed = median(ev.map(function (e) { return e.flat === undefined ? 0 : e.flat; }));
    // Un bip elettronico: ritmo e durata identici, nota purissima, e soprattutto inviluppo "a gradino" (acceso/spento),
    // mentre un colpo meccanico parte forte e si smorza. Sotto i 30 ms la forma non si distingue: non si etichetta.
    var electronic = g.tonal && n >= 5 && cv !== null && cv < 0.04 && durCV < 0.1 && fSpread < 0.008 && durMed >= 0.03 && durMed <= 1 && flatMed >= 0.55;
    var reg = cv === null ? "non valutabile" : cv < 0.06 ? "perfettamente regolare" : cv < 0.2 ? "quasi regolare" : "irregolare";
    var big = trainOut.filter(function (tr) { return tr.n >= 5; }), up = 0, down = 0;
    big.forEach(function (tr) { if (tr.variazione_volume_db >= 6) up++; else if (tr.variazione_volume_db <= -6) down++; });
    var trend = !big.length ? "stabile" : up > big.length / 2 ? "cresce a ogni sequenza" : down > big.length / 2 ? "cala a ogni sequenza" : "stabile";
    // sotto i 300 Hz, con durate molto variabili, sono spesso voce, vento o telefono mosso
    var noise = (g.tonal && fmed < 300 && durCV > 0.5) || (!g.tonal && fmed > 3000 && n >= 4 && (cv === null || cv > 0.45));
    return {
      tipo: g.tonal ? "tonale" : "banda larga",
      frequenza_hz: r(fmed, fmed < 1000 ? 1 : 0),
      dispersione_frequenza_pct: r(fSpread * 100, 2),
      eventi: n,
      durata_tipica_ms: r(durMed * 1000, 0),
      inviluppo: flatMed >= 0.55 && durMed >= 0.03 ? "a gradino" : "a colpo",
      variabilita_durata: r(durCV, 2),
      volume_sul_fondo_db: { mediana: r(median(levs), 1), min: r(Math.min.apply(null, levs), 1), max: r(Math.max.apply(null, levs), 1) },
      intervallo_tipico_ms: inMed > 0.004 ? r(inMed * 1000, 0) : null,
      ritmo_al_secondo: inMed > 0.004 ? r(1 / inMed, 1) : null,
      variabilita_intervalli: cv === null ? null : r(cv, 2),
      regolarita: reg,
      probabile_segnale_elettronico: electronic,
      possibile_disturbo: noise,
      andamento_volume: trend,
      treni: trainOut.slice(0, 8),
      tempi_s: ev.slice(0, 60).map(function (e) { return r(e.on, 2); }),
      _score: n * Math.max(1, median(levs)),
      _ev: ev
    };
  }

  // ---------- toni stabili (Welch a finestra lunga) ----------
  function analyzeTones(x, fs) {
    var N = Math.min(nearPow2(0.256 * fs), nextPow2(Math.max(1024, x.length)) >> (x.length < 2048 ? 0 : 1));
    N = Math.max(1024, Math.min(N, 16384));
    if (N > x.length) N = Math.max(256, nextPow2(x.length) >> 1);
    var S = stft(x, fs, N, N >> 1), bins = S.bins, F = S.frames;
    var Pmed = new Float64Array(bins), P90 = new Float64Array(bins), Pmean = new Float64Array(bins);
    var col = new Float32Array(F);
    for (var k = 0; k < bins; k++) {
      var s = 0;
      for (var t = 0; t < F; t++) { col[t] = S.P[t * bins + k]; s += col[t]; }
      Pmean[k] = s / F;
      var c = Float32Array.from(col); c.sort();
      Pmed[k] = c[Math.floor((F - 1) * 0.5)]; P90[k] = c[Math.floor((F - 1) * 0.9)];
    }
    // linea di base: mediana in frequenza su finestra proporzionale
    var base = new Float64Array(bins), tmp = [];
    for (k = 0; k < bins; k++) {
      var w = Math.max(10, Math.round(k * 0.12)), a = Math.max(1, k - w), b = Math.min(bins - 1, k + w), stepk = Math.max(1, Math.floor((b - a) / 60));
      tmp.length = 0;
      for (var j = a; j <= b; j += stepk) tmp.push(Pmed[j]);
      tmp.sort(function (p, q) { return p - q; });
      base[k] = tmp[Math.floor(tmp.length * 0.4)] + 1e-22;
    }
    var kmin = Math.max(2, Math.ceil(25 / S.df)), cand = [], totMed = 0;
    for (k = kmin; k < bins; k++) totMed += Pmed[k];
    function addPeak(src, k, kind) {
      var pm = Math.log(src[k - 1] + 1e-30), p0 = Math.log(src[k] + 1e-30), pp = Math.log(src[k + 1] + 1e-30);
      var den = pm - 2 * p0 + pp, off = den !== 0 ? 0.5 * (pm - pp) / den : 0;
      if (!(off > -1 && off < 1)) off = 0;
      var pres = 0;
      for (var t = 0; t < F; t++) if (S.P[t * bins + k] > 3 * base[k]) pres++;
      var pw = 0; for (var j = Math.max(kmin, k - 2); j <= Math.min(bins - 1, k + 2); j++) pw += Pmed[j];
      cand.push({ hz: (k + off) * S.df, prom: dB(src[k] / base[k]), pres: pres / F, share: pw / (totMed + 1e-30), kind: kind, k: k });
    }
    for (k = kmin + 1; k < bins - 2; k++) {
      if (Pmed[k] >= Pmed[k - 1] && Pmed[k] > Pmed[k + 1] && Pmed[k] >= Pmed[k - 2] && Pmed[k] >= Pmed[k + 2] && Pmed[k] / base[k] >= 10) addPeak(Pmed, k, "stabile");
      else if (F >= 8 && k > 6 && k < bins - 7 && P90[k] >= P90[k - 1] && P90[k] > P90[k + 1] && P90[k] >= P90[k - 2] && P90[k] >= P90[k + 2] && P90[k] / base[k] >= 25 && Pmed[k] / base[k] < 4 && P90[k] > 6 * Math.max(P90[k - 6], P90[k + 6])) addPeak(P90, k, "a tratti");
    }
    cand.sort(function (p, q) { return q.prom - p.prom; });
    var tones = [];
    cand.forEach(function (c) {
      if (tones.length >= 10) return;
      if (tones.some(function (t) { return Math.abs(t.k - c.k) <= 3; })) return;
      tones.push(c);
    });
    // descrittori di spettro
    var num = 0, den2 = 0, geo = 0, cnt = 0, cum = 0, roll = 0, kLo = Math.max(kmin, Math.ceil(100 / S.df)), totMean = 0;
    for (k = kLo; k < bins; k++) { num += Pmean[k] * k; den2 += Pmean[k]; geo += Math.log(Pmed[k] + 1e-30); cnt++; totMean += Pmean[k]; }
    for (k = kLo; k < bins; k++) { cum += Pmean[k]; if (cum >= 0.85 * totMean) { roll = k * S.df; break; } }
    var flat = Math.exp(geo / cnt) / (function () { var s2 = 0; for (var q = kLo; q < bins; q++) s2 += Pmed[q]; return s2 / cnt + 1e-30; })();
    var centers = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000], bands = [], mxB = -1e9;
    centers.forEach(function (fc) {
      if (fc / Math.SQRT2 >= fs / 2) return;
      var a = Math.max(1, Math.ceil(fc / Math.SQRT2 / S.df)), b = Math.min(bins - 1, Math.floor(fc * Math.SQRT2 / S.df)), sm = 0, sp = 0;
      for (var q = a; q <= b; q++) { sm += Pmed[q]; sp += P90[q]; }
      var o = { hz: fc, fondo: dB(sm), picchi: dB(sp) };
      if (o.picchi > mxB) mxB = o.picchi;
      bands.push(o);
    });
    bands.forEach(function (o) { o.fondo_db = r(o.fondo - mxB, 0); o.picchi_db = r(o.picchi - mxB, 0); delete o.fondo; delete o.picchi; });
    return {
      toni: tones.sort(function (p, q) { return p.hz - q.hz; }).map(function (t) {
        return { hz: r(t.hz, t.hz < 1000 ? 1 : 0), sporgenza_db: r(t.prom, 1), presenza: r(t.pres, 2), tipo: t.kind, quota_energia_pct: r(100 * t.share, 1) };
      }),
      spettro: { bande_ottava: bands, centroide_hz: r(num / (den2 + 1e-30) * S.df, 0), rolloff85_hz: r(roll, 0), piattezza: r(flat, 3) },
      risoluzione_hz: S.df
    };
  }

  // Serie armonica tra i toni stabili: almeno tre armoniche, di cui due consecutive, senza salti enormi.
  function harmonicSeries(tones, df) {
    var st = tones.filter(function (t) { return t.tipo === "stabile"; }), best = null, tested = {};
    if (st.length < 3) return null;
    st.forEach(function (ti) {
      for (var m = 1; m <= 8; m++) {
        var f0 = ti.hz / m; if (f0 < 18 || f0 > 1500) continue;
        var key = Math.round(f0 * 4); if (tested[key]) continue; tested[key] = 1;
        var hs = {}, w = 0;
        st.forEach(function (tj) {
          var h = Math.round(tj.hz / f0);
          if (h >= 1 && h <= 16 && Math.abs(tj.hz - h * f0) < Math.max(1.2 * df, 0.012 * tj.hz) && !hs[h]) { hs[h] = 1; w += tj.sporgenza_db; }
        });
        var hl = Object.keys(hs).map(Number).sort(function (p, q) { return p - q; });
        if (hl.length < 3) continue;
        var consecutive = hl.some(function (h, i) { return i > 0 && h - hl[i - 1] === 1; });
        var density = hl.length / (hl[hl.length - 1] - hl[0] + 1);
        if (!consecutive || density < 0.5) continue;
        var score = w * hl.length * density * (hs[1] ? 1.3 : 1);
        if (!best || score > best.score) best = { f0: f0, hs: hl, score: score };
      }
    });
    return best ? { fondamentale_hz: r(best.f0, 1), armoniche_trovate: best.hs, cicli_al_minuto: r(best.f0 * 60, 0) } : null;
  }

  // ---------- modulazione dell'inviluppo ----------
  function analyzeModulation(S) {
    var kmin = Math.max(1, Math.ceil(100 / S.df)), F = S.frames;
    if (F < 64) return null;
    var env = new Float64Array(F), mean = 0, t, k;
    for (t = 0; t < F; t++) { var s = 0, pb = t * S.bins; for (k = kmin; k < S.bins; k++) s += S.P[pb + k]; env[t] = Math.sqrt(s); mean += env[t]; }
    mean /= F;
    var N = nextPow2(F), fft = new FFT(N), re = new Float64Array(N), im = new Float64Array(N), wsum = 0;
    for (t = 0; t < F; t++) { var w = 0.5 - 0.5 * Math.cos(2 * Math.PI * t / F); re[t] = (env[t] - mean) * w; wsum += w; }
    fft.transform(re, im);
    var df = 1 / (N * S.dt), k0 = Math.max(2, Math.ceil(1.5 / df)), k1 = Math.min(N / 2 - 2, Math.floor(60 / df)), mags = [], best = -1, bv = 0;
    if (k1 - k0 < 8) return null;
    for (k = k0; k <= k1; k++) { var m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); mags.push(m); if (m > bv) { bv = m; best = k; } }
    var med = median(mags), prom = dB((bv * bv) / (med * med + 1e-30)), depth = 2 * bv / (wsum * mean + 1e-30);
    var fm = best * df;
    if (prom < (fm < 4 ? 24 : 16) || depth < 0.1) return null;
    return { frequenza_hz: r(best * df, 2), profondita: r(Math.min(1, depth), 2), sporgenza_db: r(prom, 1) };
  }

  // ---------- livelli ----------
  function analyzeLevels(x, fs) {
    var n = x.length, peak = 0, sum = 0, clip = 0, i;
    for (i = 0; i < n; i++) { var a = Math.abs(x[i]); if (a > peak) peak = a; sum += x[i] * x[i]; if (a >= 0.985) clip++; }
    var rms = Math.sqrt(sum / Math.max(1, n));
    var fl = Math.max(64, Math.round(0.05 * fs)), fr = Math.max(1, Math.floor(n / fl)), lv = new Float64Array(fr);
    for (var f = 0; f < fr; f++) { var s = 0; for (i = f * fl; i < (f + 1) * fl; i++) s += x[i] * x[i]; lv[f] = 10 * Math.log10(s / fl + 1e-12); }
    var sl = sortedCopy(lv), slots = Math.min(60, fr), curve = [];
    for (var q = 0; q < slots; q++) {
      var a0 = Math.floor(q * fr / slots), b0 = Math.max(a0 + 1, Math.floor((q + 1) * fr / slots)), m = -200;
      for (i = a0; i < b0; i++) if (lv[i] > m) m = lv[i];
      curve.push(r(m, 1));
    }
    return {
      rms_dbfs: r(20 * Math.log10(rms + 1e-9), 1), picco_dbfs: r(20 * Math.log10(peak + 1e-9), 1),
      saturazione_pct: r(100 * clip / Math.max(1, n), 2),
      fondo_dbfs: r(quantileSorted(sl, 0.1), 1), dinamica_db: r(quantileSorted(sl, 0.95) - quantileSorted(sl, 0.1), 1),
      curva_dbfs: curve
    };
  }

  // ---------- spettrogramma ridotto per il disegno ----------
  function reducedSpectrogram(S, W, H, fmin) {
    var fmax = S.fs / 2, cols = Math.min(W, S.frames), data = new Uint8Array(cols * H), tmp = new Float32Array(cols * H), mx = -1e9, bins = S.bins;
    var edges = new Float64Array(H + 1);
    for (var h = 0; h <= H; h++) edges[h] = fmin * Math.pow(fmax / fmin, h / H);
    for (var c = 0; c < cols; c++) {
      var t0 = Math.floor(c * S.frames / cols), t1 = Math.max(t0 + 1, Math.floor((c + 1) * S.frames / cols));
      for (h = 0; h < H; h++) {
        var k0 = Math.min(bins - 1, Math.max(1, Math.round(edges[h] / S.df))), k1 = Math.min(bins - 1, Math.max(k0, Math.round(edges[h + 1] / S.df) - 1)), m = 0;
        for (var t = t0; t < t1; t++) { var pb = t * bins; for (var k = k0; k <= k1; k++) if (S.P[pb + k] > m) m = S.P[pb + k]; }
        var v = dB(m); tmp[c * H + h] = v; if (v > mx) mx = v;
      }
    }
    // Fondo di ogni riga = mediana nel tempo, poi lisciata sulle righe vicine: toglie la pendenza dello spettro
    // (i bassi dominano sempre) ma lascia in vista le note strette e tutto ciò che sporge dal fondo.
    var rowMed = new Float64Array(H), colBuf = new Float32Array(cols), base = new Float64Array(H), nb = [];
    for (h = 0; h < H; h++) {
      for (c = 0; c < cols; c++) colBuf[c] = tmp[c * H + h];
      var sorted = Float32Array.from(colBuf); sorted.sort();
      rowMed[h] = sorted[Math.floor((cols - 1) * 0.4)];
    }
    for (h = 0; h < H; h++) {
      nb.length = 0;
      for (var j = Math.max(0, h - 7); j <= Math.min(H - 1, h + 7); j++) nb.push(rowMed[j]);
      nb.sort(function (p, q) { return p - q; });
      base[h] = nb[Math.floor(nb.length * 0.35)];
    }
    var lo = -4, range = 40;
    for (c = 0; c < cols; c++) for (h = 0; h < H; h++) {
      var d = tmp[c * H + h] - base[h];
      data[c * H + h] = Math.max(0, Math.min(255, Math.round(255 * (d - lo) / range)));
    }
    return { w: cols, h: H, fmin: fmin, fmax: fmax, data: data };
  }

  // ---------- firma: descrizione a regole, senza IA ----------
  function fmtHz(f) { return f >= 1000 ? (r(f / 1000, f >= 10000 ? 0 : 1) + " kHz").replace(".", ",") : r(f, 0) + " Hz"; }
  function signature(m) {
    var usable = (m.eventi.gruppi || []).filter(function (g) {
      return !g.probabile_segnale_elettronico && ((g.eventi >= 4 && g.volume_sul_fondo_db.mediana >= 8) || (g.eventi >= 2 && g.volume_sul_fondo_db.mediana >= 18));
    });
    var main = usable.filter(function (g) { return !g.possibile_disturbo; })[0] || null;
    var doubtful = !main ? usable.filter(function (g) { return g.possibile_disturbo && g.volume_sul_fondo_db.mediana >= 15; })[0] || null : null;
    var tone = (m.toni || []).filter(function (t) { return t.tipo === "stabile" && t.presenza >= 0.5 && t.sporgenza_db >= 12; }).sort(function (a, b) { return b.sporgenza_db - a.sporgenza_db; })[0] || null;
    var parts = [], tipo = "fruscio", f, name;
    if (main) {
      f = main.frequenza_hz;
      if (main.durata_tipica_ms >= 150 && main.tipo === "tonale") { tipo = "cigolio a tratti"; name = "Cigolio o fischio a tratti"; }
      else if (main.tipo !== "tonale") {
        if (f < 400) { tipo = "colpi sordi"; name = "Colpi sordi"; }
        else if (f < 2500) { tipo = "colpi secchi"; name = "Colpi o battiti secchi"; }
        else { tipo = "schiocchi"; name = "Schiocchi o click"; }
      }
      else if (f < 250) { tipo = "colpi sordi"; name = "Colpi sordi"; }
      else if (f < 600) { tipo = "battito"; name = "Battito o picchiettio"; }
      else if (f < 2500) { tipo = "ticchettio"; name = "Ticchettio secco"; }
      else { tipo = "tintinnio"; name = "Tintinnio o click metallico"; }
      var s = name + ": " + main.eventi + " eventi" + (main.regolarita === "non valutabile" ? " isolati" : "");
      if (main.ritmo_al_secondo && main.regolarita !== "non valutabile") s += ", circa " + String(main.ritmo_al_secondo).replace(".", ",") + " al secondo (" + main.regolarita + ")";
      s += ", ciascuno di circa " + main.durata_tipica_ms + " ms";
      if (main.tipo === "tonale") s += ", con una nota attorno a " + fmtHz(f);
      s += ".";
      if (main.andamento_volume !== "stabile") s += " Il volume " + main.andamento_volume + ".";
      parts.push(s);
    }
    if (tone) {
      f = tone.hz;
      var tn = f < 120 ? "Rombo o ronzio grave" : f < 400 ? "Ronzio" : f < 1200 ? "Ululato o sibilo" : f < 4000 ? "Fischio" : "Sibilo acuto o stridio";
      if (!main) tipo = tn.split(" ")[0].toLowerCase();
      else tipo = tipo + " + " + tn.split(" ")[0].toLowerCase();
      var st = tn + " continuo attorno a " + fmtHz(f) + ", presente per il " + Math.round(tone.presenza * 100) + "% del tempo";
      if (m.serie_armonica) st += ", con armoniche su una base di " + fmtHz(m.serie_armonica.fondamentale_hz) + " (tipico di qualcosa che ruota o vibra a ritmo fisso)";
      parts.push(st + ".");
    }
    if (!main && !tone && doubtful) {
      tipo = "incerto";
      parts.push(doubtful.eventi + " eventi brevi attorno a " + fmtHz(doubtful.frequenza_hz) + ", senza un ritmo: possono essere il rumore cercato, ma anche voce, fruscio o telefono mosso.");
    } else if (!main && !tone) {
      if (m.modulazione) { tipo = "rumore ciclico"; parts.push("Rumore che pulsa circa " + String(m.modulazione.frequenza_hz).replace(".", ",") + " volte al secondo, senza una nota precisa."); }
      else {
        var c = m.spettro.centroide_hz;
        tipo = c < 500 ? "rombo" : c < 2500 ? "fruscio" : "soffio";
        parts.push((c < 500 ? "Rombo o rotolamento sordo" : c < 2500 ? "Fruscio o sfregamento" : "Soffio o sibilo d'aria") + " a banda larga, senza colpi né note precise.");
      }
    }
    var el = (m.eventi.gruppi || []).filter(function (g) { return g.probabile_segnale_elettronico; })[0];
    if (el) parts.push("C'è anche un bip regolare a " + fmtHz(el.frequenza_hz) + ": sembra un avviso elettronico, non un rumore meccanico.");
    return { tipo: tipo, testo: parts.join(" ") };
  }

  // ---------- analisi completa ----------
  function analyze(samples, fs, opts) {
    opts = opts || {};
    var progress = opts.onProgress || function () {};
    var maxS = opts.maxSeconds || 120, cut = false, x = samples;
    if (x.length > maxS * fs) { x = x.subarray(0, Math.floor(maxS * fs)); cut = true; }
    // togli la componente continua
    var mean = 0, i; for (i = 0; i < x.length; i++) mean += x[i]; mean /= Math.max(1, x.length);
    if (Math.abs(mean) > 1e-4) { var y = new Float32Array(x.length); for (i = 0; i < x.length; i++) y[i] = x[i] - mean; x = y; }
    var duration = x.length / fs, cache = {};
    progress(0.05, "Livelli");
    var lev = analyzeLevels(x, fs);
    progress(0.12, "Spettrogramma");
    var N = Math.max(128, nearPow2(0.016 * fs)), S = stft(x, fs, N, N >> 2);
    progress(0.4, "Rumore di fondo");
    var B = background(S, 2.0, 0.25);
    progress(0.55, "Colpi e ticchettii");
    var fcut = effectiveBand(S, fs);
    var det = detectEvents(x, S, B, cache, 0.9 * fcut);
    var raw = groupEvents(det.events);
    // ricerca mirata sui gruppi tonali con abbastanza eventi
    var groups = [];
    raw.forEach(function (g) {
      if (g.tonal && !g.low && g.ev.length >= 4 && g.fmed >= 4 * S.df) {
        var seed = median(g.ev.map(function (e) { return e.lev; }));
        var mdet = matchedDetect(x, S, B, g.fmed, cache, seed);
        if (mdet.length >= g.ev.length * 0.7) g = { tonal: true, ev: mdet, fmed: g.fmed };
      }
      if (g.ev.length >= 2) {
        var dg = describeGroup(g, duration);
        if (dg.volume_sul_fondo_db.mediana >= 8) groups.push(dg);
      }
    });
    var beeps = [];
    groups.forEach(function (g) { if (g.probabile_segnale_elettronico) g._ev.forEach(function (e) { beeps.push([e.on - 0.02, e.on + e.dur + 0.02]); }); });
    if (beeps.length) {
      groups = groups.map(function (g) {
        if (g.probabile_segnale_elettronico) return g;
        var rest = g._ev.filter(function (e) { return !beeps.some(function (b) { return e.on >= b[0] && e.on <= b[1]; }); });
        if (rest.length === g._ev.length) return g;
        if (rest.length < 2) return null;
        var d = describeGroup({ tonal: g.tipo === "tonale", ev: rest, fmed: g.frequenza_hz }, duration);
        return d.volume_sul_fondo_db.mediana >= 8 ? d : null;
      }).filter(Boolean);
    }
    var tonalTimes = [];
    groups.forEach(function (g) { if (g.tipo === "tonale") g._ev.forEach(function (e) { tonalTimes.push(e.on); }); });
    tonalTimes.sort(function (a, b) { return a - b; });
    function nearTonal(t) {
      var lo = 0, hi = tonalTimes.length - 1;
      while (lo < hi) { var mid = (lo + hi) >> 1; if (tonalTimes[mid] < t) lo = mid + 1; else hi = mid; }
      return (lo < tonalTimes.length && Math.abs(tonalTimes[lo] - t) < 0.025) || (lo > 0 && Math.abs(tonalTimes[lo - 1] - t) < 0.025);
    }
    groups = groups.map(function (g) {
      if (g.tipo === "tonale") return g;
      var rest = g._ev.filter(function (e) { return !nearTonal(e.on); });
      if (rest.length === g._ev.length) return g;
      if (rest.length < 2) return null;
      var d = describeGroup({ tonal: false, ev: rest, fmed: g.frequenza_hz }, duration);
      return d.volume_sul_fondo_db.mediana >= 8 ? d : null;
    }).filter(Boolean);
    groups.forEach(function (g) { if (g.tipo === "tonale") g._score *= 1.5; });
    groups.sort(function (a, b) { return b._score - a._score; });
    // gruppi tonali vicini (stesso fenomeno contato due volte): tieni il più forte
    var kept = [];
    groups.forEach(function (g) {
      if (kept.some(function (h) { return h.tipo === g.tipo && Math.abs(Math.log(h.frequenza_hz / g.frequenza_hz)) < 0.09; })) return;
      // stesso fenomeno visto due volte: la maggior parte degli istanti coincide con un gruppo più forte
      var same = kept.some(function (h) {
        var hit = 0;
        g._ev.forEach(function (e) { if (h._ev.some(function (o) { return Math.abs(o.on - e.on) < 0.02; })) hit++; });
        return hit >= 0.6 * g._ev.length;
      });
      if (same) return;
      kept.push(g);
    });
    var isolated = det.events.length - raw.reduce(function (s, g) { return s + (g.ev.length >= 2 ? g.ev.length : 0); }, 0);
    progress(0.75, "Note e armoniche");
    var tn = analyzeTones(x, fs);
    var toni = tn.toni.filter(function (t) {
      if (t.hz > 0.92 * fcut) return false; // oltre la banda utile: residui del ricampionamento, non suoni
      if (t.tipo === "stabile") {
        if (t.presenza < 0.5) return false;
        if (t.hz > 12000 && t.sporgenza_db < 15) return false;
        return !kept.some(function (g) { return g.tipo === "tonale" && Math.abs(Math.log(t.hz / g.frequenza_hz)) < 0.05; });
      }
      return !kept.some(function (g) {
        var f = g.frequenza_hz, hi = g.possibile_disturbo ? 6 : 2.2;
        return t.hz > f / 2.2 && t.hz < f * hi;
      });
    });
    kept = kept.filter(function (g) {
      if (g.tipo !== "tonale" || g.frequenza_hz >= 400) return true;
      return !toni.some(function (t) { return t.tipo === "stabile" && t.presenza >= 0.8 && Math.abs(Math.log(t.hz / g.frequenza_hz)) < 0.2; });
    });
    var tratti = toni.filter(function (t) { return t.tipo === "a tratti"; }).sort(function (a, b) { return b.sporgenza_db - a.sporgenza_db; }).slice(0, 3);
    toni = toni.filter(function (t) { return t.tipo !== "a tratti" || tratti.indexOf(t) >= 0; });
    var serie = harmonicSeries(toni, tn.risoluzione_hz);
    progress(0.9, "Pulsazioni");
    var mod = analyzeModulation(S);
    // una pulsazione che coincide col ritmo di un bip elettronico non è un'informazione in più
    if (mod && kept.some(function (g) { return g.probabile_segnale_elettronico && g.ritmo_al_secondo && Math.abs(g.ritmo_al_secondo - mod.frequenza_hz) < 0.06 * mod.frequenza_hz; })) mod = null;
    // con un treno di eventi chiaro, una pulsazione che non ne segue il ritmo è solo l'andamento delle sequenze
    if (mod && kept.some(function (g) { return !g.possibile_disturbo && g.eventi >= 6 && g.ritmo_al_secondo && Math.abs(g.ritmo_al_secondo - mod.frequenza_hz) > 0.15 * mod.frequenza_hz; })) mod = null;
    var note = [];
    if (duration < 3) note.push("Registrazione molto corta: meno di 3 secondi.");
    if (lev.saturazione_pct > 0.5) note.push("Audio saturato: il microfono era troppo vicino o il suono troppo forte.");
    if (lev.rms_dbfs < -55) note.push("Volume molto basso: il rumore emerge poco dal fondo.");
    if (cut) note.push("Analizzati solo i primi " + maxS + " secondi.");
    if (fcut < 0.8 * fs / 2 && fcut <= 12000) note.push("L'audio arriva solo fino a circa " + String(r(fcut / 1000, 1)).replace(".", ",") + " kHz (registrazione compressa): i suoni più acuti non si possono valutare.");
    if (lev.dinamica_db < 4 && !kept.length && !toni.length) note.push("Suono molto uniforme: nessun evento o nota che spicchi.");
    var top = kept.slice(0, 4), draw = [];
    top.forEach(function (g, gi) { g._ev.forEach(function (e) { draw.push({ t: r(e.on, 3), f: r(e.f, 0), g: gi, el: g.probabile_segnale_elettronico ? 1 : 0 }); }); });
    top.forEach(function (g) { delete g._ev; delete g._score; });
    var misure = {
      durata_s: r(duration, 2),
      campionamento_hz: fs,
      livelli: lev,
      eventi: { totale_rilevati: det.events.length, isolati: Math.max(0, isolated), gruppi: top },
      toni: toni,
      serie_armonica: serie,
      modulazione: mod,
      spettro: tn.spettro,
      banda_utile_hz: r(fcut, 0),
      note_qualita: note
    };
    misure.firma = signature(misure);
    progress(0.97, "Disegno");
    var spec = reducedSpectrogram(S, opts.specWidth || 560, opts.specHeight || 96, 60);
    spec.dur = duration;
    progress(1, "Fatto");
    return { misure: misure, spettrogramma: spec, eventi: draw };
  }

  var api = { analyze: analyze, FFT: FFT, stft: stft, version: "1.1.0" };

  // Worker
  if (typeof self !== "undefined" && typeof window === "undefined" && typeof module === "undefined") {
    self.onmessage = function (ev) {
      var d = ev.data, out;
      try {
        out = analyze(d.samples, d.sampleRate, {
          maxSeconds: d.maxSeconds, specWidth: d.specWidth, specHeight: d.specHeight,
          onProgress: function (p, fase) { self.postMessage({ type: "progress", p: (d.modello ? 0.7 : 1) * p, fase: fase }); }
        });
      } catch (e) { self.postMessage({ type: "error", message: String(e && e.message || e) }); return; }
      var fine = function () { self.postMessage({ type: "result", result: out }, [out.spettrogramma.data.buffer]); };
      if (!d.modello) return fine();
      // Secondo ascolto con il modello addestrato (yamnet.js). Se manca o fallisce, restano le sole misure.
      var ascolta = function () {
        try {
          var x = d.samples, lim = Math.floor((d.maxSeconds || 90) * d.sampleRate);
          if (x.length > lim) x = x.subarray(0, lim);
          out.ascolto = self.Yamnet.ascolta(x, d.sampleRate, { passo: 48, maxFinestre: 24, tempoMax: 7000, eat: self.EAT && self.EAT.pronto() ? self.EAT : null,
            onProgress: function (p) { self.postMessage({ type: "progress", p: 0.7 + 0.3 * p, fase: "Modello" }); } });
        } catch (e) { out.ascolto = null; out.ascolto_errore = String(e && e.message || e); }
        fine();
      };
      // EfficientAT (1.5): facoltativo. Se il file manca o non si carica, il tipo di rumore lo dà YAMNet come nella 1.4.
      var conEat = function (dopo) {
        if (!d.modelloEat) return dopo();
        try { if (!self.EAT) importScripts("eat.js"); } catch (e) { return dopo(); }
        if (self.EAT.pronto()) return dopo();
        fetch(d.modelloEat).then(function (r) { if (!r.ok) throw new Error("pesi non trovati"); return /\.json$/.test(d.modelloEat) ? r.json().then(function (j) {
            var bin = atob(j.dati), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8.buffer; }) : r.arrayBuffer(); })
          .then(function (buf) { self.EAT.carica(buf); }).catch(function (e) { out.eat_errore = String(e && e.message || e); }).then(dopo);
      };
      var ascoltaPrima = ascolta; ascolta = function () { conEat(ascoltaPrima); };
      try {
        if (!self.Yamnet) importScripts("yamnet.js");
        if (self.Yamnet.pronto()) return ascolta();
        // I pesi sono un file binario; dove si possono pubblicare solo file di testo (l'anteprima dentro Claude) sono gli stessi byte in base64 dentro un JSON.
        fetch(d.modello).then(function (r) { if (!r.ok) throw new Error("pesi non trovati"); return /\.json$/.test(d.modello) ? r.json().then(function (j) {
            var bin = atob(j.dati), u8 = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return u8.buffer; }) : r.arrayBuffer(); })
          .then(function (buf) { self.Yamnet.carica(buf); ascolta(); })
          .catch(function (e) { out.ascolto = null; out.ascolto_errore = String(e && e.message || e); fine(); });
      } catch (e) { out.ascolto = null; out.ascolto_errore = String(e && e.message || e); fine(); }
    };
  }
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.NoiseEngine = api;
})(typeof self !== "undefined" ? self : this);
