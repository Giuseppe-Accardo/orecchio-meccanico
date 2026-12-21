/* Orecchio meccanico: secondo ascolto, con un modello addestrato.
   YAMNet è una rete neurale di Google (licenza Apache 2.0) addestrata su milioni di spezzoni audio di YouTube (AudioSet)
   a riconoscere 521 tipi di suono. Qui gira per intero nel telefono: questo file calcola lo spettro (log-mel) e la rete
   (MobileNet v1), leggendo i pesi da models/yamnet.bin. Nessuna libreria esterna, nessuna rete.

   A che cosa serve nell'app: dire CHE TIPO di suono c'è (cigolio, fischio, rombo...) e che cos'altro si sente
   (voce, musica, silenzio). Non conosce i guasti: la causa la stima kb.js dalle risposte.

   Il tipo di rumore lo decide una "testa" addestrata apposta per quest'app (i suoi pesi stanno nello stesso file):
   legge l'impronta che YAMNet calcola per ogni finestra (1024 numeri) e sceglie fra nove tipi di rumore più "altro".
   È stata addestrata su registrazioni reali (ESC-50) rese difficili apposta: volume basso e rumore di veicolo sotto.
   La corrispondenza scritta a mano fra le 521 classi e i tipi (MAPPA, qui sotto) resta come spiegazione e come riserva.

   Funziona come script della pagina, dentro un Worker e come modulo Node (per le prove). */
