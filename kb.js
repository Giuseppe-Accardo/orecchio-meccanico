/* Orecchio meccanico: base di conoscenza (auto e moto) e motore di inferenza.
   Puro JavaScript, senza DOM e senza rete: gira nel telefono e nei test in Node.

   Metodo: classificatore bayesiano ingenuo su prove discrete.
   - Ogni causa ha una probabilità a priori (quanto è comune) e, per ogni prova, la probabilità di osservarla.
   - Prove: tipo di suono, zona, e una quindicina di condizioni sì/no (sterzando, frenando, con la velocità...).
   - A posteriori: P(causa | prove) proporzionale a priori x prodotto delle verosimiglianze, smorzato (TAU)
     perché le prove non sono indipendenti e il prodotto puro sarebbe troppo sicuro di sé.
   - Una pseudo-causa "Altro" con verosimiglianze piatte raccoglie i casi che la base non conosce.
   - La domanda successiva è quella con il maggior guadagno informativo atteso (riduzione di entropia). */
(function (root) {
  "use strict";

  var TAU = 0.8, FLOOR_T = 0.6, FLOOR_Z = 0.7, ALTRO_PRIOR = 0.1;

  var TIPI = [
    { id: "tic", n: "Ticchettio o click" }, { id: "colpo", n: "Colpo sordo, toc" }, { id: "battito", n: "Battito metallico" },
    { id: "cigolio", n: "Cigolio o scricchiolio" }, { id: "fischio", n: "Fischio o sibilo" }, { id: "stridio", n: "Stridio, ferro su ferro" },
    { id: "ronzio", n: "Ronzio o ululato" }, { id: "rombo", n: "Rombo o rotolamento" }, { id: "fruscio", n: "Fruscio o soffio" },
    { id: "sferra", n: "Sferragliamento" }, { id: "vibra", n: "Vibrazione" }
  ];
  var ZONE = [
    { id: "ant", n: "Davanti" }, { id: "post", n: "Dietro" }, { id: "motore", n: "Motore" }, { id: "sotto", n: "Sotto" },
    { id: "ruota", n: "Una ruota" }, { id: "abitacolo", n: "Abitacolo o volante", nm: "Manubrio o cruscotto" }, { id: "trasm", n: "Catena o trasmissione", v: "ms" }
  ];
  var VEICOLI = [
    { id: "a", n: "Auto benzina o diesel" }, { id: "i", n: "Auto ibrida" }, { id: "e", n: "Auto elettrica" }, { id: "m", n: "Moto" }, { id: "s", n: "Scooter" }
  ];

  // Condizioni sì/no. d = probabilità di "sì" per una causa che non la cita. v = veicoli a cui si applica (assente = tutti).
  var FEAT = {
    sterzo: { d: 0.06, chip: "Sterzando", q: "Compare quando giri lo sterzo?", qm: "Compare quando giri il manubrio?", come: "Prova da fermo o a passo d'uomo.", si: "lo fa sterzando", no: "non dipende dallo sterzo" },
    sterzo_fermo: { d: 0.05, v: "aie", dopo: "sterzo", q: "Lo fa anche sterzando a veicolo fermo?", come: "In piano, con l'auto ferma.", si: "lo fa anche sterzando da fermo", no: "sterzando da fermo non lo fa" },
    frenata: { d: 0.07, chip: "Frenando", q: "Compare o cambia quando freni?", si: "lo fa frenando", no: "non dipende dai freni" },
    buche: { d: 0.1, chip: "Su buche e dossi", q: "Lo fa su buche, dossi o strada sconnessa?", si: "lo fa su buche e sconnesso", no: "su buche e dossi non lo fa" },
    accel: { d: 0.12, chip: "Accelerando", q: "Compare o aumenta quando acceleri?", si: "aumenta accelerando", no: "non cambia accelerando" },
    rilascio: { d: 0.08, chip: "Rilasciando il gas", q: "Compare quando rilasci il gas o rallenti senza frenare?", si: "lo fa in rilascio", no: "in rilascio non lo fa" },
    curva: { d: 0.08, chip: "In curva", q: "In curva cambia, più forte da un lato che dall'altro?", come: "Su strada libera, a velocità costante, sterza dolcemente a destra e a sinistra.", si: "cambia in curva", no: "in curva non cambia" },
    velocita: { d: 0.22, chip: "Cresce con la velocità", q: "Il ritmo o il tono cambiano con la velocità del veicolo?", si: "segue la velocità del veicolo", no: "non cambia con la velocità" },
    giri: { d: 0.14, v: "aims", chip: "Segue i giri del motore", q: "Cambia con i giri del motore, anche da fermo in folle?", come: "Da fermo, in folle, dai un po' di gas.", si: "segue i giri del motore", no: "non segue i giri del motore" },
    fermo: { d: 0.25, chip: "Anche da fermo", q: "Lo fa anche a veicolo fermo?", come: "Con il motore acceso o l'auto pronta a partire.", si: "lo fa anche a veicolo fermo", no: "a veicolo fermo non lo fa" },
    freddo: { d: 0.15, chip: "Più forte a freddo", q: "È più forte a freddo e cala quando si scalda?", si: "è più forte a freddo", no: "non dipende dalla temperatura" },
    avvio: { d: 0.03, chip: "Solo all'accensione", q: "Lo fa solo all'accensione o allo spegnimento, per pochi secondi?", si: "lo fa solo all'accensione o allo spegnimento", no: "non è legato all'accensione" },
    ricarica: { d: 0.02, v: "e", chip: "In ricarica", q: "Lo fa mentre l'auto è in carica?", come: "Alla colonnina o alla presa di casa.", si: "lo fa in ricarica", no: "in ricarica non lo fa" },
    lento: { d: 0.1, v: "e", q: "Si sente solo a passo d'uomo e sparisce sopra i 20-30 km/h?", come: "Ascolta con il finestrino aperto partendo piano.", si: "si sente solo a bassa velocità", no: "non sparisce andando più veloce" },
    stazionamento: { d: 0.03, v: "aie", q: "Lo fa mettendo o togliendo il freno di stazionamento (o la P)?", si: "lo fa col freno di stazionamento", no: "non dipende dal freno di stazionamento" },
    frizione: { d: 0.04, v: "aim", q: "Cambia premendo o rilasciando la frizione?", come: "A motore acceso, in folle.", si: "cambia con la frizione", no: "non cambia con la frizione" },
    partenza: { d: 0.08, chip: "Partendo da fermo", q: "Lo fa partendo da fermo o passando da accelerare a rallentare?", si: "lo fa in partenza o nei cambi di carico", no: "in partenza non lo fa" },
    clima: { d: 0.03, v: "aie", q: "Cambia accendendo il climatizzatore o variando la ventola?", si: "cambia con clima o ventola", no: "non cambia con clima e ventola" },
    mani: { d: 0.15, q: "Lo senti anche come colpi o vibrazione nel volante o nel pedale?", qm: "Lo senti anche come colpi o vibrazione nel manubrio o nelle pedane?", si: "si sente anche nelle mani o nei piedi", no: "è solo rumore, senza vibrazioni" },
    nuovo: { d: 0.75, q: "È un rumore nuovo o peggiorato col tempo, che prima non c'era?", si: "è nuovo o peggiorato", no: "c'è sempre stato, uguale" },
    a_regolare: { d: 0.35, auto: true, si: "ha un ritmo regolare", no: "non ha un ritmo regolare" }
  };

  // Cause. v = veicoli (a termica, e elettrica, m moto, s scooter; l'ibrida vale a + e). p = quanto è comune (peso relativo).
  // g = gravità, u = urgenza (t tranquillo, p presto, f fermati). t = tipi di suono tipici (pesi), z = zone tipiche, f = P(sì) per le condizioni.
  var CAUSE = [];
  function C(id, n, v, p, g, u, t, z, f, ver) { CAUSE.push({ id: id, n: n, v: v, p: p, g: g, u: u, t: t, z: z, f: f, ver: ver }); }

  // --- sterzo ---
  C("spiralato", "Contatto spiralato o devioluci dietro il volante", "ae", 2, "media", "p",
    { tic: 9, cigolio: 4, fruscio: 4 }, { abitacolo: 9, ant: 1 },
    { sterzo: 0.97, sterzo_fermo: 0.92, fermo: 0.85, velocita: 0.04, giri: 0.03, buche: 0.05, frenata: 0.03, accel: 0.03, mani: 0.08, curva: 0.1 },
    "In officina si prova col volante rimontato senza il modulo del cavo a spirale: se il rumore resta, non è lui.");
  C("topmount", "Supporto superiore dell'ammortizzatore anteriore", "ae", 3, "media", "p",
    { tic: 6, colpo: 7, cigolio: 6, battito: 2 }, { ant: 9, ruota: 4, abitacolo: 2 },
    { sterzo: 0.9, sterzo_fermo: 0.85, fermo: 0.8, buche: 0.55, velocita: 0.1, giri: 0.03, frenata: 0.1, mani: 0.4, curva: 0.3 },
    "Qualcuno sterza da fermo mentre ascolti da fuori accanto a ciascuna ruota anteriore.");
  C("scatola_sterzo", "Scatola sterzo o testine dei tiranti", "ae", 2, "alta", "p",
    { colpo: 8, tic: 5, battito: 3 }, { ant: 8, sotto: 4, abitacolo: 3 },
    { sterzo: 0.75, sterzo_fermo: 0.6, fermo: 0.5, buche: 0.75, mani: 0.8, velocita: 0.1, frenata: 0.15 },
    "Controllo dei giochi sul ponte: va fatto in officina.");
  C("servosterzo", "Servosterzo (pompa, olio o motorino elettrico)", "ae", 2, "media", "p",
    { ronzio: 9, fischio: 6, fruscio: 2 }, { motore: 7, ant: 5, abitacolo: 2 },
    { sterzo: 0.95, sterzo_fermo: 0.95, fermo: 0.85, giri: 0.4, velocita: 0.05, buche: 0.03, freddo: 0.4 },
    "Peggiora a fine corsa dello sterzo. Sui sistemi idraulici controlla il livello dell'olio del servosterzo.");
  C("omocinetico", "Giunto omocinetico del semiasse", "ae", 3, "alta", "p",
    { tic: 9, battito: 7, colpo: 3 }, { ant: 8, ruota: 7 },
    { sterzo: 0.9, sterzo_fermo: 0.03, curva: 0.9, accel: 0.85, velocita: 0.9, fermo: 0.02, giri: 0.05, buche: 0.1, a_regolare: 0.7 },
    "In uno spiazzo vuoto, sterzo tutto da un lato e accelerazione dolce: un tac-tac che segue la velocità delle ruote.");
  // --- sospensioni ---
  C("biellette", "Biellette o gommini della barra stabilizzatrice", "ae", 4, "bassa", "p",
    { colpo: 8, tic: 6, sferra: 5, cigolio: 4 }, { ant: 7, post: 3, sotto: 4 },
    { buche: 0.95, sterzo: 0.15, velocita: 0.1, frenata: 0.1, fermo: 0.03, giri: 0.02, curva: 0.3, mani: 0.15 },
    "Tipico a bassa velocità su piccole sconnessioni. Scuotendo la barra a mano si sente il gioco.");
  C("ammortizzatore", "Ammortizzatore scarico o che perde", "ae", 3, "media", "p",
    { colpo: 9, rombo: 3, cigolio: 3 }, { ant: 5, post: 5, ruota: 5 },
    { buche: 0.95, velocita: 0.15, sterzo: 0.08, frenata: 0.15, fermo: 0.03, giri: 0.02, mani: 0.2 },
    "Premi forte su un angolo dell'auto e lascia: se dondola più di una volta è scarico. Cerca tracce d'olio sullo stelo.");
  C("braccetti", "Bracci, boccole o testine delle sospensioni", "ae", 3, "alta", "p",
    { colpo: 8, cigolio: 6, tic: 3, sferra: 3 }, { ant: 7, post: 3, sotto: 5, ruota: 4 },
    { buche: 0.9, frenata: 0.45, sterzo: 0.4, partenza: 0.35, mani: 0.45, velocita: 0.1, fermo: 0.05, giri: 0.02 },
    "Controllo dei giochi con una leva, sul ponte.");
  C("molla", "Molla della sospensione rotta o fuori sede", "ae", 1.5, "alta", "p",
    { colpo: 7, tic: 6, sferra: 5, cigolio: 3 }, { ant: 6, post: 4, ruota: 6 },
    { buche: 0.75, sterzo: 0.6, sterzo_fermo: 0.5, fermo: 0.4, velocita: 0.1, giri: 0.02 },
    "Guarda se l'auto è più bassa su un angolo e se l'ultima spira della molla è spezzata.");
  // --- freni ---
  C("pastiglie", "Pastiglie dei freni consumate", "aems", 4, "alta", "p",
    { stridio: 9, fischio: 8, fruscio: 3 }, { ruota: 9, ant: 5, post: 3 },
    { frenata: 0.95, velocita: 0.5, fermo: 0.01, giri: 0.02, buche: 0.03, sterzo: 0.05, mani: 0.25, freddo: 0.2 },
    "Guarda lo spessore del materiale attraverso il cerchio: sotto i 3 mm circa vanno cambiate. Se è ferro su ferro, non rimandare.");
  C("dischi", "Dischi dei freni deformati o rigati", "aems", 3, "media", "p",
    { vibra: 9, rombo: 5, stridio: 3 }, { ruota: 8, ant: 6, abitacolo: 2 },
    { frenata: 0.97, mani: 0.9, velocita: 0.6, fermo: 0.01, giri: 0.02, buche: 0.03 },
    "La vibrazione si sente nel pedale, nel volante o nella leva solo frenando, di più da alta velocità.");
  C("fischio_freni", "Fischio dei freni senza usura (polvere, pastiglie vetrificate)", "aems", 3, "bassa", "t",
    { fischio: 9, cigolio: 5, stridio: 2 }, { ruota: 9, ant: 5 },
    { nuovo: 0.5, frenata: 0.95, freddo: 0.5, velocita: 0.3, mani: 0.03, fermo: 0.01, giri: 0.02 },
    "Compare nelle frenate leggere a bassa velocità e sparisce frenando deciso.");
  C("pinza", "Pinza freno bloccata o pastiglia che striscia", "aems", 2, "alta", "p",
    { fruscio: 8, stridio: 6, fischio: 5, rombo: 3 }, { ruota: 9 },
    { velocita: 0.9, frenata: 0.5, fermo: 0.02, giri: 0.03, curva: 0.3, sterzo: 0.1 },
    "Dopo un giro, senza toccarlo, senti se un cerchio è molto più caldo degli altri.");
  C("lamierino", "Lamierino paraspruzzi del disco che tocca", "ae", 2, "bassa", "t",
    { stridio: 8, fruscio: 7, sferra: 4, fischio: 3 }, { ruota: 9 },
    { velocita: 0.95, curva: 0.6, frenata: 0.3, fermo: 0.01, giri: 0.02, buche: 0.3, sterzo: 0.2, a_regolare: 0.6 },
    "Lamiera che sfrega a ritmo con la ruota, spesso dopo un cambio gomme o un sasso.");
  C("tamburi", "Freni a tamburo posteriori (ganasce, polvere o ruggine)", "ae", 1.5, "media", "p",
    { stridio: 7, cigolio: 7, fruscio: 5, colpo: 3, fischio: 2 }, { post: 9, ruota: 6 },
    { nuovo: 0.85, frenata: 0.85, velocita: 0.4, fermo: 0.02, giri: 0.02, freddo: 0.45, stazionamento: 0.3, buche: 0.05, mani: 0.1, a_regolare: 0.4 },
    "Molte elettriche (anche Cupra Born e VW ID.3) hanno tamburi dietro, usati poco grazie al recupero: qualche frenata decisa da 50 km/h spesso li pulisce. Se resta, pulizia e registrazione in officina.");
  C("dischi_ruggine", "Dischi arrugginiti per poco uso (tipico di elettriche e ibride)", "e", 3, "bassa", "t",
    { fruscio: 7, stridio: 6, rombo: 4, cigolio: 3, vibra: 3 }, { ruota: 9, post: 5, ant: 4 },
    { nuovo: 0.6, frenata: 0.85, velocita: 0.55, freddo: 0.6, fermo: 0.01, giri: 0.02, mani: 0.3, buche: 0.03 },
    "Guarda i dischi attraverso il cerchio: bordo arancione e pista lucida stretta. Qualche frenata decisa, con poco recupero, li ripulisce; se sono butterati vanno cambiati.");
  C("freno_stazionamento", "Motorino del freno di stazionamento elettrico", "ae", 1.5, "bassa", "t",
    { ronzio: 9, fruscio: 4, cigolio: 2, colpo: 2 }, { post: 9, ruota: 5 },
    { nuovo: 0.2, stazionamento: 0.97, fermo: 0.97, avvio: 0.4, velocita: 0.02, giri: 0.02, frenata: 0.1, buche: 0.02, sterzo: 0.02 },
    "Un ronzio di 1-2 secondi dietro quando metti la P o spegni è normale. Se dura molto, va a strappi o si accende la spia del freno, va controllato.");
  // --- ruote ---
  C("cuscinetto_ruota", "Cuscinetto ruota", "aems", 4, "alta", "p",
    { rombo: 9, ronzio: 8, vibra: 3, stridio: 2 }, { ruota: 8, ant: 5, post: 5, sotto: 3 },
    { velocita: 0.97, curva: 0.85, giri: 0.03, fermo: 0.01, frenata: 0.1, accel: 0.15, buche: 0.05, mani: 0.3 },
    "A velocità costante su strada libera sterza dolcemente a destra e a sinistra: se cambia da un lato all'altro è lui.");
  C("gomme", "Pneumatici: usura irregolare o pressione", "aems", 4, "bassa", "p",
    { rombo: 9, ronzio: 5, vibra: 5, fruscio: 3 }, { ruota: 8, ant: 4, post: 4, sotto: 4 },
    { velocita: 0.97, curva: 0.25, giri: 0.03, fermo: 0.01, frenata: 0.1, mani: 0.4, buche: 0.1 },
    "Passa la mano sul battistrada: se i tasselli fanno gradino, il rombo viene da lì. Controlla anche la pressione.");
  C("sasso", "Sasso nel battistrada o copricerchio allentato", "aems", 2, "bassa", "t",
    { tic: 9, battito: 5, sferra: 5 }, { ruota: 9 },
    { velocita: 0.97, fermo: 0.01, giri: 0.02, frenata: 0.1, a_regolare: 0.85, buche: 0.1, sterzo: 0.05 },
    "Tic che segue esattamente la velocità delle ruote: guarda il battistrada per sassi o chiodi.");
  C("bulloni", "Bulloni della ruota allentati", "aems", 0.6, "alta", "f",
    { battito: 8, colpo: 7, tic: 6, vibra: 6 }, { ruota: 9 },
    { velocita: 0.95, mani: 0.7, frenata: 0.5, accel: 0.5, fermo: 0.01, giri: 0.02, curva: 0.5 },
    "Fermati e controlla subito il serraggio, soprattutto dopo un cambio gomme.");
  // --- trasmissione ---
  C("supporti_motore", "Supporti del motore o del cambio", "ae", 3, "media", "p",
    { colpo: 9, vibra: 6, rombo: 3 }, { motore: 8, sotto: 4, abitacolo: 3 },
    { partenza: 0.9, accel: 0.5, rilascio: 0.5, fermo: 0.3, giri: 0.3, buche: 0.3, frizione: 0.3, mani: 0.3, velocita: 0.05 },
    "Colpo secco quando parti o quando passi da accelerare a rilasciare; al minimo può vibrare tutta l'auto.");
  C("reggispinta", "Cuscinetto reggispinta della frizione", "a", 2, "media", "p",
    { fruscio: 8, ronzio: 7, fischio: 4, sferra: 3 }, { motore: 8, sotto: 4 },
    { frizione: 0.97, fermo: 0.9, giri: 0.4, velocita: 0.05, freddo: 0.3 },
    "A motore acceso in folle: compare o sparisce appena sfiori il pedale della frizione.");
  C("cambio", "Cambio o differenziale (cuscinetti, ingranaggi)", "a", 2, "alta", "p",
    { ronzio: 9, rombo: 5, fischio: 3, battito: 2 }, { sotto: 7, motore: 5, post: 4, ant: 3 },
    { velocita: 0.85, accel: 0.75, rilascio: 0.7, frizione: 0.35, giri: 0.3, fermo: 0.05, curva: 0.2 },
    "Ululato che cambia tra accelerazione e rilascio alla stessa velocità, o presente solo in alcune marce.");
  C("trasmissione", "Albero di trasmissione o crociere", "a", 1.2, "media", "p",
    { vibra: 8, colpo: 7, cigolio: 6, tic: 4, rombo: 4 }, { sotto: 9, post: 5 },
    { partenza: 0.75, velocita: 0.8, accel: 0.7, fermo: 0.02, mani: 0.4 },
    "Colpo all'inserimento della marcia o in partenza, cigolio ritmico a bassa velocità, vibrazione che cresce con la velocità. Solo su trazione posteriore o integrale.");
  C("semiasse_mozzo", "Gioco tra semiasse e mozzo (clic in partenza)", "ae", 2, "bassa", "p",
    { tic: 9, colpo: 5 }, { post: 6, ant: 5, ruota: 7 },
    { partenza: 0.95, fermo: 0.02, velocita: 0.1, giri: 0.03, frenata: 0.3, sterzo: 0.05, buche: 0.05 },
    "Un clic singolo quando parti, inverti la marcia o passi dal recupero all'accelerazione.");
  // --- motore termico ---
  C("cinghia", "Cinghia dei servizi che slitta", "a", 4, "bassa", "p",
    { fischio: 9, cigolio: 8, stridio: 3 }, { motore: 9 },
    { avvio: 0.6, freddo: 0.8, giri: 0.8, fermo: 0.9, accel: 0.6, clima: 0.5, sterzo: 0.3, velocita: 0.05, buche: 0.02 },
    "Fischio acuto nei primi secondi a freddo o accendendo clima e luci. Guarda se la cinghia è lucida o screpolata.");
  C("pulegge", "Tendicinghia, pulegge o cuscinetto dell'alternatore", "a", 3, "media", "p",
    { ronzio: 7, fruscio: 6, sferra: 6, cigolio: 4, fischio: 3 }, { motore: 9 },
    { giri: 0.92, fermo: 0.92, freddo: 0.4, clima: 0.3, velocita: 0.05, buche: 0.02, a_regolare: 0.5 },
    "Rumore che segue i giri anche in folle. In officina si localizza con lo stetoscopio, a cinghia tolta.");
  C("punterie", "Punterie o gioco valvole", "ams", 3, "media", "p",
    { tic: 9, battito: 3, sferra: 2 }, { motore: 9 },
    { giri: 0.95, fermo: 0.95, freddo: 0.7, a_regolare: 0.9, velocita: 0.05, accel: 0.25, buche: 0.02, sterzo: 0.02 },
    "Ticchettio regolare dalla parte alta del motore, che accelera salendo di giri. Controlla il livello dell'olio.");
  C("iniettori", "Iniettori (ticchettio spesso normale)", "a", 2.5, "bassa", "t",
    { tic: 9, battito: 2 }, { motore: 9 },
    { nuovo: 0.2, giri: 0.9, fermo: 0.95, a_regolare: 0.9, freddo: 0.15, velocita: 0.03, accel: 0.2 },
    "Ticchettio leggero e regolare, uguale da sempre: tipico di diesel e benzina a iniezione diretta.");
  C("detonazione", "Battito in testa (detonazione)", "ams", 1.2, "alta", "p",
    { battito: 9, tic: 6, sferra: 4 }, { motore: 9 },
    { accel: 0.95, giri: 0.5, fermo: 0.05, freddo: 0.1, velocita: 0.2 },
    "Tintinnio metallico solo accelerando forte a bassi giri o in salita. Prova un carburante con più ottani.");
  C("bronzine", "Bronzine di biella o di banco", "ams", 0.8, "alta", "f",
    { battito: 9, colpo: 8, rombo: 3 }, { motore: 9, sotto: 3 },
    { giri: 0.95, fermo: 0.9, accel: 0.8, freddo: 0.15, a_regolare: 0.85, velocita: 0.05 },
    "Colpo sordo e profondo che segue i giri e peggiora a caldo sotto sforzo. Spegni, controlla olio e spia: non usare il veicolo.");
  C("catena_distr", "Catena di distribuzione o tenditore", "ams", 2, "alta", "p",
    { sferra: 9, battito: 5, tic: 5, fruscio: 3 }, { motore: 9 },
    { avvio: 0.8, freddo: 0.85, giri: 0.7, fermo: 0.9, velocita: 0.03, accel: 0.3 },
    "Sferragliamento di catena per qualche secondo all'avviamento a freddo, da un lato del motore.");
  C("scarico_perdita", "Perdita dallo scarico (collettore, flessibile, guarnizione)", "ams", 3, "media", "p",
    { fruscio: 6, tic: 6, rombo: 7, battito: 3 }, { motore: 6, sotto: 8 },
    { accel: 0.9, giri: 0.9, freddo: 0.6, fermo: 0.7, velocita: 0.2, buche: 0.05 },
    "Soffio o ticchettio che aumenta accelerando e cala a motore caldo; a volte odore di gas di scarico.");
  C("paracalore", "Paracalore o staffe dello scarico che vibrano", "ams", 3, "bassa", "t",
    { sferra: 9, vibra: 6, tic: 3, battito: 3 }, { sotto: 9, motore: 3 },
    { giri: 0.8, fermo: 0.7, buche: 0.5, accel: 0.5, rilascio: 0.4, velocita: 0.15 },
    "Tintinnio di lamiera a certi giri: a motore freddo batti con la mano lungo lo scarico per trovare il punto.");
  C("turbo", "Turbo o perdita da un manicotto dell'aria", "a", 2, "media", "p",
    { fischio: 9, fruscio: 7, ronzio: 4 }, { motore: 9 },
    { accel: 0.95, giri: 0.6, fermo: 0.08, rilascio: 0.3, velocita: 0.3, freddo: 0.1 },
    "Sibilo o soffio solo in accelerazione, spesso con calo di spinta o fumo.");
  C("batteria", "Batteria scarica o morsetti allentati", "ams", 1.5, "bassa", "p",
    { tic: 9 }, { motore: 7, abitacolo: 3 },
    { avvio: 0.98, fermo: 0.95, giri: 0.01, velocita: 0.01, freddo: 0.55, accel: 0.01 },
    "Raffica di click girando la chiave e motore che non gira, luci del cruscotto che si abbassano: prova con i cavi o fai misurare la batteria.");
  C("avviamento", "Motorino d'avviamento", "ams", 1.5, "media", "p",
    { stridio: 9, sferra: 6, ronzio: 4, tic: 4 }, { motore: 9 },
    { avvio: 0.98, fermo: 0.9, giri: 0.05, velocita: 0.01, freddo: 0.4 },
    "Grattata o ronzio solo mentre giri la chiave o premi il pulsante.");
  // --- clima e ventole ---
  C("accensione", "Accensione: candele, bobine o cavi", "ams", 1.2, "media", "p",
    { vibra: 7, battito: 6, tic: 4, sferra: 3, colpo: 3 }, { motore: 8, sotto: 1 },
    { avvio: 0.6, fermo: 0.9, giri: 0.7, accel: 0.7, freddo: 0.6, velocita: 0.2, a_regolare: 0.3 },
    "Motore che fatica a partire, gira irregolare o «tossisce» al minimo, spesso con la spia motore accesa: fai leggere gli errori e controllare candele e bobine.");
  C("ventola_abitacolo", "Ventola dell'abitacolo (foglie o cuscinetto)", "ae", 2.5, "bassa", "t",
    { fruscio: 8, tic: 7, ronzio: 6, vibra: 3 }, { abitacolo: 9 },
    { clima: 0.97, fermo: 0.95, velocita: 0.03, giri: 0.05, buche: 0.03, sterzo: 0.02, a_regolare: 0.6 },
    "Cambia con la velocità della ventola e sparisce spegnendola.");
  C("compressore", "Compressore del climatizzatore o sua puleggia", "ae", 2, "media", "p",
    { ronzio: 8, sferra: 6, fruscio: 5, tic: 4 }, { motore: 9, ant: 3 },
    { clima: 0.97, fermo: 0.9, giri: 0.6, velocita: 0.05, freddo: 0.1 },
    "Compare accendendo il clima e sparisce spegnendolo.");
  C("ventola_radiatore", "Ventola del radiatore", "aes", 1.5, "bassa", "t",
    { fruscio: 8, ronzio: 6, rombo: 3, vibra: 3 }, { ant: 7, motore: 7 },
    { nuovo: 0.35, fermo: 0.95, velocita: 0.05, giri: 0.1, clima: 0.5, freddo: 0.03 },
    "Parte da sola a motore caldo o col clima acceso, anche da fermi, e si spegne dopo un po'.");
  // --- elettriche ---
  C("motore_elettrico", "Motore elettrico o riduttore (spesso normale)", "e", 3, "bassa", "t",
    { fischio: 8, ronzio: 8 }, { post: 5, ant: 5, sotto: 5 },
    { nuovo: 0.3, velocita: 0.95, accel: 0.85, rilascio: 0.85, fermo: 0.02, curva: 0.05, buche: 0.02 },
    "Sibilo che sale e scende con la velocità, più evidente in accelerazione e in recupero. Se è cambiato di colpo o è diventato ruvido va fatto sentire.");
  C("pompe_ev", "Pompe, compressore o ventole dell'impianto elettrico", "e", 2.5, "bassa", "t",
    { ronzio: 9, fruscio: 5, vibra: 4, tic: 3 }, { ant: 7, sotto: 5, abitacolo: 3 },
    { nuovo: 0.4, fermo: 0.95, velocita: 0.05, clima: 0.5, ricarica: 0.4, buche: 0.02, sterzo: 0.02 },
    "Ronzio da fermi, in ricarica o col clima acceso, che non cambia guidando.");
  C("cuscinetti_motore_ev", "Cuscinetti del motore elettrico o del riduttore usurati", "e", 1, "alta", "p",
    { rombo: 9, ronzio: 6, stridio: 3, vibra: 3 }, { sotto: 6, motore: 5, post: 4, ant: 4 },
    { nuovo: 0.95, velocita: 0.95, accel: 0.75, rilascio: 0.75, curva: 0.1, fermo: 0.02, giri: 0.02, buche: 0.05, mani: 0.25, lento: 0.05 },
    "Rombo ruvido che cambia passando da accelerare a rilasciare ma non sterzando: in officina si ascolta con lo stetoscopio meccanico.");
  C("rele_ev", "Relè dell'alta tensione o valvole (clic normali)", "e", 3, "bassa", "t",
    { tic: 9, colpo: 4 }, { sotto: 6, motore: 5, post: 3, abitacolo: 2 },
    { nuovo: 0.12, avvio: 0.9, fermo: 0.95, ricarica: 0.6, velocita: 0.03, giri: 0.02, buche: 0.02, sterzo: 0.02, a_regolare: 0.1 },
    "Un clac secco all'accensione, allo spegnimento e all'inizio o fine della ricarica è normale. Se senti crepitii continui o odore di bruciato, fermati e chiama l'assistenza.");
  C("avas", "Avviso sonoro per i pedoni (AVAS, normale)", "e", 2.5, "bassa", "t",
    { ronzio: 9, fischio: 6, fruscio: 2 }, { ant: 8, sotto: 3, post: 2 },
    { nuovo: 0.08, lento: 0.95, velocita: 0.85, accel: 0.4, fermo: 0.35, partenza: 0.5, curva: 0.05, buche: 0.02, sterzo: 0.02, rilascio: 0.3 },
    "Il suono «da astronave» che si sente da fuori a passo d'uomo è obbligatorio e sparisce sopra i 20-30 km/h.");
  C("ricarica_ev", "Caricatore e raffreddamento durante la ricarica (normale)", "e", 2, "bassa", "t",
    { ronzio: 9, fruscio: 6, fischio: 4, tic: 3 }, { ant: 5, sotto: 5, motore: 4, abitacolo: 2 },
    { nuovo: 0.15, ricarica: 0.97, fermo: 0.98, clima: 0.3, velocita: 0.01, giri: 0.01, buche: 0.01, sterzo: 0.01 },
    "Ronzii e ventole durante la ricarica sono normali, di più in carica veloce o col caldo. Un ronzio forte anche a ricarica finita va fatto sentire.");
  // --- interni ---
  C("plastiche", "Plastiche, cruscotto, tetto panoramico o oggetti nell'abitacolo", "ae", 4, "bassa", "t",
    { sferra: 8, cigolio: 8, tic: 6, vibra: 5 }, { abitacolo: 9 },
    { buche: 0.9, velocita: 0.25, giri: 0.25, freddo: 0.5, sterzo: 0.1, frenata: 0.1, fermo: 0.1, mani: 0.05 },
    "Fai premere con la mano sulla zona da un passeggero mentre il rumore c'è: se cambia o sparisce è un pannello o un oggetto.");
  C("guarnizioni", "Guarnizioni di porte, portellone o vetri", "ae", 2, "bassa", "t",
    { cigolio: 8, fruscio: 8, fischio: 5 }, { abitacolo: 8, post: 4 },
    { buche: 0.6, velocita: 0.6, curva: 0.3, fermo: 0.02, giri: 0.02 },
    "Scricchiolio su sconnesso o fruscio d'aria ad alta velocità: prova a lubrificare le guarnizioni con silicone.");
  // --- moto e scooter ---
  C("catena", "Catena di trasmissione lenta, secca o usurata", "m", 5, "media", "p",
    { sferra: 8, fruscio: 7, tic: 6, battito: 5, stridio: 3 }, { trasm: 9, post: 5 },
    { velocita: 0.9, accel: 0.6, rilascio: 0.6, fermo: 0.02, giri: 0.1, buche: 0.3, a_regolare: 0.5 },
    "A motore spento: controlla il gioco a metà del ramo inferiore e se le maglie sono secche o rigide. Lubrifica e riprova.");
  C("corona", "Corona e pignone usurati", "m", 2.5, "media", "p",
    { stridio: 6, ronzio: 7, sferra: 6, battito: 4 }, { trasm: 9, post: 5 },
    { accel: 0.85, velocita: 0.9, rilascio: 0.5, fermo: 0.02, giri: 0.1 },
    "Denti a uncino o appuntiti sulla corona: si cambia tutto il kit insieme alla catena.");
  C("frizione_moto", "Frizione: campana o molle (spesso normale)", "m", 3, "bassa", "t",
    { sferra: 9, battito: 5, tic: 4, vibra: 3 }, { motore: 9 },
    { nuovo: 0.3, frizione: 0.97, fermo: 0.95, giri: 0.4, velocita: 0.05, freddo: 0.3 },
    "Sferragliamento al minimo in folle che sparisce tirando la leva della frizione. Su molte moto è normale.");
  C("cuscinetti_sterzo", "Cuscinetti di sterzo (canotto)", "ms", 2.5, "alta", "p",
    { colpo: 9, tic: 6 }, { ant: 9, abitacolo: 2 },
    { frenata: 0.8, buche: 0.8, sterzo: 0.5, mani: 0.85, velocita: 0.1, fermo: 0.2, giri: 0.02 },
    "Da fermo, tirando il freno anteriore e spingendo in avanti, non deve fare toc. In officina, a ruota sollevata, il manubrio deve girare senza scatti.");
  C("forcella", "Forcella: boccole, olio o molle", "ms", 2.5, "media", "p",
    { colpo: 9, cigolio: 4, tic: 3 }, { ant: 9 },
    { buche: 0.9, frenata: 0.75, mani: 0.6, velocita: 0.1, fermo: 0.05, sterzo: 0.1 },
    "Colpo a fine corsa in frenata o sulle buche; cerca tracce d'olio sugli steli.");
  C("dischi_flottanti", "Dischi freno flottanti che tintinnano (normale)", "m", 2, "bassa", "t",
    { sferra: 9, tic: 7 }, { ruota: 9, ant: 6 },
    { nuovo: 0.15, velocita: 0.6, buche: 0.7, frenata: 0.1, fermo: 0.1, giri: 0.03 },
    "Tintinnio a bassa velocità che sparisce appena sfiori il freno: sui dischi flottanti è normale.");
  C("parastrappi", "Parastrappi della ruota posteriore", "m", 2, "media", "p",
    { colpo: 9, tic: 4 }, { post: 8, trasm: 7 },
    { partenza: 0.95, accel: 0.4, rilascio: 0.5, velocita: 0.1, fermo: 0.02 },
    "Colpo aprendo e chiudendo il gas. A moto spenta, con la marcia inserita, la ruota posteriore non deve avere gioco in rotazione.");
  C("carene", "Carenature, viti o accessori allentati", "ms", 4, "bassa", "t",
    { sferra: 8, vibra: 9, tic: 4, cigolio: 3 }, { ant: 5, motore: 4, post: 4, abitacolo: 3 },
    { giri: 0.8, buche: 0.7, fermo: 0.5, velocita: 0.4, mani: 0.3 },
    "Vibrazione a un regime preciso: da fermo, portando il motore a quel regime, premi con la mano sulle plastiche.");
  C("variatore", "Variatore, rulli o cinghia", "s", 4, "media", "p",
    { sferra: 7, fischio: 6, fruscio: 6, battito: 5, vibra: 5 }, { trasm: 9, motore: 5, post: 4 },
    { partenza: 0.85, accel: 0.8, velocita: 0.5, giri: 0.6, fermo: 0.3, rilascio: 0.3, freddo: 0.3 },
    "Rumore dal carter in partenza e in accelerazione; strappi o slittamenti indicano rulli o cinghia.");
  C("frizione_scooter", "Frizione centrifuga o campana", "s", 2.5, "media", "p",
    { stridio: 7, vibra: 8, fischio: 5, sferra: 4 }, { trasm: 9, post: 6 },
    { partenza: 0.95, accel: 0.4, velocita: 0.2, fermo: 0.05, freddo: 0.4 },
    "Vibrazione o stridio solo nei primi metri, in partenza.");
  C("cambio_moto", "Cambio o cuscinetti dell'albero", "m", 1.2, "alta", "p",
    { ronzio: 9, rombo: 4, battito: 3 }, { motore: 9, trasm: 4 },
    { velocita: 0.7, accel: 0.7, rilascio: 0.6, frizione: 0.5, giri: 0.5, fermo: 0.2 },
    "Ululato presente solo in alcune marce o che cambia tirando la frizione.");

  // ---------- applicabilità ----------
  function okVeicolo(v, veh) {
    if (!v) return true;
    if (veh === "i") return v.indexOf("a") >= 0 || v.indexOf("e") >= 0 || v.indexOf("i") >= 0;
    return v.indexOf(veh) >= 0;
  }
  function causeDi(veh) { return CAUSE.filter(function (c) { return okVeicolo(c.v, veh); }); }
  function zoneDi(veh) { return ZONE.filter(function (z) { return !z.v || okVeicolo(z.v, veh); }); }
  function isMoto(veh) { return veh === "m" || veh === "s"; }

  // ---------- verosimiglianze ----------
  function distOf(weights, ids, floor) {
    var tot = 0, d = {};
    ids.forEach(function (id) { d[id] = (weights && weights[id]) || floor; tot += d[id]; });
    ids.forEach(function (id) { d[id] /= tot; });
    return d;
  }
  var TIPI_ID = TIPI.map(function (t) { return t.id; });
  function pTipo(c, q) { // q = distribuzione sul tipo osservato (prova morbida)
    var d = c._t || (c._t = distOf(c.t, TIPI_ID, FLOOR_T)), s = 0;
    for (var k in q) s += q[k] * (d[k] || 0);
    return s;
  }
  function pZona(c, zona, zids) { var d = distOf(c.z, zids, FLOOR_Z); return d[zona] || 1 / zids.length; }
  function pSi(c, fid) { var v = c.f && c.f[fid]; return v === undefined ? FEAT[fid].d : v; }

  // ---------- andamento nel tempo, letto dal suono (dalla versione 1.5) ----------
  // Un indizio che viene solo dall'audio, senza domande: com'è fatto il rumore nel tempo.
  // treno = colpi o click a ritmo regolare (qualcosa che gira: valvole, giunto, sasso nel battistrada);
  // sparsi = colpi isolati o irregolari (sospensioni, sterzo, plastiche: seguono le buche o le manovre);
  // continuo = suono che resta (fischio, ronzio, sibilo, fruscio); pulsante = suono che va e viene a ritmo (wow-wow, vibrazione legata alla ruota).
  // Pesi da 0 a 9 come per il tipo di suono, scritti a mano da conoscenza generale di meccanica. Il peso dell'indizio è dimezzato (W_AND)
  // perché in parte dice la stessa cosa del tipo di suono (un ticchettio è fatto di colpi), e sostituisce la vecchia prova "ha un ritmo regolare".
  var ANDAMENTI = [{ id: "treno", n: "colpi a ritmo regolare" }, { id: "sparsi", n: "colpi isolati o irregolari" }, { id: "continuo", n: "suono continuo" }, { id: "pulsante", n: "suono che pulsa" }];
  var AND_ID = ANDAMENTI.map(function (a) { return a.id; }), FLOOR_A = 0.8, W_AND = 0.5;
  var AND = {
    spiralato: { sparsi: 7, treno: 3, continuo: 2 }, topmount: { sparsi: 8, treno: 2, continuo: 1 }, scatola_sterzo: { sparsi: 8, treno: 2 },
    servosterzo: { continuo: 9, pulsante: 3 }, omocinetico: { treno: 9, sparsi: 3 }, biellette: { sparsi: 9, treno: 2 }, ammortizzatore: { sparsi: 8, continuo: 2 },
    braccetti: { sparsi: 9, treno: 2, continuo: 1 }, molla: { sparsi: 8, treno: 2 },
    pastiglie: { continuo: 8, pulsante: 3, sparsi: 2 }, dischi: { pulsante: 8, continuo: 4 }, fischio_freni: { continuo: 8, pulsante: 3 }, pinza: { continuo: 6, pulsante: 5 },
    lamierino: { continuo: 6, pulsante: 5, treno: 3 }, tamburi: { continuo: 5, sparsi: 4, pulsante: 3 }, dischi_ruggine: { continuo: 6, pulsante: 4 }, freno_stazionamento: { continuo: 8, sparsi: 2 },
    cuscinetto_ruota: { continuo: 7, pulsante: 7 }, gomme: { pulsante: 7, continuo: 6 }, sasso: { treno: 9, pulsante: 2 }, bulloni: { treno: 7, sparsi: 4 },
    supporti_motore: { sparsi: 8, continuo: 3 }, reggispinta: { continuo: 9 }, cambio: { continuo: 8, pulsante: 3 }, trasmissione: { pulsante: 5, continuo: 5, treno: 3, sparsi: 3 },
    semiasse_mozzo: { sparsi: 9 }, cinghia: { continuo: 8, sparsi: 3, treno: 3 }, pulegge: { continuo: 7, treno: 4 },
    punterie: { treno: 9 }, iniettori: { treno: 9 }, detonazione: { sparsi: 6, treno: 5 }, bronzine: { treno: 9 }, catena_distr: { continuo: 6, treno: 5 },
    scarico_perdita: { treno: 6, continuo: 5, pulsante: 4 }, paracalore: { sparsi: 5, continuo: 5, treno: 3 }, turbo: { continuo: 9 },
    batteria: { treno: 6, sparsi: 4 }, avviamento: { continuo: 6, treno: 4, sparsi: 3 }, accensione: { sparsi: 6, pulsante: 5 },
    ventola_abitacolo: { continuo: 7, treno: 5 }, compressore: { continuo: 7, sparsi: 4 }, ventola_radiatore: { continuo: 8, treno: 3 },
    motore_elettrico: { continuo: 9 }, pompe_ev: { continuo: 8, pulsante: 3 }, cuscinetti_motore_ev: { continuo: 9, pulsante: 3 }, rele_ev: { sparsi: 9 },
    avas: { continuo: 7, pulsante: 5 }, ricarica_ev: { continuo: 8, sparsi: 3 },
    plastiche: { sparsi: 9, continuo: 2 }, guarnizioni: { sparsi: 7, continuo: 4 },
    catena: { treno: 6, continuo: 5 }, corona: { continuo: 7, pulsante: 4 }, frizione_moto: { continuo: 6, treno: 4 }, cuscinetti_sterzo: { sparsi: 8 },
    forcella: { sparsi: 8, continuo: 2 }, dischi_flottanti: { sparsi: 7, treno: 4 }, parastrappi: { sparsi: 9 }, carene: { sparsi: 6, continuo: 5 },
    variatore: { continuo: 7, pulsante: 4, sparsi: 3 }, frizione_scooter: { pulsante: 6, continuo: 5 }, cambio_moto: { continuo: 6, sparsi: 4 }
  };
  function pAnd(c, q) { // q = distribuzione sull'andamento osservato
    var d = c._a || (c._a = distOf(AND[c.id], AND_ID, FLOOR_A)), s = 0;
    for (var k in q) s += q[k] * (d[k] || 0);
    return s;
  }
  // Dalle misure di engine.js all'andamento. Solo se c'è davvero un rumore da descrivere: niente per il solo rombo del veicolo.
  function andamentoDa(m) {
    if (!m || !m.eventi) return null;
    var g = (m.eventi.gruppi || []).filter(function (x) { return !x.probabile_segnale_elettronico && !x.possibile_disturbo && ((x.eventi >= 4 && x.volume_sul_fondo_db.mediana >= 8) || (x.eventi >= 2 && x.volume_sul_fondo_db.mediana >= 18)); })[0];
    var tone = (m.toni || []).filter(function (t) { return t.tipo === "stabile" && t.presenza >= 0.5 && t.sporgenza_db >= 12; })[0];
    var id = null, w = 0.7;
    if (g && g.durata_tipica_ms >= 150 && g.tipo === "tonale") id = "continuo"; // suoni lunghi a nota stabile: cigolii e fischi ripetuti, ma ognuno dura
    else if (g && g.eventi >= 6 && g.variabilita_intervalli !== null && g.variabilita_intervalli < 0.2) id = "treno";
    else if (g && g.eventi >= 6 && g.variabilita_intervalli !== null && g.variabilita_intervalli <= 0.4) { id = "treno"; w = 0.45; } // quasi regolare: indizio più debole
    else if (g) id = "sparsi";
    else if (m.modulazione) id = "pulsante";
    else if (tone || m.serie_armonica) id = "continuo";
    if (!id) return null;
    var out = {}; AND_ID.forEach(function (a) { out[a] = (a === id ? w : 0) + (1 - w) / AND_ID.length; });
    return out;
  }

  // ---------- famiglie: il livello a cui il solo suono può arrivare (dalla versione 1.5) ----------
  var FAMIGLIE = [
    { id: "sosp_sterzo", n: "Sospensioni e sterzo", c: ["spiralato", "topmount", "scatola_sterzo", "servosterzo", "biellette", "ammortizzatore", "braccetti", "molla", "cuscinetti_sterzo", "forcella"] },
    { id: "freni", n: "Freni", c: ["pastiglie", "dischi", "fischio_freni", "pinza", "lamierino", "tamburi", "dischi_ruggine", "freno_stazionamento", "dischi_flottanti"] },
    { id: "ruote", n: "Ruote, gomme e cuscinetti ruota", c: ["cuscinetto_ruota", "gomme", "sasso", "bulloni"] },
    { id: "trasmissione", n: "Trasmissione, giunti e supporti", c: ["omocinetico", "supporti_motore", "reggispinta", "cambio", "trasmissione", "semiasse_mozzo", "catena", "corona", "frizione_moto", "parastrappi", "variatore", "frizione_scooter", "cambio_moto"] },
    { id: "motore", n: "Motore (interno, alimentazione, accensione)", c: ["punterie", "iniettori", "detonazione", "bronzine", "catena_distr", "turbo", "accensione", "batteria", "avviamento"] },
    { id: "accessori", n: "Cinghia e accessori (alternatore, clima, ventole)", c: ["cinghia", "pulegge", "compressore", "ventola_radiatore", "ventola_abitacolo"] },
    { id: "scarico", n: "Scarico", c: ["scarico_perdita", "paracalore"] },
    { id: "elettrico", n: "Impianto dell'auto elettrica (spesso suoni normali)", c: ["motore_elettrico", "pompe_ev", "cuscinetti_motore_ev", "rele_ev", "avas", "ricarica_ev"] },
    { id: "carrozzeria", n: "Abitacolo e carrozzeria", c: ["plastiche", "guarnizioni", "carene"] }
  ];
  var FAM_DI = {}; FAMIGLIE.forEach(function (f) { f.c.forEach(function (id) { FAM_DI[id] = f.id; }); });

  // Ogni causa: log P(prove | causa). Le prove deboli (peso w < 1) contano in proporzione.
  function logLik(c, ev, zids) {
    var ll = 0;
    if (ev.tipo) ll += Math.log(c.altro ? 1 / TIPI_ID.length : pTipo(c, ev.tipo));
    if (ev.zona) ll += Math.log(c.altro ? 1 / zids.length : pZona(c, ev.zona, zids));
    if (ev.andamento) ll += W_AND * Math.log(c.altro ? 1 / AND_ID.length : pAnd(c, ev.andamento));
    for (var fid in ev.f) {
      var e = ev.f[fid]; if (!e || !FEAT[fid]) continue;
      var p = c.altro ? 0.3 : pSi(c, fid);
      ll += (e.w === undefined ? 1 : e.w) * Math.log(e.v ? p : 1 - p);
    }
    return ll;
  }
  // ---------- modello dei guasti dal suono (dalla versione 1.3) ----------
  // Un classificatore addestrato (yamnet.js, "guasti") ascolta la registrazione e dà un punteggio a 9 classi del Car Diagnostics Dataset (Kaggle):
  // in frenata (pastiglie consumate / freni normali), al minimo (olio basso, servosterzo, cinghia / minimo normale), all'avviamento
  // (accensione difettosa, batteria scarica / avviamento normale). Il punteggio conta SOLO se dalle caselle si sa in che situazione succede,
  // e solo per i veicoli su cui è stato addestrato (auto; per i freni anche ibride ed elettriche). Dentro la situazione le classi diventano
  // probabilità (temperatura T tarata sulle prove con rumore) e ogni causa riceve un fattore (p_classe × n)^PESO: le cause che il modello non
  // conosce sono trattate come la classe "normale". PESO 0,5 dimezza la forza dell'indizio, perché le prove sono su registrazioni dello stesso
  // archivio e non su telefoni in abitacolo. In più le probabilità vengono mescolate al 20% con quelle uniformi (EPS): anche quando il modello
  // è sicurissimo, l'indizio sposta il rapporto fra due cause al massimo di circa 3 volte in frenata e 4 al minimo.
  var GUASTI = {
    classi: ["bad_ignition", "dead_battery", "low_oil", "normal_brakes", "normal_engine_idle", "normal_engine_startup", "power_steering", "serpentine_belt", "worn_out_brakes"],
    stati: { frenata: ["worn_out_brakes", "normal_brakes"], minimo: ["low_oil", "power_steering", "serpentine_belt", "normal_engine_idle"], avvio: ["bad_ignition", "dead_battery", "normal_engine_startup"] },
    normale: { frenata: "normal_brakes", minimo: "normal_engine_idle", avvio: "normal_engine_startup" },
    causa: { worn_out_brakes: "pastiglie", low_oil: "punterie", power_steering: "servosterzo", serpentine_belt: "cinghia", dead_battery: "batteria", bad_ignition: "accensione" },
    nomi: { worn_out_brakes: "pastiglie consumate", normal_brakes: "freni normali", low_oil: "olio basso", power_steering: "servosterzo", serpentine_belt: "cinghia dei servizi",
      normal_engine_idle: "minimo normale", bad_ignition: "accensione difettosa", dead_battery: "batteria scarica", normal_engine_startup: "avviamento normale" },
    situazione: { frenata: "frenando", minimo: "al minimo", avvio: "all'accensione" },
    veicoli: { frenata: "aie", minimo: "ai", avvio: "ai" },
    T: 1.34, PESO: 0.5, EPS: 0.2,
    // rilevatore "non è un guasto che conosco" (1.4): sotto la prima soglia il modello conta pieno, sopra la seconda non conta,
    // in mezzo conta in proporzione. Soglie = 90° e 95° percentile dei suoni noti mai visti, con rumore a +6 dB (vedi README).
    NOVITA: [4.788, 5.926]
  };
  function statoGuasti(veh, ev) {
    var f = ev.f || {}, si = function (k) { var e = f[k]; return !!(e && e.v === 1 && (e.w === undefined || e.w >= 0.6)); };
    var s = si("frenata") ? "frenata" : si("avvio") ? "avvio" : (si("fermo") || si("giri") || si("sterzo_fermo")) && !si("velocita") ? "minimo" : null;
    return s && GUASTI.veicoli[s].indexOf(veh) >= 0 ? s : null;
  }
  function fiduciaNovita(ev) {
    var v = ev && ev.novita, a = GUASTI.NOVITA[0], b = GUASTI.NOVITA[1];
    if (typeof v !== "number" || !isFinite(v) || v <= a) return 1;
    return v >= b ? 0 : (b - v) / (b - a);
  }
  function probGuasti(veh, ev) {
    if (!ev || !ev.guasti || ev.guasti.length !== GUASTI.classi.length) return null;
    var s = statoGuasti(veh, ev); if (!s) return null;
    var fid = fiduciaNovita(ev); if (fid === 0) return null;
    var cls = GUASTI.stati[s], z = cls.map(function (c) { return ev.guasti[GUASTI.classi.indexOf(c)] / GUASTI.T; });
    var mx = Math.max.apply(null, z), e = z.map(function (v) { return Math.exp(v - mx); }), t = e.reduce(function (a, b) { return a + b; }, 0);
    var p = {}; cls.forEach(function (c, i) { p[c] = e[i] / t; });
    return { stato: s, classi: cls, p: p, n: cls.length, fid: fid };
  }
  function classeGuasto(id, g) { for (var c in GUASTI.causa) if (GUASTI.causa[c] === id && g.p[c] !== undefined) return c; return GUASTI.normale[g.stato]; }
  function logGuasti(c, g) {
    if (!g || c.altro) return 0;
    var pe = (1 - GUASTI.EPS) * g.p[classeGuasto(c.id, g)] + GUASTI.EPS / g.n;
    return GUASTI.PESO * (g.fid === undefined ? 1 : g.fid) * Math.log(pe * g.n);
  }
  function testoGuasti(veh, ev) {
    var g = probGuasti(veh, ev);
    if (!g) {
      var s0 = ev && ev.guasti && ev.guasti.length === GUASTI.classi.length ? statoGuasti(veh, ev) : null;
      return s0 && fiduciaNovita(ev) === 0 ? "Modello dei guasti (" + GUASTI.situazione[s0] + "): questo suono non somiglia alle registrazioni di guasti che conosce, quindi non lo uso. Può essere un guasto che non ha mai sentito o un rumore di fondo: decidono le tue risposte." : "";
    }
    var ord = g.classi.slice().sort(function (a, b) { return g.p[b] - g.p[a]; });
    return "Modello dei guasti (" + GUASTI.situazione[g.stato] + "): il suono somiglia a " + ord.map(function (c) { return GUASTI.nomi[c] + " " + Math.max(1, Math.min(99, Math.round(g.p[c] * 100))) + "%"; }).join(", ") +
      (g.fid < 1 ? ". Somiglia poco alle registrazioni che conosce, quindi conta meno del solito" : "") + ". Addestrato su registrazioni prese da YouTube e archivi di effetti sonori, non su telefoni in abitacolo: pesa meno delle tue risposte.";
  }

  function posterior(veh, ev) {
    var g = probGuasti(veh, ev);
    var cs = causeDi(veh), zids = zoneDi(veh).map(function (z) { return z.id; });
    var totP = cs.reduce(function (s, c) { return s + c.p; }, 0);
    var all = cs.concat([{ id: "altro", n: "Altro, non in elenco", altro: true, p: totP * ALTRO_PRIOR / (1 - ALTRO_PRIOR), g: "media", u: "p" }]);
    var lp = all.map(function (c) { return Math.log(c.p) + TAU * logLik(c, ev, zids) + logGuasti(c, g); });
    var mx = Math.max.apply(null, lp), z = 0, pr = lp.map(function (v) { var e = Math.exp(v - mx); z += e; return e; });
    return all.map(function (c, i) { return { c: c, p: pr[i] / z }; });
  }
  function entropy(post) { var h = 0; post.forEach(function (x) { if (x.p > 1e-12) h -= x.p * Math.log(x.p); }); return h; }

  // ---------- spiegazioni: quali prove spingono a favore o contro una causa ----------
  function spiega(c, veh, ev, post) {
    if (c.altro) return { pro: [], contro: [] };
    var items = voci(c, veh, ev);
    var pro = items.filter(function (i) { return i.lr >= 1.5; }).sort(function (a, b) { return b.lr - a.lr; }).slice(0, 3).map(function (i) { return i.si; });
    var contro = items.filter(function (i) { return i.lr <= 0.6; }).sort(function (a, b) { return a.lr - b.lr; }).slice(0, 3).map(function (i) { return i.no; });
    return { pro: pro, contro: contro };
  }
  // Per ogni indizio: quanto rende la causa più (lr > 1) o meno (lr < 1) probabile rispetto alla media delle altre.
  function voci(c, veh, ev) {
    var zids = zoneDi(veh).map(function (z) { return z.id; }), items = [];
    // riferimento: media delle altre cause pesata sulla probabilità a priori
    var others = causeDi(veh), totP = others.reduce(function (s, o) { return s + o.p; }, 0);
    function mix(fn) { return others.reduce(function (s, o) { return s + o.p / totP * fn(o); }, 0); }
    if (ev.tipo) {
      var best = Object.keys(ev.tipo).sort(function (a, b) { return ev.tipo[b] - ev.tipo[a]; })[0];
      var nome = (TIPI.filter(function (t) { return t.id === best; })[0] || {}).n || best;
      items.push({ lr: pTipo(c, ev.tipo) / mix(function (o) { return pTipo(o, ev.tipo); }), si: "il tipo di suono (" + nome.toLowerCase() + ")", no: "il tipo di suono (" + nome.toLowerCase() + ")" });
    }
    if (ev.zona) {
      var zn = (ZONE.filter(function (z) { return z.id === ev.zona; })[0] || {}).n || ev.zona;
      items.push({ lr: pZona(c, ev.zona, zids) / mix(function (o) { return pZona(o, ev.zona, zids); }), si: "la zona (" + zn.toLowerCase() + ")", no: "la zona (" + zn.toLowerCase() + ")" });
    }
    if (ev.andamento) {
      var ba = AND_ID.slice().sort(function (a, b) { return ev.andamento[b] - ev.andamento[a]; })[0], na = ANDAMENTI[AND_ID.indexOf(ba)].n;
      items.push({ lr: Math.pow(pAnd(c, ev.andamento) / mix(function (o) { return pAnd(o, ev.andamento); }), W_AND), si: "l'andamento nel tempo (" + na + ")", no: "l'andamento nel tempo (" + na + ")" });
    }
    var g = probGuasti(veh, ev);
    if (g) {
      var cg = classeGuasto(c.id, g), lg = Math.exp(logGuasti(c, g)) / mix(function (o) { return Math.exp(logGuasti(o, g)); });
      var nomeG = GUASTI.causa[cg] === c.id ? GUASTI.nomi[cg] : null;
      items.push({ lr: lg, si: nomeG ? "il suono somiglia a «" + nomeG + "» (modello dei guasti)" : "il modello dei guasti non lo riconosce, ma esclude le altre cause che conosce",
        no: nomeG ? "il suono non somiglia a «" + nomeG + "» (modello dei guasti)" : "il modello dei guasti riconosce un'altra causa" });
    }
    Object.keys(ev.f).forEach(function (fid) {
      var e = ev.f[fid]; if (!e || !FEAT[fid] || (e.w !== undefined && e.w < 0.6)) return;
      var p = pSi(c, fid), m = mix(function (o) { return pSi(o, fid); });
      var lr = e.v ? p / m : (1 - p) / (1 - m), txt = e.v ? FEAT[fid].si : FEAT[fid].no;
      items.push({ lr: lr, si: txt, no: txt });
    });
    return items;
  }
  // Per il registro dell'app (1.5.1): i fattori di ogni indizio per una causa, dal più influente.
  function contributi(veh, ev, id) {
    var c = CAUSE.filter(function (x) { return x.id === id; })[0];
    if (!c || c.altro) return [];
    return voci(c, veh, normEv(ev)).map(function (i) { return { lr: i.lr, testo: i.lr >= 1 ? i.si : i.no }; })
      .sort(function (a, b) { return Math.abs(Math.log(b.lr)) - Math.abs(Math.log(a.lr)); });
  }

  // ---------- famiglie: somma delle probabilità delle cause di ciascuna famiglia ----------
  // È quello che si può chiedere al solo suono: "freni" o "sospensioni" sì, "testina interna o esterna" no.
  // Risponde "non so" (sicura = false) se la famiglia in testa non arriva a SOGLIA_FAM o se dal suono non viene nessun indizio.
  var SOGLIA_FAM = 0.4;
  function famiglie(veh, ev) {
    ev = normEv(ev);
    var post = posterior(veh, ev), tot = {}, altro = 0;
    post.forEach(function (x) { if (x.c.altro) altro += x.p; else { var f = FAM_DI[x.c.id]; tot[f] = (tot[f] || 0) + x.p; } });
    var lista = FAMIGLIE.filter(function (f) { return tot[f.id] > 0; }).map(function (f) {
      var top = post.filter(function (x) { return FAM_DI[x.c.id] === f.id; }).sort(function (a, b) { return b.p - a.p; }).slice(0, 3).map(function (x) { return x.c.n; });
      return { id: f.id, nome: f.n, p: tot[f.id], cause: top };
    }).sort(function (a, b) { return b.p - a.p; });
    var haSuono = !!(ev.tipo || ev.andamento);
    lista.forEach(function (f) { f.prob = Math.round(f.p * 100); });
    return { famiglie: lista, altro: Math.round(altro * 100), sicura: haSuono && lista.length > 0 && lista[0].p >= SOGLIA_FAM, soglia: SOGLIA_FAM };
  }

  // ---------- diagnosi completa ----------
  function normEv(ev) {
    var f = ev.f || {};
    // l'andamento sostituisce la vecchia prova automatica "ha un ritmo regolare": contarle tutte e due vorrebbe dire contare due volte la stessa cosa
    if (ev.andamento && f.a_regolare) { f = Object.assign({}, f); delete f.a_regolare; }
    return { tipo: ev.tipo || null, zona: ev.zona || null, andamento: ev.andamento || null, f: f, guasti: ev.guasti || null, novita: typeof ev.novita === "number" ? ev.novita : null };
  }
  // Il calcolo passo per passo (1.6): la probabilità di una causa ricalcolata aggiungendo un indizio alla volta.
  // Ogni valore è una stima vera fatta con gli indizi messi fin lì, e l'ultimo è quello finale. L'ordine cambia i valori intermedi, non il finale.
  function percorso(veh, ev, id) {
    ev = normEv(ev);
    var cur = { tipo: null, zona: null, andamento: null, f: {}, guasti: null, novita: null }, passi = [];
    function segna(k, fid) {
      var x = posterior(veh, cur).filter(function (q) { return q.c.id === id; })[0];
      if (x) passi.push({ k: k, fid: fid || null, v: fid ? ev.f[fid].v : null, p: x.p });
    }
    segna("inizio");
    if (ev.tipo) { cur.tipo = ev.tipo; segna("tipo"); }
    if (ev.andamento) { cur.andamento = ev.andamento; segna("andamento"); }
    if (ev.zona) { cur.zona = ev.zona; segna("zona"); }
    var ids = Object.keys(ev.f).filter(function (k) { return ev.f[k] && FEAT[k]; });
    function debole(k) { return ev.f[k].w !== undefined && ev.f[k].w < 0.6; }
    ids.filter(function (k) { return !debole(k); }).forEach(function (k) { cur.f[k] = ev.f[k]; segna("f", k); });
    var deb = ids.filter(debole);
    if (deb.length) { deb.forEach(function (k) { cur.f[k] = ev.f[k]; }); segna("spente"); }
    if (probGuasti(veh, ev)) { cur.guasti = ev.guasti; cur.novita = ev.novita; segna("guasti"); }
    return passi;
  }
  function diagnosi(veh, ev) {
    ev = normEv(ev);
    var post = posterior(veh, ev).sort(function (a, b) { return b.p - a.p; });
    var altro = 0, show = [];
    post.forEach(function (x) {
      if (x.c.altro || show.length >= 6 || x.p < 0.03) altro += x.p;
      else show.push(x);
    });
    // percentuali intere che sommano a 100
    var raw = show.map(function (x) { return x.p * 100; }).concat([altro * 100]), base = raw.map(Math.floor);
    var left = 100 - base.reduce(function (s, v) { return s + v; }, 0);
    raw.map(function (v, i) { return [v - base[i], i]; }).sort(function (a, b) { return b[0] - a[0]; }).forEach(function (x) { if (left > 0) { base[x[1]]++; left--; } });
    var cause = show.map(function (x, i) {
      var s = spiega(x.c, veh, ev, post);
      return { id: x.c.id, nome: x.c.n, prob: base[i], gravita: x.c.g, torna: s.pro, non_torna: s.contro, verifica: x.c.ver };
    });
    cause.push({ id: "altro", nome: "Altro, non in elenco", prob: base[base.length - 1], gravita: "", torna: [], non_torna: [], verifica: "" });
    // urgenza
    var pFerma = 0, pAlta = 0;
    post.forEach(function (x) { if (x.c.u === "f") pFerma += x.p; if (x.c.g === "alta") pAlta += x.p; });
    var top = post[0], liv = pFerma >= 0.15 ? "fermati" : (pAlta >= 0.3 || (top && !top.c.altro && top.c.u === "p")) ? "presto" : "tranquillo";
    var testo = liv === "fermati" ? "Tra le cause possibili ce n'è una che può fare danni seri o mettere a rischio la sicurezza: non usare il veicolo finché non è stato controllato."
      : liv === "presto" ? "Non è un'emergenza, ma fallo controllare senza aspettare il prossimo tagliando. Fermati se il rumore peggiora in fretta o compaiono spie, vibrazioni forti o cambiamenti nella guida."
        : "Le cause più probabili non sono pericolose. Tienilo d'occhio e fallo sentire al prossimo controllo.";
    var nProve = (ev.tipo ? 1 : 0) + (ev.zona ? 1 : 0) + (ev.andamento ? 1 : 0) + (probGuasti(veh, ev) ? 1 : 0) + Object.keys(ev.f).filter(function (k) { return ev.f[k] && (ev.f[k].w === undefined || ev.f[k].w >= 0.6); }).length;
    var fiducia = nProve >= 6 && cause[0].prob >= 55 ? "alta" : nProve >= 3 ? "media" : "bassa";
    return { cause: cause, urgenza: { livello: liv, testo: testo }, fiducia: fiducia, prove: nProve, entropia: entropy(post) };
  }

  // ---------- prossime domande: massimo guadagno informativo atteso ----------
  function domande(veh, ev, n) {
    ev = normEv(ev);
    var post = posterior(veh, ev), H = entropy(post), out = [];
    function answered(fid) { var e = ev.f[fid]; return e && (e.w === undefined || e.w >= 0.6); }
    Object.keys(FEAT).forEach(function (fid) {
      var F = FEAT[fid];
      if (F.auto || !okVeicolo(F.v, veh) || answered(fid)) return;
      if (F.dopo && !(ev.f[F.dopo] && ev.f[F.dopo].v === 1)) return;
      var pYes = post.reduce(function (s, x) { return s + x.p * (x.c.altro ? 0.3 : pSi(x.c, fid)); }, 0), exp = 0;
      [1, 0].forEach(function (val) {
        var f2 = Object.assign({}, ev.f); f2[fid] = { v: val, w: 1 };
        exp += (val ? pYes : 1 - pYes) * entropy(posterior(veh, { tipo: ev.tipo, zona: ev.zona, andamento: ev.andamento, f: f2, guasti: ev.guasti, novita: ev.novita }));
      });
      out.push({ id: fid, tipo: "sn", testo: isMoto(veh) && F.qm ? F.qm : F.q, come: F.come || "", guadagno: H - exp });
    });
    if (!ev.zona) {
      var zs = zoneDi(veh), exp = 0;
      zs.forEach(function (z) {
        var e2 = { tipo: ev.tipo, zona: z.id, andamento: ev.andamento, f: ev.f }, zids = zs.map(function (q) { return q.id; });
        var pz = post.reduce(function (s, x) { return s + x.p * (x.c.altro ? 1 / zids.length : pZona(x.c, z.id, zids)); }, 0);
        exp += pz * entropy(posterior(veh, e2));
      });
      out.push({ id: "zona", tipo: "zona", testo: "Da dove sembra venire?", come: "", guadagno: H - exp });
    }
    return out.filter(function (q) { return q.guadagno > 0.02; }).sort(function (a, b) { return b.guadagno - a.guadagno; }).slice(0, n || 3);
  }

  // ---------- dall'audio alle prove ----------
  function daMisure(m) {
    if (!m || !m.eventi) return null;
    var g = (m.eventi.gruppi || []).filter(function (x) { return !x.probabile_segnale_elettronico && !x.possibile_disturbo && ((x.eventi >= 4 && x.volume_sul_fondo_db.mediana >= 8) || (x.eventi >= 2 && x.volume_sul_fondo_db.mediana >= 18)); })[0];
    var tone = (m.toni || []).filter(function (t) { return t.tipo === "stabile" && t.presenza >= 0.5 && t.sporgenza_db >= 12; }).sort(function (a, b) { return b.sporgenza_db - a.sporgenza_db; })[0];
    var d = {}, reg = null, f;
    if (g) {
      f = g.frequenza_hz;
      if (g.durata_tipica_ms >= 150 && g.tipo === "tonale") d = f > 2500 ? { fischio: 0.5, stridio: 0.3, cigolio: 0.2 } : { cigolio: 0.6, fischio: 0.25, stridio: 0.15 };
      else if (g.tipo !== "tonale") d = f < 400 ? { colpo: 0.7, battito: 0.2, vibra: 0.1 } : f < 2500 ? { battito: 0.4, tic: 0.3, sferra: 0.3 } : { tic: 0.5, sferra: 0.5 };
      else if (f < 250) d = { colpo: 0.6, battito: 0.3, vibra: 0.1 };
      else if (f < 600) d = { battito: 0.5, colpo: 0.25, tic: 0.25 };
      else if (f < 2500) d = { tic: 0.7, battito: 0.15, sferra: 0.15 };
      else d = { tic: 0.5, sferra: 0.4, stridio: 0.1 };
      if (g.ritmo_al_secondo && g.ritmo_al_secondo > 18) { d.sferra = (d.sferra || 0) + 0.3; d.vibra = (d.vibra || 0) + 0.2; }
      if (g.variabilita_intervalli !== null && g.eventi >= 6) reg = g.variabilita_intervalli < 0.2 ? { v: 1, w: 0.7 } : g.variabilita_intervalli > 0.4 ? { v: 0, w: 0.5 } : null;
    } else if (tone) {
      f = tone.hz;
      d = f < 150 ? { rombo: 0.6, ronzio: 0.3, vibra: 0.1 } : f < 1200 ? { ronzio: 0.7, rombo: 0.15, fischio: 0.15 } : f < 4000 ? { fischio: 0.7, ronzio: 0.2, stridio: 0.1 } : { fischio: 0.5, stridio: 0.5 };
    } else if (m.modulazione) d = { rombo: 0.6, fruscio: 0.25, vibra: 0.15 };
    else if (m.spettro) d = m.spettro.centroide_hz < 500 ? { rombo: 0.6, fruscio: 0.4 } : { fruscio: 0.8, fischio: 0.2 };
    else return null;
    // l'analisi può sbagliare: un quarto della massa resta distribuito su tutti i tipi
    var tot = 0, k; for (k in d) tot += d[k];
    var out = {}; TIPI_ID.forEach(function (id) { out[id] = 0.75 * ((d[id] || 0) / tot) + 0.25 / TIPI_ID.length; });
    var best = TIPI_ID.slice().sort(function (a, b) { return out[b] - out[a]; })[0];
    return { tipo: out, suggerito: best, regolare: reg, sicuro: !!(g || tone) };
  }
  // ---------- i due ascolti insieme: misure a regole (engine.js) + modello addestrato (yamnet.js) ----------
  // Chi decide il tipo di rumore dipende da quanto ciascuno è sicuro. Le soglie e l'affidabilità di ogni strada vengono da prove
  // su registrazioni reali etichettate (ESC-50): suoni puliti e gli stessi suoni sopra un rumore di motore. Vedi README, "Prove".
  //   1. il modello riconosce un suono preciso e netto            -> decide il modello
  //   2. le misure trovano colpi molto netti (26 dB sul fondo)    -> decidono le misure
  //   3. il modello riconosce un suono preciso ma debole          -> si moltiplicano le due opinioni (se le misure ne hanno una), con poca fiducia
  //   4. il modello sente solo "veicolo" (rombo, vibrazione)      -> nessuna prova: in un'auto c'è sempre, non dice quale rumore è anomalo
  var FONDO = { rombo: 1, vibra: 1 }, IMPULSIVI = { tic: 1, colpo: 1, battito: 1, sferra: 1 };
  var TAU_NETTO = 0.5, TAU_MIN = 0.1, DB_NETTI = 26, DURATA_MAX_MS = 40;
  var FIDUCIA = { modello_netto: 0.7, misure_nette: 0.55, misure_nette_concordi: 0.85, modello_debole: 0.4, modello_debole_concorde: 0.55 };
  function pulitaMisure(r) { var d = {}, tot = 0; TIPI_ID.forEach(function (id) { d[id] = Math.max(0, r.tipo[id] - 0.25 / TIPI_ID.length); tot += d[id]; }); for (var q in d) d[q] /= tot; return d; }
  // ---- dalla versione 1.2 il tipo lo propone un classificatore ADDESTRATO per quest'app (vedi yamnet.js) ----
  // y.tipi sono probabilità (media fra i tratti di 5 secondi della registrazione). "rombo" è il rumore normale di un veicolo e non conta
  // come indizio; y.altro è la probabilità che non sia un rumore meccanico (voci, versi, suonerie).
  // Come sono stati scelti i numeri (README, "Prove"): la soglia minima sulle pieghe 1-2 di ESC-50, verificata sulle pieghe 3-5;
  // la fiducia di ogni fascia è la quota di tipi giusti misurata sui suoni sopra un rumore di motore (il caso difficile), per difetto.
  //   - probabilità >= 0,4 (o >= 0,3 se le misure indicano lo stesso tipo)  -> decide il classificatore
  //   - altrimenti, se le misure trovano colpi molto netti e non sono voci   -> decidono le misure
  //   - altrimenti nessun indizio: il tipo lo sceglie chi usa l'app
  // Prima del classificatore la registrazione viene portata a un livello fisso (yamnet.js), quindi lui non sa più se era forte o debolissima:
  // in una registrazione quasi silenziosa (y.debole) il soffio del microfono gli sembra un ronzio. Lì ronzio e fruscio non vengono proposti.
  var P_MIN = 0.4, P_MIN_CONCORDI = 0.3, P_NETTO = 0.7, P_ALTRO = 0.5, FIDUCIA_MISURE_NETTE = 0.6, CONTINUI = { ronzio: 1, fruscio: 1 };
  function fiduciaTesta(ps, concordi) {
    if (concordi) return ps >= P_NETTO ? 0.9 : 0.65;
    return ps >= 0.95 ? 0.85 : ps >= P_NETTO ? 0.65 : ps >= 0.5 ? 0.5 : 0.35;
  }
  function fondeTesta(r, g, y) {
    var spec = null, ps = 0;
    TIPI_ID.forEach(function (id) { if (id === "rombo") return; var v = y.tipi[id] || 0; if (v > ps) { ps = v; spec = id; } });
    var rs = r && r.sicuro ? r.suggerito : null, conc = !!(spec && rs === spec), altro = y.altro || 0;
    var netti = !!(rs && IMPULSIVI[rs] && g && g.volume_sul_fondo_db && g.volume_sul_fondo_db.mediana >= DB_NETTI && g.durata_tipica_ms <= DURATA_MAX_MS);
    var out = { tipo: null, suggerito: null, sicuro: false, incerto: false, fiducia: 0, strada: 0, regolare: r ? r.regolare : null, prob: Math.round(ps * 100) / 100, concordi: conc };
    var base = {}, tot = 0;
    var soffio = !!(y.debole && spec && CONTINUI[spec]);
    if ((ps >= P_MIN || (conc && ps >= P_MIN_CONCORDI)) && !soffio) {
      out.strada = ps >= P_NETTO ? 1 : 3; out.suggerito = spec; out.fiducia = fiduciaTesta(ps, conc);
      TIPI_ID.forEach(function (id) { base[id] = id === "rombo" ? 0 : (y.tipi[id] || 0); tot += base[id]; }); TIPI_ID.forEach(function (id) { base[id] /= tot; });
    } else if (netti && altro < P_ALTRO) { out.strada = 2; out.suggerito = rs; out.fiducia = FIDUCIA_MISURE_NETTE; base = pulitaMisure(r); }
    else { out.strada = soffio && ps >= P_MIN ? 7 : altro >= P_ALTRO ? 6 : (y.tipi.rombo || 0) >= 0.4 ? 4 : 0; out.regolare = null; return out; }
    out.tipo = {}; TIPI_ID.forEach(function (id) { out.tipo[id] = out.fiducia * base[id] + (1 - out.fiducia) / TIPI_ID.length; });
    out.sicuro = true; out.incerto = out.fiducia < 0.5;
    if (!(IMPULSIVI[out.suggerito] && rs === out.suggerito)) out.regolare = null; // il ritmo vale solo se i colpi misurati sono il rumore scelto
    return out;
  }
  // ---- senza la testa addestrata (file dei pesi vecchio): la regola della versione 1.1, con la traduzione a mano delle 521 classi ----
  function fonde(r, g, y) { // r = daMisure(misure), g = gruppo principale di eventi, y = uscita di Yamnet.ascolta
    if (y && y.addestrato && y.tipi) return fondeTesta(r, g, y);
    var spec = null, ts = 0, back = null, tb = 0, t;
    if (y && y.tipi) TIPI_ID.forEach(function (id) { var v = y.tipi[id] || 0; if (FONDO[id]) { if (v > tb) { tb = v; back = id; } } else if (v > ts) { ts = v; spec = id; } });
    var rs = r && r.sicuro ? r.suggerito : null;
    var netti = !!(rs && IMPULSIVI[rs] && g && g.volume_sul_fondo_db && g.volume_sul_fondo_db.mediana >= DB_NETTI && g.durata_tipica_ms <= DURATA_MAX_MS);
    var out = { tipo: null, suggerito: null, sicuro: false, incerto: false, fiducia: 0, strada: 0, regolare: r ? r.regolare : null };
    var base = null, k;
    if (ts >= TAU_NETTO) { out.strada = 1; out.suggerito = spec; out.fiducia = FIDUCIA.modello_netto; }
    else if (netti) { out.strada = 2; out.suggerito = rs; out.fiducia = y && y.tipi && (y.tipi[rs] || 0) >= TAU_MIN ? FIDUCIA.misure_nette_concordi : FIDUCIA.misure_nette; }
    else if (ts >= TAU_MIN) { out.strada = 3; out.suggerito = spec; out.fiducia = FIDUCIA.modello_debole; }
    else { out.strada = tb >= TAU_MIN ? 4 : 0; out.regolare = null; return out; }
    // distribuzione "pulita" di chi ha deciso, poi diluita secondo l'affidabilità misurata di quella strada
    var pulitaR = function () { var d = {}, tot = 0; TIPI_ID.forEach(function (id) { d[id] = Math.max(0, r.tipo[id] - 0.25 / TIPI_ID.length); tot += d[id]; }); for (var q in d) d[q] /= tot; return d; };
    var pulitaY = function () { var d = {}, tot = 0; TIPI_ID.forEach(function (id) { d[id] = FONDO[id] ? 0 : Math.pow(y.tipi[id] || 0, 1.5); tot += d[id]; }); for (var q in d) d[q] /= tot; return d; };
    if (out.strada === 2) base = pulitaR();
    else if (out.strada === 3 && rs) { // due opinioni deboli: prodotto, così resta in piedi ciò su cui non si contraddicono
      var a = pulitaY(), b = pulitaR(), tot3 = 0, top = null; base = {};
      TIPI_ID.forEach(function (id) { base[id] = (a[id] + 0.05) * (b[id] + 0.05); tot3 += base[id]; });
      TIPI_ID.forEach(function (id) { base[id] /= tot3; if (top === null || base[id] > base[top]) top = id; });
      out.suggerito = top; out.fiducia = spec === rs ? FIDUCIA.modello_debole_concorde : FIDUCIA.modello_debole;
    } else base = pulitaY();
    out.tipo = {}; TIPI_ID.forEach(function (id) { out.tipo[id] = out.fiducia * base[id] + (1 - out.fiducia) / TIPI_ID.length; });
    out.sicuro = true; out.incerto = out.fiducia < 0.5;
    // la regolarità del ritmo vale come indizio solo se i colpi misurati sono davvero il rumore scelto
    if (!(IMPULSIVI[out.suggerito] && rs === out.suggerito)) out.regolare = null;
    return out;
  }
  function daAscolto(m, y) {
    var r = daMisure(m);
    var g = m && m.eventi ? (m.eventi.gruppi || []).filter(function (x) { return !x.probabile_segnale_elettronico && !x.possibile_disturbo; })[0] : null;
    var out = fonde(r, g, y && y.tipi ? y : null); out.avvisi = []; out.modello = "";
    if (!y || !y.tipi) { // modello non disponibile: restano le sole misure, come nella versione 1.0
      if (r && r.sicuro) { out.tipo = r.tipo; out.suggerito = r.suggerito; out.sicuro = true; out.fiducia = 0.5; out.incerto = false; out.strada = 5; }
      out.andamento = r && r.sicuro ? andamentoDa(m) : null;
      return out;
    }
    // andamento nel tempo: non quando il classificatore sente solo il veicolo, voci o soffio (strade 4, 6, 7)
    out.andamento = [4, 6, 7].indexOf(out.strada) >= 0 ? null : andamentoDa(m);
    var nomi = ((y.sostegno && out.suggerito && y.sostegno[out.suggerito]) || []).map(function (c) { return "«" + c.it + "»"; });
    var nomeTipo = out.suggerito ? ((TIPI.filter(function (t) { return t.id === out.suggerito; })[0] || {}).n || "").toLowerCase() : "";
    var somiglia = nomi.length ? " (gli somiglia a " + nomi.join(", ") + ")" : "";
    if (y.addestrato) {
      var pc = " (probabilità " + Math.round((out.prob || 0) * 100) + "%)";
      if (out.strada === 1) out.modello = "Il classificatore addestrato riconosce il tipo di rumore" + pc + (out.concordi ? " e le misure indicano la stessa cosa" : "") + somiglia + ": lo conto come " + nomeTipo + ".";
      else if (out.strada === 3 && !out.incerto) out.modello = "Il classificatore addestrato propende per un tipo" + pc + (out.concordi ? " e le misure indicano la stessa cosa" : ", senza esserne sicuro") + somiglia + ": lo conto come " + nomeTipo + ".";
      else if (out.strada === 3) out.modello = "Il classificatore addestrato è incerto" + pc + somiglia + ": lo conto come " + nomeTipo + " con poca fiducia. Correggi tu se non torna.";
      else if (out.strada === 2) out.modello = "Il classificatore addestrato non riconosce un tipo preciso, ma le misure trovano colpi molto netti: lo conto come " + nomeTipo + ".";
      else if (out.strada === 7) out.modello = "La registrazione è molto debole: il classificatore addestrato non distingue un ronzio o un fruscio vero dal soffio di fondo del microfono, quindi non lo uso come indizio. Scegli tu il tipo di rumore.";
      else if (out.strada === 6) out.modello = "Il classificatore addestrato non sente un rumore meccanico (somiglia a voci, versi o suonerie): non lo uso come indizio. Scegli tu il tipo di rumore.";
      else if (out.strada === 4) out.modello = "Il classificatore addestrato sente solo il rumore normale di un veicolo (motore, rotolamento): non lo uso come indizio. Scegli tu il tipo di rumore.";
      else out.modello = "Il classificatore addestrato non riconosce un tipo preciso: scegli tu il tipo di rumore.";
    }
    else if (out.strada === 1) out.modello = "Il modello addestrato riconosce un suono netto" + somiglia + ": lo conto come " + nomeTipo + ".";
    else if (out.strada === 2) out.modello = "Le misure trovano colpi molto netti" + (out.fiducia > 0.6 ? " e il modello addestrato concorda" + somiglia : "; il modello addestrato non li distingue dal fondo") + ": lo conto come " + nomeTipo + ".";
    else if (out.strada === 3 && !out.incerto) out.modello = "Modello addestrato e misure indicano la stessa cosa" + somiglia + ", ma il segnale è debole: lo conto come " + nomeTipo + ".";
    else if (out.strada === 3 && r && r.sicuro && r.suggerito === out.suggerito) out.modello = "Il segnale è debole e i due ascolti non concordano: tengo l'indicazione delle misure (" + nomeTipo + ") con poca fiducia. Correggi tu se non torna.";
    else if (out.strada === 3) out.modello = "Il modello addestrato sente qualcosa di debole" + somiglia + ": lo conto come " + nomeTipo + " con poca fiducia. Correggi tu se non torna.";
    else if (out.strada === 4) out.modello = "Il modello addestrato sente solo il rumore normale di un veicolo (motore, rotolamento): non lo uso come indizio.";
    else out.modello = "Il modello addestrato non riconosce un suono preciso.";
    var c = y.contesto || {};
    if (c.voce >= 0.5) out.avvisi.push("Si sente parlare: la voce confonde l'analisi, meglio registrare in silenzio.");
    if (c.musica >= 0.6) out.avvisi.push("Si sente musica: spegni la radio e registra di nuovo.");
    if (c.vento_mic >= 0.5) out.avvisi.push("C'è vento sul microfono: ripara il telefono dall'aria.");
    // con il classificatore addestrato l'audio arriva al modello già portato a un livello fisso: "molto debole" si legge dal livello misurato
    if (y.addestrato ? y.debole : (c.silenzio >= 0.9 && !out.sicuro)) out.avvisi.push("Il rumore è molto debole: avvicina il telefono al punto da cui viene.");
    return out;
  }
  function tipoScelto(id) { // scelta dell'utente: pesa molto, ma non è una certezza
    var out = {}; TIPI_ID.forEach(function (t) { out[t] = (t === id ? 0.85 : 0) + 0.15 / TIPI_ID.length; }); return out;
  }

  // ---------- dalla descrizione scritta alle prove (parole chiave) ----------
  var KW_F = {
    sterzo: /\b(sterz\w*|volante|manubrio|girando (a|il|lo)|giro (il|lo) (volante|sterzo|manubrio))/,
    frenata: /\b(fren\w*)/,
    buche: /\b(buc[ah]e?|doss[oi]|sconness\w*|pav[eé]|tombin\w*|sterrat\w*|rotaie)/,
    accel: /\b(acceler\w*|in ripresa|sotto sforzo|in salita|do gas|dando gas|apro il gas)/,
    rilascio: /\b(rilasc\w*|deceler\w*|rallent\w*|freno motore|chiudo il gas|tolgo il gas|in recupero)/,
    curva: /\b(curv[ae]|rotatori[ae]|rotond[ae]|tornant[ei])/,
    velocita: /\b(con la velocit[aà]|aumenta(ndo)? (di|la) velocit[aà]|pi[uù] vado veloce|in autostrada|ad alta velocit[aà]|sopra i? ?\d{2,3} ?(km|all))/,
    giri: /\b(giri( del)? motore|sale di giri|salendo di giri|con i giri|in folle)/,
    fermo: /\b(da ferm[oa]|a veicolo fermo|al minimo|in sosta|da parcheggiat\w*)/,
    freddo: /\b(a freddo|a motore freddo|la mattina|appena acces\w*|i primi minuti|quando fa freddo)/,
    avvio: /\b(all'accensione|all'avviamento|quando (la |lo )?(accendo|metto in moto)|alla messa in moto|appena la metto in moto)/,
    frizione: /\b(frizion\w*)/,
    partenza: /\b(in partenza|partendo|quando (ri)?parto|ripartenz\w*|allo spunto|stacco la frizione)/,
    clima: /\b(clima\w*|aria condizionata|ventola|riscaldamento)/,
    ricarica: /\b(in carica|ricaric\w*|colonnin\w*|wallbox|sotto carica|attaccat\w* alla presa)/,
    lento: /\b(passo d'uomo|a bassa velocit[aà]|piano piano|in parcheggio|in manovra|sotto i (20|30) ?(km|all))/,
    nuovo: /\b(da (qualche|pochi|un paio di) (giorn|settiman|mes)\w*|all'improvviso|di recente|ultimamente|prima non (c'era|lo faceva)|[eè] peggiorat\w*)/,
    stazionamento: /\b(freno (a mano|di stazionamento|elettrico)|metto (la )?p\b|in posizione p|epb)/,
    mani: /\b(vibra\w* (il|sul|nel|al) (volante|manubrio|pedale)|nelle mani|sul pedale|nel pedale)/
  };
  var KW_T = [
    ["tic", /\b(ticchett\w*|tic\b|tic tic|clic\w*|click\w*|tac tac|cricchett\w*)/], ["colpo", /\b(toc\b|colp[oi]\b|botta|botte\b|tonf\w*|clonk|clunk)/], ["battito", /\b(battit\w*|batte\b|martell\w*|picchiett\w*)/],
    ["cigolio", /\b(cigol\w*|scricchiol\w*|squitt\w*|cric\b)/], ["fischio", /\b(fischi\w*|sibil\w*)/], ["stridio", /\b(strid\w*|ferro su ferro|gratt\w*|raschi\w*)/],
    ["ronzio", /\b(ronz\w*|ulul\w*|lament\w*|whine)/], ["rombo", /\b(romb\w*|rimbomb\w*|rotolament\w*|boato)/], ["fruscio", /\b(frusc\w*|soffi\w*|sfreg\w*|strusci\w*)/],
    ["sferra", /\b(sferragl\w*|tintinn\w*|ferraglia|sbatacchi\w*|sbatte)/], ["vibra", /\b(vibra\w*|trem\w*)/]
  ];
  var KW_Z = [
    ["abitacolo", /\b(abitacolo|intern[oa]|cruscotto|plancia|dietro il volante|dal volante|dal manubrio)/], ["motore", /\b(motore|cofano)/], ["ruota", /\b(ruot[ae]|gomm[ae]|cerchi\w*)/],
    ["trasm", /\b(catena|corona|pignone|variatore|trasmissione)/], ["sotto", /\b(da sotto|sotto (la|l'|il|lo) ?(macchina|auto|moto|scocca|pianale))/], ["ant", /\b(davanti|anterior\w*|avantreno)/], ["post", /\b(dietro|posterior\w*|retrotreno)/]
  ];
  function leggiDescrizione(text, veh) {
    var t = " " + String(text || "").toLowerCase().replace(/\s+/g, " ") + " ", out = { tipo: null, zona: null, f: {} };
    Object.keys(KW_F).forEach(function (fid) {
      if (!okVeicolo(FEAT[fid].v, veh)) return;
      var m = KW_F[fid].exec(t); if (!m) return;
      var before = t.slice(Math.max(0, m.index - 28), m.index);
      var neg = /\b(non|mai|n[eé]|senza)\b[^.,;:!?]*$/.test(before);
      out.f[fid] = neg ? 0 : 1;
    });
    if (/\b(da sempre|(l'ha|lo ha|lo fa) sempre fatto|fin da nuov[ao]|da quando l'ho (comprat|pres)\w*)/.test(t)) out.f.nuovo = 0;
    if (out.f.sterzo === 1 && out.f.fermo === 1 && okVeicolo(FEAT.sterzo_fermo.v, veh)) out.f.sterzo_fermo = 1;
    for (var i = 0; i < KW_T.length; i++) if (KW_T[i][1].test(t)) { out.tipo = KW_T[i][0]; break; }
    var zs = zoneDi(veh).map(function (z) { return z.id; });
    for (i = 0; i < KW_Z.length; i++) if (zs.indexOf(KW_Z[i][0]) >= 0 && KW_Z[i][1].test(t)) { out.zona = KW_Z[i][0]; break; }
    return out;
  }

  // ---------- riepilogo per il tecnico ----------
  function riepilogo(veh, ev, diag, firma, descrizione) {
    var L = [], vn = (VEICOLI.filter(function (v) { return v.id === veh; })[0] || {}).n || "", si = [], no = [];
    Object.keys(ev.f || {}).forEach(function (fid) { var e = ev.f[fid]; if (!e || !FEAT[fid] || FEAT[fid].auto || (e.w !== undefined && e.w < 0.6)) return; (e.v ? si : no).push(e.v ? FEAT[fid].si : FEAT[fid].no); });
    L.push("VEICOLO: " + vn);
    if (descrizione) L.push("DESCRIZIONE: " + descrizione);
    if (firma) L.push("MISURATO SULL'AUDIO: " + firma);
    if (si.length) L.push("QUANDO SUCCEDE: " + si.join("; ") + ".");
    if (no.length) L.push("QUANDO NON SUCCEDE: " + no.join("; ") + ".");
    if (ev.zona) L.push("ZONA: " + ((ZONE.filter(function (z) { return z.id === ev.zona; })[0] || {}).n || ""));
    var tg = testoGuasti(veh, ev); if (tg) L.push("DAL SUONO: " + tg.split(". Addestrato")[0].replace("Modello dei guasti", "modello dei guasti") + ".");
    if (diag) L.push("CAUSE STIMATE: " + diag.cause.filter(function (c) { return c.prob >= 5; }).map(function (c) { return c.nome + " " + c.prob + "%"; }).join("; ") + ".");
    L.push("(Stima fatta con Orecchio meccanico: non sostituisce un controllo.)");
    return L.join("\n");
  }
  function fraseTecnico(ev, diag) {
    var si = [], no = [];
    Object.keys(ev.f || {}).forEach(function (fid) { var e = ev.f[fid]; if (!e || !FEAT[fid] || FEAT[fid].auto || (e.w !== undefined && e.w < 0.6)) return; (e.v ? si : no).push(e.v ? FEAT[fid].si : FEAT[fid].no); });
    var best = ev.tipo ? Object.keys(ev.tipo).sort(function (a, b) { return ev.tipo[b] - ev.tipo[a]; })[0] : null;
    var nome = best ? (TIPI.filter(function (t) { return t.id === best; })[0] || {}).n : "Rumore";
    var s = nome + (si.length ? ": " + si.join(", ") : "") + ".";
    if (no.length) s += " Invece " + no.slice(0, 3).join(", ") + ".";
    var top = diag && diag.cause.filter(function (c) { return c.id !== "altro"; }).slice(0, 2).map(function (c) { return c.nome.toLowerCase(); });
    if (top && top.length) s += " Chiedo di controllare " + top.join(" e, se non è quello, ") + ".";
    return s;
  }

  var api = { ANDAMENTI: ANDAMENTI, FAMIGLIE: FAMIGLIE, andamentoDa: andamentoDa, famiglie: famiglie, TIPI: TIPI, ZONE: ZONE, VEICOLI: VEICOLI, FEAT: FEAT, CAUSE: CAUSE, zoneDi: zoneDi, causeDi: causeDi, okVeicolo: okVeicolo, isMoto: isMoto,
    diagnosi: diagnosi, domande: domande, daMisure: daMisure, daAscolto: daAscolto, fonde: fonde, tipoScelto: tipoScelto, leggiDescrizione: leggiDescrizione, riepilogo: riepilogo, fraseTecnico: fraseTecnico, probGuasti: probGuasti, fiduciaNovita: fiduciaNovita, testoGuasti: testoGuasti, GUASTI: GUASTI, contributi: contributi, percorso: percorso, version: "1.6.0" };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.KB = api;
})(typeof self !== "undefined" ? self : this);