(function (root) {
  "use strict";
  var SR = 16000, WIN = 400, HOP = 160, NFFT = 512, NBIN = 257, NMEL = 64, PATCH = 96;
  var TIPI = ["tic", "colpo", "battito", "cigolio", "fischio", "stridio", "ronzio", "rombo", "fruscio", "sferra", "vibra"];
  // Scelti sulle pieghe 1-2 di ESC-50 e verificati sulle pieghe 3-5 (vedi README): media e massimo alla pari,
  // classi generiche di "veicolo" a un quarto, combinazione "o rumoroso", sotto 0,10 il modello si astiene.
  var ALPHA = 0.5, PESO_GENERICHE = 0.25, SOGLIA = 0.1;

  // ---------- corrispondenza classi -> tipi di rumore (scritta sul significato delle classi, non sui dati di prova) ----------
  var MAPPA = {
    "Tick": { tic: 1 }, "Tick-tock": { tic: 1 }, "Clock": { tic: .6 }, "Clicking": { tic: 1 }, "Ratchet, pawl": { tic: 1 }, "Typing": { tic: .8 }, "Computer keyboard": { tic: .8 },
    "Typewriter": { tic: .6, sferra: .2 }, "Tap": { tic: .7, colpo: .3 }, "Finger snapping": { tic: .6 }, "Drip": { tic: .6 }, "Raindrop": { tic: .4, fruscio: .3 },
    "Crackle": { tic: .5, sferra: .3 }, "Crack": { tic: .5, colpo: .3 }, "Clickety-clack": { tic: .5, sferra: .5 }, "Camera": { tic: .4 }, "Single-lens reflex camera": { tic: .4 },
    "Patter": { tic: .4, colpo: .2 }, "Scissors": { tic: .3, stridio: .2 },
    "Thump, thud": { colpo: 1 }, "Thunk": { colpo: 1 }, "Knock": { colpo: .8, battito: .2 }, "Slam": { colpo: .8 }, "Bang": { colpo: .8 }, "Whack, thwack": { colpo: .7 },
    "Boom": { colpo: .6, rombo: .3 }, "Door": { colpo: .4 }, "Cupboard open or close": { colpo: .4, cigolio: .2 }, "Drawer open or close": { colpo: .4, fruscio: .2 },
    "Walk, footsteps": { colpo: .5, tic: .2 }, "Basketball bounce": { colpo: .6 }, "Bouncing": { colpo: .5 }, "Slap, smack": { colpo: .4, tic: .2 }, "Burst, pop": { colpo: .4, tic: .2 },
    "Plop": { colpo: .3 }, "Chop": { colpo: .5 }, "Wood": { colpo: .3, tic: .2 }, "Run": { colpo: .4 },
    "Engine knocking": { battito: 1 }, "Hammer": { battito: .8, colpo: .2 }, "Jackhammer": { battito: .6, sferra: .3 }, "Throbbing": { battito: .4, rombo: .4, vibra: .2 },
    "Pulse": { battito: .3 }, "Sewing machine": { battito: .5, tic: .3, sferra: .2 }, "Machine gun": { battito: .5 }, "Heart sounds, heartbeat": { battito: .3, colpo: .2 },
    "Squeak": { cigolio: 1 }, "Creak": { cigolio: 1 }, "Mouse": { cigolio: .3 }, "Chirp, tweet": { cigolio: .3, fischio: .3 }, "Cricket": { cigolio: .4, fischio: .3 }, "Chirp tone": { cigolio: .3, fischio: .3 },
    "Pulleys": { cigolio: .4, ronzio: .3 },
    "Whistle": { fischio: 1 }, "Whistling": { fischio: .8 }, "Steam whistle": { fischio: .8 }, "Squeal": { fischio: .5, stridio: .5 }, "Sine wave": { fischio: .7 }, "Train whistle": { fischio: .6 },
    "Dental drill, dentist's drill": { fischio: .6, ronzio: .3 }, "Siren": { fischio: .5 }, "Zing": { fischio: .4 }, "Mosquito": { fischio: .4, ronzio: .4 },
    "Vehicle horn, car horn, honking": { fischio: .3, ronzio: .2 }, "Toot": { fischio: .3 }, "Train horn": { fischio: .3, ronzio: .2 }, "Air horn, truck horn": { fischio: .3, ronzio: .2 },
    "Police car (siren)": { fischio: .4 }, "Ambulance (siren)": { fischio: .4 }, "Fire engine, fire truck (siren)": { fischio: .4 }, "Civil defense siren": { fischio: .4 }, "Emergency vehicle": { fischio: .3 },
    "Tire squeal": { stridio: .7, fischio: .3 }, "Skidding": { stridio: .6, fruscio: .2 }, "Train wheels squealing": { stridio: .8, fischio: .2 }, "Scrape": { stridio: 1 }, "Scratch": { stridio: .7 },
    "Filing (rasp)": { stridio: .8 }, "Sanding": { stridio: .6, fruscio: .4 }, "Sawing": { stridio: .6, fruscio: .3 }, "Rub": { stridio: .5, fruscio: .5 }, "Crunch": { stridio: .3, sferra: .2 },
    "Crushing": { stridio: .3, sferra: .2 }, "Air brake": { fruscio: .5, fischio: .3 },
    "Hum": { ronzio: 1 }, "Mains hum": { ronzio: 1 }, "Buzz": { ronzio: .8, vibra: .2 }, "Whir": { ronzio: .8, fruscio: .2 }, "Mechanical fan": { ronzio: .5, fruscio: .5 },
    "Air conditioning": { ronzio: .5, fruscio: .5 }, "Vacuum cleaner": { ronzio: .6, fruscio: .4 }, "Electric shaver, electric razor": { ronzio: .8 }, "Electric toothbrush": { ronzio: .8 },
    "Hair dryer": { ronzio: .4, fruscio: .6 }, "Blender": { ronzio: .6, sferra: .2 }, "Drill": { ronzio: .7 }, "Power tool": { ronzio: .6 }, "Light engine (high frequency)": { ronzio: .6, rombo: .3 },
    "Chainsaw": { ronzio: .6, rombo: .3 }, "Lawn mower": { ronzio: .5, rombo: .5 }, "Insect": { ronzio: .5 }, "Fly, housefly": { ronzio: .6 }, "Bee, wasp, etc.": { ronzio: .7 },
    "Power windows, electric windows": { ronzio: .7 }, "Buzzer": { ronzio: .5 }, "Printer": { ronzio: .4, sferra: .2 }, "Microwave oven": { ronzio: .6 }, "Pump (liquid)": { ronzio: .5 },
    "Propeller, airscrew": { ronzio: .5, rombo: .5 }, "Gears": { ronzio: .5, sferra: .3 }, "Didgeridoo": { ronzio: .3 },
    "Rumble": { rombo: 1 }, "Engine": { rombo: .7, ronzio: .2 }, "Heavy engine (low frequency)": { rombo: 1 }, "Medium engine (mid frequency)": { rombo: .7, ronzio: .3 }, "Idling": { rombo: .8 },
    "Accelerating, revving, vroom": { rombo: .7, ronzio: .2 }, "Vehicle": { rombo: .5 }, "Motor vehicle (road)": { rombo: .6 }, "Car": { rombo: .5 }, "Truck": { rombo: .7 }, "Bus": { rombo: .7 },
    "Motorcycle": { rombo: .6, ronzio: .2 }, "Traffic noise, roadway noise": { rombo: .6, fruscio: .4 }, "Car passing by": { rombo: .4, fruscio: .4 }, "Race car, auto racing": { rombo: .5, ronzio: .3 },
    "Train": { rombo: .6, sferra: .2 }, "Rail transport": { rombo: .6, sferra: .2 }, "Railroad car, train wagon": { rombo: .5, sferra: .3 }, "Subway, metro, underground": { rombo: .6 },
    "Aircraft": { rombo: .6 }, "Aircraft engine": { rombo: .6, ronzio: .3 }, "Jet engine": { rombo: .5, fruscio: .5 }, "Fixed-wing aircraft, airplane": { rombo: .6 }, "Helicopter": { rombo: .5, battito: .4 },
    "Thunder": { rombo: .6 }, "Thunderstorm": { rombo: .4, fruscio: .3 }, "Motorboat, speedboat": { rombo: .6 }, "Roll": { rombo: .6 }, "Skateboard": { rombo: .5, sferra: .3 },
    "Engine starting": { rombo: .5, ronzio: .3, sferra: .2 }, "Boat, Water vehicle": { rombo: .3 }, "Ship": { rombo: .4 },
    "Rustle": { fruscio: 1 }, "Hiss": { fruscio: 1 }, "Wind": { fruscio: .9 }, "Wind noise (microphone)": { fruscio: .8 }, "Rustling leaves": { fruscio: .8 }, "White noise": { fruscio: 1 },
    "Pink noise": { fruscio: .9 }, "Static": { fruscio: .8 }, "Noise": { fruscio: .6 }, "Environmental noise": { fruscio: .4 }, "Rain": { fruscio: .9 }, "Rain on surface": { fruscio: .8 },
    "Whoosh, swoosh, swish": { fruscio: .7 }, "Spray": { fruscio: .8 }, "Sizzle": { fruscio: .7 }, "Frying (food)": { fruscio: .6 }, "Waterfall": { fruscio: .8 }, "Stream": { fruscio: .6 },
    "Waves, surf": { fruscio: .7 }, "Ocean": { fruscio: .7 }, "Water tap, faucet": { fruscio: .6 }, "Water": { fruscio: .4 }, "Breathing": { fruscio: .4 }, "Crumpling, crinkling": { fruscio: .5, sferra: .3 },
    "Steam": { fruscio: .6, fischio: .3 }, "Tearing": { fruscio: .5, stridio: .3 }, "Toilet flush": { fruscio: .6 }, "Pour": { fruscio: .5 }, "Gush": { fruscio: .6 },
    "Rattle": { sferra: 1 }, "Clatter": { sferra: 1 }, "Jingle, tinkle": { sferra: .8 }, "Chink, clink": { sferra: .8 }, "Clang": { sferra: .7, colpo: .3 }, "Keys jangling": { sferra: .9 },
    "Coin (dropping)": { sferra: .7 }, "Dishes, pots, and pans": { sferra: .6 }, "Cutlery, silverware": { sferra: .6 }, "Rattle (instrument)": { sferra: .6 }, "Maraca": { sferra: .5 },
    "Shatter": { sferra: .7 }, "Glass": { sferra: .5 }, "Smash, crash": { sferra: .5, colpo: .3 }, "Breaking": { sferra: .5, colpo: .2 }, "Jingle bell": { sferra: .5 }, "Wind chime": { sferra: .4 },
    "Cowbell": { sferra: .3 },
    "Vibration": { vibra: 1 }
  };
  // Classi che in un veicolo ci sono quasi sempre: dicono "è un'auto in moto", non quale rumore anomalo c'è.
  var GENERICHE = ["Vehicle", "Motor vehicle (road)", "Car", "Truck", "Bus", "Engine", "Idling", "Medium engine (mid frequency)", "Heavy engine (low frequency)", "Light engine (high frequency)",
    "Accelerating, revving, vroom", "Engine starting", "Traffic noise, roadway noise", "Car passing by", "Motorcycle", "Race car, auto racing", "Boat, Water vehicle", "Aircraft", "Rail transport"];
  // Contesto: non il tipo di rumore, ma che cos'altro c'è nella registrazione.
  var CONTESTO = {
    voce: ["Speech", "Child speech, kid speaking", "Conversation", "Narration, monologue", "Babbling", "Shout", "Yell", "Whispering", "Laughter", "Chatter", "Crowd", "Hubbub, speech noise, speech babble", "Singing", "Cough", "Throat clearing", "Television", "Radio", "Speech synthesizer", "Crying, sobbing", "Baby cry, infant cry"],
    musica: ["Music", "Musical instrument", "Pop music", "Rock music", "Hip hop music", "Electronic music", "Song", "Background music", "Drum kit", "Guitar", "Piano"],
    silenzio: ["Silence"],
    bip: ["Beep, bleep", "Reversing beeps", "Alarm", "Alarm clock", "Ping", "Ding", "Smoke detector, smoke alarm", "Fire alarm", "Car alarm", "Telephone", "Telephone bell ringing", "Ringtone", "Busy signal", "Dial tone", "Telephone dialing, DTMF", "Doorbell", "Ding-dong", "Electronic tuner"],
    motore: ["Engine", "Idling", "Medium engine (mid frequency)", "Heavy engine (low frequency)", "Light engine (high frequency)", "Accelerating, revving, vroom", "Engine knocking"],
    avviamento: ["Engine starting"],
    vento_mic: ["Wind noise (microphone)"]
  };
  // Nomi in italiano delle classi che si vedono più spesso (le altre restano in inglese).
  var IT = { "Speech": "voce", "Silence": "silenzio", "Music": "musica", "Vehicle": "veicolo", "Car": "automobile", "Engine": "motore", "Idling": "motore al minimo", "Engine starting": "avviamento del motore",
    "Engine knocking": "motore che batte", "Accelerating, revving, vroom": "accelerata", "Motor vehicle (road)": "veicolo su strada", "Truck": "camion", "Motorcycle": "moto", "Tick": "tic", "Tick-tock": "tic-tac",
    "Clicking": "click", "Ratchet, pawl": "cricchetto", "Typing": "battitura su tasti", "Computer keyboard": "tastiera", "Tap": "colpetto", "Thump, thud": "tonfo", "Thunk": "colpo sordo", "Knock": "bussata",
    "Slam": "sbattuta", "Bang": "botto", "Hammer": "martello", "Throbbing": "pulsazione", "Squeak": "squittio", "Creak": "cigolio", "Whistle": "fischio", "Squeal": "stridio acuto", "Tire squeal": "stridio di gomme",
    "Skidding": "sgommata", "Scrape": "raschiamento", "Scratch": "graffio", "Rub": "sfregamento", "Hum": "ronzio", "Mains hum": "ronzio elettrico", "Buzz": "ronzio vibrante", "Whir": "ronzio di motorino",
    "Mechanical fan": "ventola", "Air conditioning": "aria condizionata", "Rumble": "rombo", "Roll": "rotolamento", "Rustle": "fruscio", "Hiss": "sibilo d'aria", "Wind": "vento", "Wind noise (microphone)": "vento sul microfono",
    "White noise": "rumore bianco", "Noise": "rumore", "Static": "fruscio elettrico", "Rain": "pioggia", "Rattle": "sferragliamento", "Clatter": "sbatacchiamento", "Jingle, tinkle": "tintinnio", "Chink, clink": "tintinnio di metallo",
    "Clang": "clangore", "Vibration": "vibrazione", "Beep, bleep": "bip", "Reversing beeps": "bip di retromarcia", "Alarm": "allarme", "Inside, small room": "interno, ambiente piccolo", "Animal": "animale",
    "Power windows, electric windows": "alzacristalli elettrico", "Gears": "ingranaggi", "Pulleys": "pulegge", "Mechanisms": "meccanismi", "Sewing machine": "macchina da cucire", "Door": "porta",
    "Walk, footsteps": "passi", "Sine wave": "nota pura", "Siren": "sirena", "Traffic noise, roadway noise": "rumore di traffico", "Train": "treno", "Aircraft": "aereo", "Vacuum cleaner": "aspirapolvere",
    "Drill": "trapano", "Power tool": "utensile elettrico", "Chainsaw": "motosega", "Sawing": "segatura", "Sanding": "levigatura", "Filing (rasp)": "limatura", "Glass": "vetro", "Shatter": "vetri rotti",
    "Laughter": "risata", "Cough": "tosse", "Television": "televisione", "Radio": "radio", "Stomach rumble": "brontolio", "Heart sounds, heartbeat": "battito cardiaco", "Sound effect": "effetto sonoro",
    "Crackle": "crepitio", "Drip": "gocciolio", "Coin (dropping)": "moneta che cade", "Keys jangling": "chiavi che tintinnano", "Wood": "legno", "Chicken, rooster": "gallina", "Bird": "uccello", "Dog": "cane",
    "Insect": "insetto", "Cricket": "grillo", "Water": "acqua", "Boat, Water vehicle": "barca", "Printer": "stampante", "Jackhammer": "martello pneumatico", "Lawn mower": "tosaerba", "Hair dryer": "asciugacapelli",
    "Clock": "orologio", "Typewriter": "macchina da scrivere", "Finger snapping": "schiocco di dita", "Raindrop": "goccia di pioggia", "Crack": "schiocco", "Clickety-clack": "sferragliare di rotaie", "Camera": "macchina fotografica", "Single-lens reflex camera": "scatto di reflex", "Patter": "picchiettio", "Scissors": "forbici", "Whack, thwack": "colpo secco", "Boom": "boato", "Cupboard open or close": "anta di armadio", "Drawer open or close": "cassetto", "Basketball bounce": "rimbalzo di pallone", "Bouncing": "rimbalzo", "Slap, smack": "schiaffo", "Burst, pop": "scoppio", "Plop": "tonfo in acqua", "Chop": "colpo d'ascia", "Run": "corsa", "Pulse": "impulso", "Machine gun": "raffica", "Mouse": "topo", "Chirp, tweet": "cinguettio", "Chirp tone": "trillo", "Whistling": "fischiettio", "Steam whistle": "fischio a vapore", "Train whistle": "fischio del treno", "Dental drill, dentist's drill": "trapano da dentista", "Zing": "sibilo metallico", "Mosquito": "zanzara", "Vehicle horn, car horn, honking": "clacson", "Toot": "colpo di clacson", "Train horn": "tromba del treno", "Air horn, truck horn": "tromba di camion", "Police car (siren)": "sirena della polizia", "Ambulance (siren)": "sirena di ambulanza", "Fire engine, fire truck (siren)": "sirena dei pompieri", "Civil defense siren": "sirena d'allarme", "Emergency vehicle": "veicolo di soccorso", "Train wheels squealing": "stridio di ruote del treno", "Crunch": "scricchiolio", "Crushing": "schiacciamento", "Air brake": "freno ad aria", "Electric shaver, electric razor": "rasoio elettrico", "Electric toothbrush": "spazzolino elettrico", "Blender": "frullatore", "Light engine (high frequency)": "motore piccolo", "Fly, housefly": "mosca", "Bee, wasp, etc.": "ape o vespa", "Buzzer": "cicalino", "Microwave oven": "forno a microonde", "Pump (liquid)": "pompa", "Propeller, airscrew": "elica", "Didgeridoo": "didgeridoo", "Heavy engine (low frequency)": "motore grosso", "Medium engine (mid frequency)": "motore medio", "Bus": "autobus", "Car passing by": "auto che passa", "Race car, auto racing": "auto da corsa", "Rail transport": "treno in corsa", "Railroad car, train wagon": "vagone", "Subway, metro, underground": "metropolitana", "Aircraft engine": "motore d'aereo", "Jet engine": "motore a reazione", "Fixed-wing aircraft, airplane": "aeroplano", "Helicopter": "elicottero", "Thunder": "tuono", "Thunderstorm": "temporale", "Motorboat, speedboat": "motoscafo", "Skateboard": "skateboard", "Ship": "nave", "Rustling leaves": "foglie mosse", "Pink noise": "rumore rosa", "Environmental noise": "rumore d'ambiente", "Rain on surface": "pioggia battente", "Whoosh, swoosh, swish": "soffio rapido", "Spray": "spruzzo", "Sizzle": "sfrigolio", "Frying (food)": "frittura", "Waterfall": "cascata", "Stream": "ruscello", "Waves, surf": "onde", "Ocean": "mare", "Water tap, faucet": "rubinetto", "Breathing": "respiro", "Crumpling, crinkling": "carta stropicciata", "Steam": "vapore", "Tearing": "strappo", "Toilet flush": "sciacquone", "Pour": "versamento", "Gush": "getto d'acqua", "Dishes, pots, and pans": "stoviglie", "Cutlery, silverware": "posate", "Rattle (instrument)": "sonaglio", "Maraca": "maracas", "Smash, crash": "schianto", "Breaking": "rottura", "Jingle bell": "sonaglino", "Wind chime": "campanelle a vento", "Cowbell": "campanaccio" };

  // ---------- strumenti numerici ----------
  var fftRev = null, fftCos = null, fftSin = null, HANN = null, MEL = null;
  function init() {
    if (HANN) return;
    var n = NFFT, bits = 9, i, j, r;
    fftRev = new Uint16Array(n);
    for (i = 0; i < n; i++) { r = 0; for (j = 0; j < bits; j++) if (i & (1 << j)) r |= 1 << (bits - 1 - j); fftRev[i] = r; }
    fftCos = new Float64Array(n / 2); fftSin = new Float64Array(n / 2);
    for (i = 0; i < n / 2; i++) { fftCos[i] = Math.cos(2 * Math.PI * i / n); fftSin[i] = Math.sin(2 * Math.PI * i / n); }
    HANN = new Float64Array(WIN);
    for (i = 0; i < WIN; i++) HANN[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / WIN); // finestra periodica, come nel modello
    // Banco di filtri mel (scala HTK, 64 bande fra 125 e 7500 Hz, primo bin escluso), come tf.signal.linear_to_mel_weight_matrix
    var hz2mel = function (f) { return 1127 * Math.log(1 + f / 700); }, lo = hz2mel(125), hi = hz2mel(7500), edges = [], m, k;
    for (m = 0; m < NMEL + 2; m++) edges.push(lo + (hi - lo) * m / (NMEL + 1));
    MEL = [];
    for (m = 0; m < NMEL; m++) {
      var start = -1, w = [];
      for (k = 1; k < NBIN; k++) {
        var mb = hz2mel(k * (SR / 2) / (NBIN - 1)), v = Math.min((mb - edges[m]) / (edges[m + 1] - edges[m]), (edges[m + 2] - mb) / (edges[m + 2] - edges[m + 1]));
        if (v > 0) { if (start < 0) start = k; w[k - start] = v; }
      }
      for (k = 0; k < w.length; k++) if (w[k] === undefined) w[k] = 0;
      MEL.push({ start: Math.max(0, start), w: new Float64Array(w) });
    }
  }
  function fft(re, im) {
    var n = NFFT, i, j, len, half, step, k, tr, ti, a, b, c, s;
    for (i = 0; i < n; i++) { j = fftRev[i]; if (j > i) { tr = re[i]; re[i] = re[j]; re[j] = tr; } }
    for (len = 2; len <= n; len <<= 1) {
      half = len >> 1; step = n / len;
      for (i = 0; i < n; i += len) for (k = 0; k < half; k++) {
        c = fftCos[k * step]; s = -fftSin[k * step]; a = i + k; b = a + half;
        tr = re[b] * c - im[b] * s; ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
  // Spettro log-mel: un vettore di 64 valori ogni 10 ms.
  function logmel(x) {
    init();
    var n = x.length < WIN ? 0 : 1 + Math.floor((x.length - WIN) / HOP), out = new Float32Array(n * NMEL);
    var re = new Float64Array(NFFT), im = new Float64Array(NFFT), mag = new Float64Array(NBIN), f, i, m, j, s, o, B;
    for (f = 0; f < n; f++) {
      o = f * HOP;
      for (i = 0; i < WIN; i++) re[i] = x[o + i] * HANN[i];
      for (i = WIN; i < NFFT; i++) re[i] = 0;
      for (i = 0; i < NFFT; i++) im[i] = 0;
      fft(re, im);
      for (i = 0; i < NBIN; i++) mag[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
      for (m = 0; m < NMEL; m++) { B = MEL[m]; s = 0; for (j = 0; j < B.w.length; j++) s += mag[B.start + j] * B.w[j]; out[f * NMEL + m] = Math.log(s + 0.001); }
    }
    return { data: out, frames: n };
  }
  // Porta il segnale a 16 kHz: filtro passa-basso (sinc con finestra di Blackman) e ricampionamento lineare.
  function a16k(x, fs) {
    if (fs === SR) return x;
    var ratio = fs / SR, fc = 7600 / fs, M = Math.max(16, Math.round(24 * ratio)), taps = 2 * M + 1, h = new Float64Array(taps), i, k, sum = 0;
    for (i = 0; i < taps; i++) { var t = i - M, sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t); h[i] = sinc * (0.42 - 0.5 * Math.cos(2 * Math.PI * i / (taps - 1)) + 0.08 * Math.cos(4 * Math.PI * i / (taps - 1))); sum += h[i]; }
    for (i = 0; i < taps; i++) h[i] /= sum;
    var n = Math.floor(x.length / ratio), out = new Float32Array(n), N = x.length;
    var fir = function (c) { var a = 0, lo = Math.max(0, c - M), hi = Math.min(N - 1, c + M), q; for (q = lo; q <= hi; q++) a += x[q] * h[q - c + M]; return a; };
    if (ratio === Math.floor(ratio)) { for (i = 0; i < n; i++) out[i] = fir(i * ratio); return out; }
    for (i = 0; i < n; i++) { var p = i * ratio, c0 = Math.floor(p), fr = p - c0; out[i] = c0 + 1 < N ? fir(c0) * (1 - fr) + fir(c0 + 1) * fr : fir(c0); }
    return out;
  }

  // ---------- la rete ----------
  var NET = null;
  function carica(buf) {
    var dv = new DataView(buf), H = dv.getUint32(0, true), bytes = new Uint8Array(buf, 4, H), txt = "", i;
    if (typeof TextDecoder !== "undefined") txt = new TextDecoder("utf-8").decode(bytes); else for (i = 0; i < H; i++) txt += String.fromCharCode(bytes[i]);
    var head = JSON.parse(txt), base = 4 + H;
    if (head.v !== 1 || !head.layers || head.classi.length !== 521) throw new Error("file dei pesi non riconosciuto");
    var f32 = function (off, n) { return new Float32Array(buf.slice(base + off, base + off + n * 4)); };
    var layers = head.layers.map(function (d) {
      var w;
      if (d.q) { // pesi a 8 bit: valore = intero x scala del canale di uscita (l'ultimo indice di ogni disposizione)
        var q = new Int8Array(buf, base + d.w[0], d.w[1]), sc = f32(d.sc[0], d.sc[1]), k; w = new Float32Array(q.length);
        for (k = 0; k < q.length; k++) w[k] = q[k] * sc[k % d.cout];
      } else w = f32(d.w[0], d.w[1]);
      return { k: d.k, cin: d.cin, cout: d.cout, s: d.s || 1, w: w, b: f32(d.b[0], d.b[1]) };
    });
    // dimensioni delle mappe strato per strato e memoria di lavoro, allocate una volta
    var Hh = PATCH, Ww = NMEL;
    layers.forEach(function (L) {
      if (L.k === "conv3" || (L.k === "dw" && L.s === 2)) { Hh = Hh / 2; Ww = Ww / 2; }
      if (L.k !== "fc") { L.H = Hh; L.W = Ww; L.out = new Float32Array(Hh * Ww * L.cout); }
    });
    var idx = {}; head.classi.forEach(function (n, j) { idx[n] = j; });
    var W = new Float32Array(521 * TIPI.length), gen = new Uint8Array(521), nome;
    for (nome in MAPPA) { if (idx[nome] === undefined) continue; for (var t in MAPPA[nome]) W[idx[nome] * TIPI.length + TIPI.indexOf(t)] = MAPPA[nome][t]; }
    GENERICHE.forEach(function (n) { if (idx[n] !== undefined) gen[idx[n]] = 1; });
    var ctx = {}; for (var c in CONTESTO) ctx[c] = CONTESTO[c].map(function (n) { return idx[n]; }).filter(function (v) { return v !== undefined; });
    var guasti = null;
    if (head.guasti) guasti = { classi: head.guasti.classi, w: f32(head.guasti.w[0], head.guasti.w[1]), b: f32(head.guasti.b[0], head.guasti.b[1]), info: head.guasti.info || "" };
    var novita = null, hn = head.novita;
    if (hn) novita = { d: hn.d, k: hn.k, n: hn.n, P: f32(hn.P[0], hn.P[1]), c: f32(hn.c[0], hn.c[1]), R: f32(hn.R[0], hn.R[1]), soglie: hn.soglie, info: hn.info || "" };
    var testa = null;
    if (head.testa) testa = { classi: head.testa.classi, w: f32(head.testa.w[0], head.testa.w[1]), b: f32(head.testa.b[0], head.testa.b[1]), info: head.testa.info || "" };
    NET = { layers: layers, classi: head.classi, W: W, gen: gen, ctx: ctx, emb: new Float32Array(1024), embv: new Float32Array(1024), testa: testa, guasti: guasti, novita: novita, sha: head.sha256_tflite };
    return NET.classi.length;
  }
  function relu(a) { for (var i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0; }
  // Una finestra di 0,96 s (96 x 64 valori log-mel) -> 521 punteggi fra 0 e 1.
  function forward(patch, out521) {
    var Ls = NET.layers, inp = patch, H = PATCH, W = NMEL, li, L, o, y, x, ky, kx, iy, ix, c, v, ww, ii, C, P, p, ci, co, w, b, out, pad, Ho, Wo, i0;
    for (li = 0; li < Ls.length; li++) {
      L = Ls[li]; w = L.w; b = L.b; out = L.out; C = L.cout;
      if (L.k === "conv3") { // 3x3, passo 2, bordo "same": riempimento solo in basso e a destra
        Ho = L.H; Wo = L.W;
        for (y = 0; y < Ho; y++) for (x = 0; x < Wo; x++) {
          o = (y * Wo + x) * C; for (c = 0; c < C; c++) out[o + c] = b[c];
          for (ky = 0; ky < 3; ky++) { iy = 2 * y + ky; if (iy >= H) continue; for (kx = 0; kx < 3; kx++) { ix = 2 * x + kx; if (ix >= W) continue; v = inp[iy * W + ix]; ww = (ky * 3 + kx) * C; for (c = 0; c < C; c++) out[o + c] += v * w[ww + c]; } }
        }
        H = Ho; W = Wo;
      } else if (L.k === "dw") { // 3x3 canale per canale
        Ho = L.H; Wo = L.W; pad = L.s === 1 ? 1 : 0;
        for (y = 0; y < Ho; y++) for (x = 0; x < Wo; x++) {
          o = (y * Wo + x) * C; for (c = 0; c < C; c++) out[o + c] = b[c];
          for (ky = 0; ky < 3; ky++) { iy = y * L.s + ky - pad; if (iy < 0 || iy >= H) continue; for (kx = 0; kx < 3; kx++) { ix = x * L.s + kx - pad; if (ix < 0 || ix >= W) continue; ii = (iy * W + ix) * C; ww = (ky * 3 + kx) * C; for (c = 0; c < C; c++) out[o + c] += inp[ii + c] * w[ww + c]; } }
        }
        H = Ho; W = Wo;
      } else if (L.k === "pw") { // 1x1: qui sta quasi tutto il calcolo. Gli ingressi a zero (molti, dopo la ReLU) si saltano.
        P = H * W; var Cin = L.cin;
        for (p = 0; p < P; p++) {
          o = p * C; i0 = p * Cin; for (co = 0; co < C; co++) out[o + co] = b[co];
          for (ci = 0; ci < Cin; ci++) { v = inp[i0 + ci]; if (v === 0) continue; ww = ci * C; for (co = 0; co < C; co++) out[o + co] += v * w[ww + co]; }
        }
      } else { // media sullo spazio, strato finale e sigmoide
        var emb = NET.emb; P = H * W; var Cn = L.cin;
        for (c = 0; c < Cn; c++) emb[c] = 0;
        for (p = 0; p < P; p++) for (c = 0; c < Cn; c++) emb[c] += inp[p * Cn + c];
        for (co = 0; co < C; co++) out521[co] = b[co];
        for (ci = 0; ci < Cn; ci++) { v = emb[ci] / P; NET.embv[ci] = v; if (v === 0) continue; ww = ci * C; for (co = 0; co < C; co++) out521[co] += v * w[ww + co]; }
        for (co = 0; co < C; co++) out521[co] = 1 / (1 + Math.exp(-out521[co]));
        return out521;
      }
      relu(out); inp = out;
    }
    return out521;
  }
  // Punteggi su tutta la registrazione: media e massimo fra le finestre. opts.maxFinestre limita il tempo di calcolo.
  function punteggi(x16, opts) {
    if (!NET) throw new Error("modello non caricato");
    opts = opts || {};
    var lm = logmel(x16), F = lm.frames, data = lm.data, i, k;
    if (F < PATCH) { // registrazione più corta di una finestra: si ripete l'ultimo istante
      var pad = new Float32Array(PATCH * NMEL); pad.fill(Math.log(0.001)); if (F > 0) { pad.set(data); for (i = F; i < PATCH; i++) pad.set(data.subarray((F - 1) * NMEL, F * NMEL), i * NMEL); }
      data = pad; F = PATCH;
    }
    var starts = [], passo = opts.passo || 48, max = opts.maxFinestre || 0;
    for (i = 0; i + PATCH <= F; i += passo) starts.push(i);
    if (max && starts.length > max) { var sel = []; for (i = 0; i < max; i++) sel.push(starts[Math.round(i * (starts.length - 1) / (max - 1))]); starts = sel; }
    // Ordine "a salti" (inizio, metà, quarti...): se il telefono è lento e il tempo finisce, le finestre ascoltate coprono comunque tutta la registrazione.
    var ordine = [], visto = {}, passoO;
    for (passoO = starts.length; passoO >= 1; passoO = Math.floor(passoO / 2)) { for (i = 0; i < starts.length; i += passoO) if (!visto[i]) { visto[i] = 1; ordine.push(i); } if (passoO === 1) break; }
    var media = new Float32Array(521), massimo = new Float32Array(521), sc = new Float32Array(521), fatte = 0, t0 = Date.now(), limite = opts.tempoMax || 0;
    var impronte = new Array(starts.length); // una per finestra ascoltata, in ordine di tempo: servono alla testa addestrata
    for (i = 0; i < ordine.length; i++) {
      var st = starts[ordine[i]];
      forward(data.subarray(st * NMEL, (st + PATCH) * NMEL), sc); fatte++; impronte[ordine[i]] = new Float32Array(NET.embv);
      for (k = 0; k < 521; k++) { media[k] += sc[k]; if (sc[k] > massimo[k]) massimo[k] = sc[k]; }
      if (opts.onProgress) opts.onProgress((i + 1) / ordine.length);
      if (limite && fatte >= 4 && Date.now() - t0 > limite) break;
    }
    for (k = 0; k < 521; k++) media[k] /= fatte;
    return { media: media, massimo: massimo, finestre: fatte, previste: starts.length, impronte: impronte.filter(function (e) { return !!e; }) };
  }
  // Dai 521 punteggi ai tipi di rumore dell'app e al contesto.
  function interpreta(media, massimo) {
    var nT = TIPI.length, s = new Float32Array(521), T = new Float64Array(nT), k, t, a;
    for (k = 0; k < 521; k++) s[k] = ALPHA * media[k] + (1 - ALPHA) * massimo[k];
    for (t = 0; t < nT; t++) T[t] = 1;
    for (k = 0; k < 521; k++) { var sk = NET.gen[k] ? s[k] * PESO_GENERICHE : s[k]; if (sk < 1e-4) continue; for (t = 0; t < nT; t++) { a = NET.W[k * nT + t]; if (a) T[t] *= 1 - Math.min(0.999, sk * a); } }
    var tipi = {}, best = 0, massa = 0, tot = 0;
    for (t = 0; t < nT; t++) { T[t] = 1 - T[t]; tot += T[t]; if (T[t] > massa) { massa = T[t]; best = t; } }
    for (t = 0; t < nT; t++) tipi[TIPI[t]] = Math.round(T[t] * 1000) / 1000;
    var ord = []; for (k = 0; k < 521; k++) if (s[k] >= 0.08) ord.push(k);
    ord.sort(function (p, q) { return s[q] - s[p]; });
    var classi = ord.slice(0, 6).map(function (j) { return { nome: NET.classi[j], it: IT[NET.classi[j]] || NET.classi[j], p: Math.round(s[j] * 100) / 100, tipo: !!MAPPA[NET.classi[j]] }; });
    // per ogni tipo, le classi che lo sostengono di più (servono a spiegare la scelta)
    var sostegno = {};
    for (t = 0; t < nT; t++) {
      var lista = [];
      for (k = 0; k < 521; k++) { a = NET.W[k * nT + t]; if (!a) continue; var cv = (NET.gen[k] ? s[k] * PESO_GENERICHE : s[k]) * a; if (cv >= 0.03) lista.push({ k: k, c: cv }); }
      lista.sort(function (p, q) { return q.c - p.c; });
      sostegno[TIPI[t]] = lista.slice(0, 3).map(function (o) { return { nome: NET.classi[o.k], it: IT[NET.classi[o.k]] || NET.classi[o.k], p: Math.round(s[o.k] * 100) / 100 }; });
    }
    var contesto = {}; for (var c in NET.ctx) { var m = 0; NET.ctx[c].forEach(function (j) { var val = c === "silenzio" ? media[j] : s[j]; if (val > m) m = val; }); contesto[c] = Math.round(m * 100) / 100; }
    return { tipi: tipi, massa: Math.round(massa * 1000) / 1000, suggerito: massa >= SOGLIA ? TIPI[best] : null, sicuro: massa >= SOGLIA, classi: classi, sostegno: sostegno, contesto: contesto };
  }
  // Testa addestrata: per ogni tratto di 9 finestre consecutive (circa 5 secondi, come gli esempi su cui ha imparato) prende media e massimo
  // delle impronte e calcola le probabilità dei tipi. Se la registrazione è più lunga fa la MEDIA fra i tratti: nelle prove su registrazioni
  // di 15 secondi è il modo che sbaglia meno, perché un tipo deve sentirsi per buona parte della registrazione e non in un tratto solo
  // (con il massimo, sul solo rumore di motore proponeva un tipo una volta su due; con la media una su sei).
  var TRATTO = 9, PASSO_TRATTO = 4;
  function testa(impronte) {
    var H = NET && NET.testa; if (!H || !impronte.length) return null;
    var K = H.classi.length, D = 1024, n = impronte.length, feat = new Float32Array(2 * D), z = new Float64Array(K), somma = new Float64Array(K), best = new Float64Array(K), tratti = 0, s, i, j, k;
    var inizi = []; if (n <= TRATTO) inizi.push(0); else { for (s = 0; s + TRATTO <= n; s += PASSO_TRATTO) inizi.push(s); if (inizi[inizi.length - 1] !== n - TRATTO) inizi.push(n - TRATTO); }
    inizi.forEach(function (a) {
      var b = Math.min(n, a + TRATTO), m = b - a;
      for (j = 0; j < D; j++) { feat[j] = 0; feat[D + j] = -Infinity; }
      for (i = a; i < b; i++) { var e = impronte[i]; for (j = 0; j < D; j++) { feat[j] += e[j]; if (e[j] > feat[D + j]) feat[D + j] = e[j]; } }
      for (j = 0; j < D; j++) feat[j] /= m;
      for (k = 0; k < K; k++) z[k] = H.b[k];
      for (j = 0; j < 2 * D; j++) { var v = feat[j]; if (v === 0) continue; var o = j * K; for (k = 0; k < K; k++) z[k] += v * H.w[o + k]; }
      var mx = -Infinity, tot = 0; for (k = 0; k < K; k++) if (z[k] > mx) mx = z[k];
      for (k = 0; k < K; k++) { z[k] = Math.exp(z[k] - mx); tot += z[k]; }
      for (k = 0; k < K; k++) { var p = z[k] / tot; somma[k] += p; if (p > best[k]) best[k] = p; }
      tratti++;
    });
    var out = { prob: {}, picco: {}, tratti: tratti };
    for (k = 0; k < K; k++) { out.prob[H.classi[k]] = Math.round(somma[k] / tratti * 1000) / 1000; out.picco[H.classi[k]] = Math.round(best[k] * 1000) / 1000; }
    return out;
  }
  // Livello: prima del classificatore addestrato ogni registrazione viene portata allo stesso livello "utile", così il giudizio non dipende da
  // quanto forte ha registrato il telefono (senza questo, la stessa registrazione 3 dB più piano poteva cambiare tipo). Livello utile = valore
  // efficace sopra 125 Hz, perché YAMNet sotto non vede niente e in abitacolo lì c'è quasi tutta l'energia. Si amplifica o si attenua fino a
  // -28 dBFS (il centro dei livelli visti in addestramento), al massimo di 40 dB e senza tagliare più di un campione su mille.
  var HP_B = [0.9658852897440703, -1.9317705794881406, 0.9658852897440703], HP_A = [1, -1.9306064272196681, 0.9329347317566122]; // Butterworth passa-alto, 2° ordine, 125 Hz a 16 kHz
  var BERSAGLIO_DB = -28, GUADAGNO_MAX_DB = 40, QUOTA_TAGLIO = 0.999, DEBOLE_DB = -60;
  function normalizza(x16) {
    var n = x16.length, i, x1 = 0, x2 = 0, y1 = 0, y2 = 0, e = 0;
    for (i = 0; i < n; i++) { var x0 = x16[i], y0 = HP_B[0] * x0 + HP_B[1] * x1 + HP_B[2] * x2 - HP_A[1] * y1 - HP_A[2] * y2; x2 = x1; x1 = x0; y2 = y1; y1 = y0; e += y0 * y0; }
    var L = n ? 10 * Math.log10(e / n + 1e-20) : -200, g = Math.min(BERSAGLIO_DB - L, GUADAGNO_MAX_DB);
    if (n) { var a = new Float32Array(n); for (i = 0; i < n; i++) a[i] = Math.abs(x16[i]); a.sort(); var q = a[Math.min(n - 1, Math.floor(QUOTA_TAGLIO * n))]; if (q > 0) g = Math.min(g, 20 * Math.log10(0.99 / q)); }
    var k = Math.pow(10, g / 20), out = new Float32Array(n); for (i = 0; i < n; i++) { var v = x16[i] * k; out[i] = v > 1 ? 1 : v < -1 ? -1 : v; }
    return { x: out, guadagno_db: g, livello_db: L };
  }
  // Testa dei guasti (versione 1.3): addestrata su pezzi di 1,5 s, cioè 2 finestre. Per una registrazione più lunga calcola i punteggi
  // su ogni coppia di finestre vicine (media e massimo delle due impronte) e ne fa la media. Restituisce i punteggi grezzi (logit) delle
  // 9 classi, nell'ordine di NET.guasti.classi: le probabilità le calcola kb.js, solo dentro la situazione indicata da chi usa l'app.
  function guastiDa(impronte) {
    var G = NET && NET.guasti; if (!G || !impronte.length) return null;
    var K = G.classi.length, D = 1024, n = impronte.length, feat = new Float32Array(2 * D), somma = new Float64Array(K), coppie = 0, i, j, k;
    var ultima = Math.max(1, n - 1);
    for (i = 0; i < ultima; i++) {
      var a = impronte[i], b = impronte[Math.min(i + 1, n - 1)];
      for (j = 0; j < D; j++) { feat[j] = (a[j] + b[j]) / 2; feat[D + j] = a[j] > b[j] ? a[j] : b[j]; }
      for (k = 0; k < K; k++) {
        var z = G.b[k];
        for (j = 0; j < 2 * D; j++) z += feat[j] * G.w[j * K + k];
        somma[k] += z;
      }
      coppie++;
    }
    var out = {}; for (k = 0; k < K; k++) out[G.classi[k]] = Math.round(somma[k] / coppie * 10000) / 10000;
    return { logit: out, coppie: coppie };
  }
  // Rilevatore "non è un guasto che conosco" (versione 1.4): per ogni coppia di finestre vicine (stesse caratteristiche della testa dei guasti)
  // proietta in 32 dimensioni e misura la distanza media dai 5 esempi di addestramento più vicini; il punteggio è la mediana fra le coppie.
  // Più è alto, meno il suono somiglia alle registrazioni di guasti che il modello conosce. Le soglie stanno in kb.js (GUASTI.NOVITA).
  function novitaDa(impronte) {
    var V = NET && NET.novita; if (!V || !impronte.length) return null;
    var D = 1024, d = V.d, n = impronte.length, feat = new Float32Array(2 * D), z = new Float64Array(d), dist = new Float64Array(V.n), punti = [], i, j, k, r;
    var ultima = Math.max(1, n - 1);
    for (i = 0; i < ultima; i++) {
      var a = impronte[i], b = impronte[Math.min(i + 1, n - 1)];
      for (j = 0; j < D; j++) { feat[j] = (a[j] + b[j]) / 2; feat[D + j] = a[j] > b[j] ? a[j] : b[j]; }
      for (k = 0; k < d; k++) z[k] = V.c[k];
      for (j = 0; j < 2 * D; j++) { var x = feat[j], o = j * d; if (x !== 0) for (k = 0; k < d; k++) z[k] += x * V.P[o + k]; }
      for (r = 0; r < V.n; r++) { var s2 = 0, q = r * d; for (k = 0; k < d; k++) { var t = z[k] - V.R[q + k]; s2 += t * t; } dist[r] = Math.sqrt(s2); }
      var near = Array.prototype.slice.call(dist).sort(function (u, v) { return u - v; }), m = 0;
      for (k = 0; k < V.k; k++) m += near[k];
      punti.push(m / V.k);
    }
    punti.sort(function (u, v) { return u - v; });
    var h = punti.length >> 1, med = punti.length % 2 ? punti[h] : (punti[h - 1] + punti[h]) / 2;
    return { punteggio: Math.round(med * 1000) / 1000, coppie: punti.length };
  }
  // Tutto insieme: campioni a qualunque frequenza -> che cosa ci sente il modello.
  function ascolta(x, fs, opts) {
    var t0 = Date.now(), x16 = a16k(x, fs), nz = null;
    if (NET && NET.testa) { nz = normalizza(x16); x16 = nz.x; } // senza la testa (file dei pesi vecchio) resta tutto come nella 1.1
    var p = punteggi(x16, opts), r = interpreta(p.media, p.massimo), h = testa(p.impronte);
    // Dalla 1.5 il tipo di rumore viene da EfficientAT (eat.js), se è caricato e l'audio è a 32 kHz: stesso guadagno di livello,
    // stessa testa a 10 classi, riconoscimento migliore sopra un rumore di motore (README, versione 1.5). YAMNet resta per tutto il resto.
    var E = opts && opts.eat;
    if (h && nz && E && E.pronto() && fs === 32000) {
      try {
        var k = Math.pow(10, nz.guadagno_db / 20), x32 = new Float32Array(x.length);
        for (var q0 = 0; q0 < x.length; q0++) { var v0 = x[q0] * k; x32[q0] = v0 > 1 ? 1 : v0 < -1 ? -1 : v0; }
        var he = E.testa(E.impronte(x32, { maxFinestre: (opts && opts.maxFinestreEat) || 16, tempoMax: (opts && opts.tempoMaxEat) || 6000 }));
        if (he) { r.tipi_yamnet = h.prob; h = { prob: he.prob, tratti: h.tratti, picco: h.picco }; r.base_tipo = E.nome(); r.finestre_eat = he.finestre; }
      } catch (e) { r.errore_eat = String(e && e.message || e); }
    }
    if (h) { // i tipi vengono dalla testa addestrata (probabilità, media fra i tratti); la traduzione a mano resta disponibile come tipi_mappa
      r.tipi_mappa = r.tipi; r.tipi = {}; TIPI.forEach(function (t) { r.tipi[t] = h.prob[t] || 0; });
      r.altro = h.prob.altro || 0; r.addestrato = true; r.tratti = h.tratti; r.picco = h.picco;
      var bt = null; TIPI.forEach(function (t) { if (t !== "rombo" && (bt === null || r.tipi[t] > r.tipi[bt])) bt = t; });
      r.massa = r.tipi[bt]; r.suggerito = r.massa >= 0.4 ? bt : null; r.sicuro = r.massa >= 0.4;
      r.livello_db = Math.round(nz.livello_db * 10) / 10; r.guadagno_db = Math.round(nz.guadagno_db * 10) / 10; r.debole = nz.livello_db < DEBOLE_DB;
    }
    var gu = guastiDa(p.impronte); if (gu) { r.guasti = gu.logit; r.guasti_coppie = gu.coppie; }
    var nv = novitaDa(p.impronte); if (nv) r.novita = nv.punteggio;
    if (p.impronte.length) { // impronta dell'intera registrazione (1.5): media e massimo delle finestre, per l'archivio degli esempi
      var D = p.impronte[0].length, imp = new Float32Array(2 * D), q, j;
      for (j = 0; j < D; j++) imp[D + j] = -Infinity;
      for (q = 0; q < p.impronte.length; q++) for (j = 0; j < D; j++) { var v = p.impronte[q][j]; imp[j] += v / p.impronte.length; if (v > imp[D + j]) imp[D + j] = v; }
      r.impronta = imp;
    }
    r.finestre = p.finestre; r.ms = Date.now() - t0; return r;
  }

  var api = { TIPI: TIPI, MAPPA: MAPPA, GENERICHE: GENERICHE, CONTESTO: CONTESTO, SOGLIA: SOGLIA, carica: carica, pronto: function () { return !!NET; }, classi: function () { return NET ? NET.classi : []; },
    logmel: logmel, a16k: a16k, normalizza: normalizza, punteggi: punteggi, interpreta: interpreta, testa: testa, guastiDa: guastiDa, novitaDa: novitaDa, ascolta: ascolta, haGuasti: function () { return !!(NET && NET.guasti); }, haNovita: function () { return !!(NET && NET.novita); }, haTesta: function () { return !!(NET && NET.testa); }, versione: "YAMNet · AudioSet · 521 classi" };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.Yamnet = api;
})(typeof self !== "undefined" ? self : this);
