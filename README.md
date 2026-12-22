# Orecchio meccanico

App installabile (PWA) per auto e moto: registri un rumore, tocchi quando succede, e ottieni una stima delle cause con le probabilità.
Funziona sul telefono, anche senza rete. Nessun abbonamento, nessuna chiave, nessun server: l'audio non lascia mai il telefono.

## Come funziona

1. **Misura del suono** (`engine.js`, regole scritte a mano). Spettrogramma, sottrazione del rumore di fondo, ricerca di colpi e ticchettii, ritmo e regolarità, note stabili, armoniche, pulsazioni. Riconosce e scarta i bip elettronici e le frequenze dove la registrazione è vuota perché compressa.
2. **Ascolto con un modello addestrato** (`yamnet.js` + `models/yamnet.bin`). Ha due parti. La prima è YAMNet, una rete neurale di Google addestrata su oltre un milione e mezzo di spezzoni audio a riconoscere 521 tipi di suono: qui trasforma ogni secondo di registrazione in un'"impronta" di 1024 numeri e dice se ci sono voce, musica o silenzio. La seconda, dalla versione 1.2, è un classificatore **addestrato apposta per quest'app**: legge le impronte e dice che *tipo* di rumore c'è fra nove (ticchettio, colpo, cigolio, stridio, fischio, ronzio, rombo, fruscio, sferragliamento) più "altro" (voci, versi, suonerie). Ha imparato da 12.560 esempi ricavati da registrazioni reali (ESC-50) rese difficili apposta: volume basso, come in un abitacolo, e rumore di veicolo sotto. Prima di ascoltare porta ogni registrazione allo stesso livello, così il giudizio non dipende da quanto forte ha registrato il telefono. Tutto gira sul telefono (3,9 MB, nessuna libreria). Non conosce i guasti.
3. **I due ascolti insieme** (`kb.js`, funzione `daAscolto`). Il classificatore propone un tipo solo sopra una soglia di probabilità, e l'indizio pesa quanto quella fascia si è dimostrata affidabile nelle prove; pesa di più se le misure del punto 1 indicano lo stesso tipo. Se sente solo il rumore normale di un veicolo, oppure voci, non propone niente e l'app chiede a te. Quello che scegli tu vale sempre di più.
4. **Stima delle cause** (`kb.js`, regole scritte a mano). Una base di 53 guasti tipici (auto termiche, ibride, elettriche, moto, scooter) e un classificatore bayesiano: ogni causa ha una frequenza di partenza e, per ogni indizio (tipo di suono, zona, sterzando, frenando, con la velocità...), la probabilità di osservarlo. Le domande proposte sono quelle che riducono di più l'incertezza.
5. **IA sul telefono, facoltativa** (`llm.js` + `vendor/web-llm-0.2.89.js`). Un modello linguistico piccolo, scaricato una volta, che legge la descrizione scritta e spiega il risultato a parole. Le percentuali restano quelle del punto 4. Richiede WebGPU: se il telefono non lo ha, l'app lo dice e continua senza. Dalla 1.5.1 i modelli sono Qwen 3.5 2B (consigliato), Gemma 4 E2B e Qwen 3.5 0.8B.
6. **Registro** (dalla 1.5.1). In fondo alla pagina, la scheda *Registro* mostra in ordine che cosa fa l'app: misure sul suono, risposta di YAMNet con tempi e probabilità, come il suono diventa un indizio, parole chiave lette nella descrizione, indizi usati con la loro fonte, percentuali delle cause e quanto ogni indizio ha spinto la prima, uso dell'IA (modello, tempi, che cosa ha letto). Resta solo in memoria; *Copia* lo mette negli appunti.

Il classificatore riconosce il *tipo* di rumore, non il guasto. Per riconoscere i guasti dal suono servirebbero centinaia di registrazioni etichettate per ogni guasto, e gli archivi pubblici che ho trovato sono piccoli o non scaricabili da dove l'app è stata costruita (OtoMobile: 65 registrazioni ad accesso ristretto; Car Diagnostics Dataset: 949 file, solo motore e freni). Perciò la causa esce dalle tue risposte e dalle regole del punto 4, che ho scritto a mano da conoscenza generale di meccanica. Sono stime ragionate, non una perizia.

## Prove fatte (versione 1.2)

Tutte su registrazioni reali, nessuna generata al computer. I numeri della tabella vengono da registrazioni che il classificatore non ha mai visto in addestramento e che non sono servite a scegliere le soglie.

| Che cosa | Con che cosa | Versione 1.1 | Versione 1.2 |
| --- | --- | --- | --- |
| Tipo di rumore, suoni netti | 384 registrazioni di ESC-50, 16 tipi di suono (tic di orologio, bussate, cigolii, seghe, sirene, vento...) | propone un tipo nel 99% dei casi; quando lo propone è giusto nel 77%; giusti sul totale 76% | propone nel 92%; giusto nel 92%; sul totale 84% |
| Tipo di rumore, lo stesso suono sopra un rumore di motore | 480 miscele con registrazioni di motori | propone nell'89%; giusto nel 47%; sul totale 42% | propone nel 67%; giusto nel 72%; sul totale 49% |
| Solo rumore di veicolo (non c'è niente da trovare) | 96 registrazioni di motore, aereo, treno, lavatrice | propone comunque un tipo nel 79% dei casi | nel 30% |
| Voci, tosse, pianto (non è un rumore meccanico) | 72 registrazioni | propone un tipo nel 68% | nell'1% |
| Causa, dato il sintomo | 18 indicazioni "sintomo → causa" prese da guide pubblicate (AAA, RAC, Geico, Carfax, Nationwide, eBay Motors e altre) | la causa della guida è prima in 16 casi, tra le prime tre in 18 | invariato |

Come è stato addestrato e misurato il classificatore:

- È una regressione logistica sopra le impronte di YAMNet (media e massimo di 9 finestre, circa 5 secondi). Gli esempi vengono da 1.400 registrazioni di ESC-50 di 35 classi, ciascuna ripetuta a volumi diversi (fino a 50 dB sotto il massimo) e mescolata a rumore di motore, aereo, treno, vento o pioggia con il suono da 6 dB sotto a 15 dB sopra il fondo.
- ESC-50 è diviso dai suoi autori in 5 parti ("pieghe"). Ogni registrazione è stata giudicata da un classificatore addestrato sulle altre quattro, e suono e rumore di fondo di una miscela vengono sempre dalla stessa parte. La regolarizzazione e la soglia minima di probabilità (0,4) sono state scelte sulle pieghe 1-2; la tabella riporta le pieghe 3-5. La scorciatoia "0,3 se le misure concordano" è stata aggiunta dopo e regge in entrambe le parti (5 casi giusti su 5 e 17 su 19).
- Il classificatore installato nell'app è addestrato su tutte e cinque le parti (12.560 esempi).
- Nell'app, e in tutte le prove della tabella, la registrazione arriva al classificatore a livello normalizzato: la parte sopra 125 Hz (sotto YAMNet non vede niente, e in abitacolo lì c'è quasi tutta l'energia) viene portata a -28 dBFS, il centro dei livelli usati in addestramento, con un guadagno massimo di 40 dB.
- I pesi dell'indizio ("fiducia") sono tarati su tutte e cinque le parti: non cambiano quali risposte vengono date, solo quanto contano. Sulle pieghe 3-5, sopra un motore: quando l'app scrive "incerto" il tipo è giusto nel 30% dei casi, nella fascia media nel 50-81%, in quella alta nell'83-96%.

Come leggere i numeri:

- La versione 1.2 **risponde meno spesso e sbaglia molto meno**. Sopra un rumore di motore la 1.1 proponeva quasi sempre un tipo ed era giusto una volta su due; la 1.2 tace in un caso su tre e, quando parla, è giusta in 7 casi su 10. Quando tace chiede a te di scegliere il tipo.
- Sopra un motore il risultato dipende molto da quale motore c'è sotto: sulle pieghe 1-2 i giusti sul totale sono il 71%, sulle 3-5 il 49% (tutte insieme: 57%, contro il 46% della 1.1). Le registrazioni di motore sono solo 8 per piega.
- Con il conteggio usato nel README della 1.1 (le 20 classi insieme, 480 registrazioni) si passa dal 70% al 71%: lì il "non propongo niente" sul solo rumore di motore contava come errore, mentre è la risposta voluta. Per questo ora quelle 96 registrazioni hanno una riga a parte.
- Suono netto ma con un fondo debole sotto (25 dB più basso), cioè una buona registrazione vera senza silenzio digitale: il solo classificatore propone un tipo nel 90% dei casi ed è giusto nell'88%.
- **Il volume della registrazione non conta più.** Senza normalizzare il livello, la seconda registrazione dell'auto da cui è nato il progetto cambiava risposta con 3 dB di differenza (da "colpo" a "solo rumore di veicolo"): in abitacolo il telefono registra piano e quasi tutta l'energia sta sotto i 125 Hz. Ora la stessa registrazione, da 12 dB più piano a 18 dB più forte, dà lo stesso risultato (provato sulle due registrazioni dell'auto; su una di cinghia, già forte, fino a 12 dB più piano). Sulle prove della tabella la normalizzazione sposta i numeri di due punti al massimo.
- Se la registrazione è quasi silenziosa (sotto -60 dBFS sopra i 125 Hz) l'app avvisa, e ronzio e fruscio non vengono proposti: amplificato, il soffio del microfono sembra un ronzio (provato con rumore bianco). Questa soglia è una cautela, non è tarata su registrazioni vere.
- Registrazioni lunghe (15 secondi, costruite accostando tre registrazioni di motore): l'app divide in tratti di 5 secondi e fa la media dei giudizi. Numeri del solo classificatore, senza le misure: con solo motore propone un tipo nel 12-19% dei casi (prendendo il tratto più convinto sarebbe stato il 53-54%). Se il rumore dura tutta la registrazione risponde nel 70-93% dei casi ed è giusta nell'87-91%; se dura solo 5 secondi su 15 risponde nel 39-65% ed è giusta nell'83-91%. Conviene registrare mentre il rumore c'è.
- Provato e scartato: togliere il fondo stazionario dallo spettrogramma prima della rete. Peggiora (sui suoni netti dall'80% al 45-58% con la traduzione a mano).
- I suoni di ESC-50 non sono guasti d'auto: misurano se l'app distingue un ticchettio da un cigolio o da un fruscio, non se riconosce un guasto.
- "Battito" e "vibrazione" il classificatore non li conosce (mancano esempi): possono venire solo dalle misure o da te. "Rombo" per lui è il rumore normale del veicolo e non viene mai proposto.
- 23 registrazioni reali di guasti (freni consumati, cinghia, minimo irregolare, avviamento): non hanno un'etichetta del tipo di rumore, quindi niente percentuali. Due fatti: le 5 di avviamento fallito (due sono identiche) ora ricevono tutte lo stesso tipo, stridio; con la 1.1 uscivano colpo per due, sferragliamento incerto per due, niente per una. Le 3 di cinghia consumata ricevono tutte stridio (con la 1.1: sferragliamento o fruscio, sempre incerti). Di 4 motori al minimo regolare, 3 ricevono "solo rumore normale di un veicolo" (con la 1.1 erano 2).
- Sulle due registrazioni dell'auto da cui è nato il progetto il classificatore riconosce un ticchettio (probabilità 94% nella prima, 73% nella seconda, più lunga e con più rumore attorno) e le misure indicano la stessa cosa.
- Nessuna prova è stata fatta su telefoni veri: tempi di calcolo e resa dei microfoni restano da verificare.

Dati usati per addestrare e provare, non inclusi nell'app: ESC-50 (K. J. Piczak, licenza CC BY-NC 3.0) e, solo per provare, i campioni del *Car Diagnostics Dataset* pubblicati nel repository `jlacsam/cardiag`.

## Modello dei guasti (versione 1.3)

Dalla versione 1.3 c'è un secondo classificatore addestrato, che dal suono riconosce alcuni **guasti** e non solo il tipo di rumore. Conta solo quando le caselle dicono in che situazione succede, e solo per le auto:

| Situazione (casella) | Che cosa distingue | Veicoli |
| --- | --- | --- |
| Frenando | pastiglie consumate / freni normali | auto benzina, diesel, ibride, elettriche |
| Anche da fermo o Segue i giri | olio basso, servosterzo, cinghia dei servizi / minimo normale | auto benzina, diesel, ibride |
| Solo all'accensione | accensione difettosa, batteria scarica / avviamento normale | auto benzina, diesel, ibride |

**Dati.** *Car Diagnostics Dataset* (Kaggle, Malak Ragaie): 1.386 file WAV. Ne uso 949, quelli con un guasto solo; gli altri 437 sono miscele di più guasti. Ogni file dura 1,5 secondi (1,7 all'avviamento). Le fonti dichiarate sono YouTube e Pond5, un archivio di effetti sonori; la licenza non è indicata.

**Controllo dei doppioni.** Nessun file è doppio, ma molti sono pezzi della stessa registrazione: nelle classi dei freni e dell'avviamento ci sono pezzi con campioni identici in comune, e al minimo ci sono spettri quasi uguali (96 dei 264 file di «minimo normale» sembrano venire da un'unica registrazione). Li ho riuniti in 483 gruppi; nelle prove un gruppo sta tutto in addestramento o tutto in prova.

**Come è fatto.** Regressione logistica sulle impronte di YAMNet (media e massimo di 2 finestre), addestrata sui 949 file più 2 copie di ciascuno con rumore di motore, vento, pioggia, treno o aereo sotto (da 0 a 15 dB). Per una registrazione più lunga l'app fa la media su tutte le coppie di finestre vicine. Dentro la situazione scelta, i punteggi diventano probabilità (temperatura 1,34, tarata sulle prove con rumore).

**Prove** (5 parti divise per gruppi; media delle quote giuste per classe):

| Situazione | Classi | A caso | Divisione a caso dei file (gonfiata) | Per gruppi, suono pulito | Con rumore 6 dB sotto | Con rumore alla pari |
| --- | --- | --- | --- | --- | --- | --- |
| Frenata | 2 | 50% | 81% | 82% | 80% | 74% |
| Minimo | 4 | 25% | 86% | 81% | 77% | 67% |
| Avviamento | 3 | 33% | 77% | 74% | 74% | 60% |

Effetto sulla classifica delle cause, con la casella della situazione e il suono con rumore 6 dB sotto: il guasto giusto è primo nel 56% dei casi invece del 35% con le sole caselle, e fra i primi tre nel 73% invece del 65%. Sulle registrazioni senza guasto, una causa che il modello conosce finisce prima nel 36% dei casi in frenata invece del 100%, e nel 15% al minimo invece del 100%.

**Prudenza nell'app.** L'indizio del modello è dimezzato (esponente 0,5) e le sue probabilità sono mescolate al 20% con quelle uniformi: anche quando il modello è sicurissimo, il rapporto fra due cause cambia al massimo di circa 3 volte in frenata e 4 al minimo. Le cause che il modello non conosce sono trattate come la sua classe «normale». Il risultato compare sotto la classifica («Modello dei guasti…») e nel riepilogo per l'officina.

**Limiti.**

- Tutte le prove sono su registrazioni dello stesso archivio: nessuna prova su telefoni in abitacolo né su guasti confermati da un meccanico. Il raggruppamento dei pezzi può non aver trovato tutte le parentele, quindi i numeri possono essere ancora un po' ottimisti.
- Le etichette vengono da YouTube e Pond5 e non sono verificate.
- Il servosterzo al minimo è il caso più debole: senza la casella «Sterzando» resta fuori dalle prime tre nella maggior parte dei casi.
- Moto e scooter non sono coperti; per le elettriche solo i freni (vedi anche la versione 1.4).
- Olio basso è collegato alla causa «Punterie o gioco valvole», la cui verifica dice di controllare l'olio; accensione difettosa è una causa nuova, «Accensione: candele, bobine o cavi».

## Auto elettrica e rilevatore (versione 1.4)

**Regole nuove per l'elettrica.** Cause aggiunte: freni a tamburo posteriori, dischi arrugginiti per poco uso, motorino del freno di stazionamento elettrico, cuscinetti del motore elettrico o del riduttore. Suoni normali riconosciuti dalle domande: relè dell'alta tensione, avviso per i pedoni (AVAS), caricatore e raffreddamento in ricarica. Domande nuove: «In ricarica», «solo a passo d'uomo», «col freno di stazionamento» e, per tutti i veicoli, «È un rumore nuovo?», che separa i suoni normali dai guasti. Ora l'auto elettrica ha 34 cause, prima 27.

**Quanto riconosce ogni causa (simulazione).** Prova fatta con utenti simulati che rispondono come da manuale e un tipo di rumore giusto 6 volte su 10. I numeri sono ottimisti: il caso reale è più sporco. In media, la causa giusta è tra le prime tre nel 31% dei casi con il solo suono, nel 54% aggiungendo la zona e nell'81% dopo cinque domande. Dopo cinque domande è prima nel 57% dei casi. Esempi dopo cinque domande, primo posto e prime tre:

| Causa | Primo posto | Prime tre |
|---|---|---|
| Giunto omocinetico | 84% | 88% |
| Contatto spiralato | 78% | 92% |
| Supporto ammortizzatore | 76% | 90% |
| Biellette | 57% | 90% |
| Ammortizzatore | 54% | 87% |
| Braccetti | 43% | 77% |
| Tamburi | 19% | 48% |
| Cuscinetti del motore | 28% | 53% |
| Molla rotta | 15% | 55% |

**Rilevatore «non è un guasto che conosco».** Per ogni coppia di finestre misura quanto il suono è lontano dalle 949 registrazioni con cui è stato addestrato il modello dei guasti. Usa la distanza media dai 5 esempi più vicini, in una PCA sbiancata a 32 dimensioni, e prende la mediana fra le coppie. Sotto la prima soglia il modello dei guasti conta pieno; sopra la seconda non conta e l'app lo dice; in mezzo conta in proporzione. Le soglie sono il 90° e il 95° percentile dei suoni noti mai visti, con rumore a +6 dB. Prove per gruppi:

- Guasti noti accettati: 93% puliti, 95% con rumore a +6 dB, 90% a 0 dB.
- Suoni comuni di ESC-50 (240) segnalati come sconosciuti: 61%.
- Suoni d'auto che non conosce segnalati: pochi. Dai video di prova 1 pezzo su 14 (giunto sferico); registrazioni di elettriche Chalmers 6 su 22, avviso per i pedoni 0 su 10. Il clic dello sterzo dell'utente è segnalato solo con tutte le finestre, come fa l'app.
- In sintesi: riconosce bene «non è un rumore d'auto», male «è un guasto d'auto che non conosco», perché tutti i rumori d'auto si somigliano per lui.

**Provato e non messo.** Un riconoscitore dell'avviso per i pedoni addestrato su 20 registrazioni: riconosce le auto dello stesso archivio Chalmers (A, B, C) ma non quelle di un altro laboratorio (probabilità 0,05-0,27). Non è affidabile, quindi l'avviso per i pedoni si riconosce dalle domande.

**Che cosa manca.** Per giunti, biellette, supporti, cuscinetti e sterzo non esistono registrazioni aperte con licenza chiara. Il loro riconoscimento si basa sul tipo di rumore e sulle risposte, non su un modello addestrato su quei guasti.

## Dal solo suono, archivio degli esempi, nuova base provata (versione 1.5)

**Andamento nel tempo.** Un indizio nuovo che viene solo dall'audio, senza domande: com'è fatto il rumore nel tempo. Quattro casi, letti dalle misure di `engine.js`:

- colpi a ritmo regolare (qualcosa che gira: valvole, giunto, sasso nel battistrada);
- colpi isolati o irregolari (sospensioni, sterzo, plastiche);
- suono continuo (fischio, ronzio, sibilo);
- suono che pulsa (vibrazione o «wow-wow» legati alla ruota).

Ogni causa ha i suoi pesi, scritti a mano come per il tipo di suono. L'indizio pesa la metà degli altri, perché in parte ripete il tipo di suono, e prende il posto della vecchia prova «ha un ritmo regolare» invece di sommarsi. Non si usa quando il classificatore sente solo il veicolo, voci o soffio.

**Famiglie.** Le 61 cause sono divise in 9 famiglie: sospensioni e sterzo, freni, ruote, trasmissione, motore, cinghia e accessori, scarico, impianto dell'elettrica, abitacolo. Il riquadro «Dal solo suono» somma le probabilità per famiglia usando solo gli indizi venuti dall'audio, cioè tipo di suono e andamento. Se la famiglia in testa non arriva al 40%, l'app scrive che dal solo suono non riesce a dirlo. Il componente preciso resta compito delle domande e dell'officina.

**Archivio degli esempi** (`archivio.js`).

- Quando sai che cos'era il rumore, meglio se confermato da un meccanico, salvi l'esempio sul telefono: impronta del suono (media e massimo delle impronte di YAMNet), diagnosi, veicolo e risposte. L'audio si salva solo se lo chiedi.
- Le registrazioni nuove vengono confrontate con quelle salvate («Somiglia all'esempio del…»). È solo un'indicazione e non entra nelle percentuali.
- Su ESC-50 la registrazione più simile è della stessa categoria nell'83% dei casi con suoni puliti e nel 63% con un motore sotto (a caso sarebbe il 3%). Però un valore di somiglianza più alto non vuol dire più affidabile, e su guasti veri non è ancora misurato.
- *Esporta* produce un file JSON (`orecchio-esempi`) da dare a chi vuoi. È il modo previsto per raccogliere registrazioni con una diagnosi vera e riaddestrare i modelli.

**Nuova base di ascolto: provata e non attivata.** EfficientAT è una famiglia di MobileNetV3 addestrate su AudioSet (licenza MIT). Il confronto con YAMNet è stato fatto così:

- stesse registrazioni di ESC-50 e stesse miscele con rumore di veicolo per tutte le basi;
- stessa normalizzazione del livello;
- stessa testa a 10 classi;
- regolarizzazione scelta sulle pieghe 1-2; i numeri sono delle pieghe 3-5 (`ml/confronto_basi.py`, `ml/confronto_valuta.py`, `ml/confronto_insieme.py`).

| Base del tipo di rumore | Suoni netti, giusti sul totale | Sopra un motore, giusti sul totale | Solo veicolo: propone comunque | Voci: propone comunque |
|---|---|---|---|---|
| YAMNet (quella dell'app) | 80,7% | 55,3% | 35,4% | 4,2% |
| EfficientAT mn05 (1,9 MB) | 85,9% | 71,4% | 37,5% | 2,8% |
| EfficientAT mn10 (6,4 MB) | 87,8% | 77,1% | 34,4% | 0,0% |
| Media YAMNet + mn05 | 87,5% | 69,7% | 38,5% | 3,5% |
| Media YAMNet + mn10 | 85,9% | 70,3% | 29,2% | 3,5% |

I numeri di YAMNet sono un po' diversi da quelli della 1.2 perché le miscele di prova sono nuove (suono a 0 e +6 dB sopra un motore, ricavate dagli originali a 44,1 kHz).

Su ESC-50 EfficientAT vince nettamente. Sulle due sole registrazioni vere in abitacolo con il tipo noto, quelle dell'auto da cui è nato il progetto (ticchettio), succede il contrario:

| Registrazione | YAMNet | mn05 | mn10 |
|---|---|---|---|
| Prima | ticchettio 94% | ticchettio 70% | cigolio 86% |
| Seconda | ticchettio 75% | colpo 100% | colpo 60% |

Due registrazioni sono poche, ma vanno nella direzione opposta a ESC-50: il passaggio da suoni da laboratorio a un'auto vera conta più della rete. Per questo la base resta YAMNet. La rete EfficientAT è comunque pronta in `ml/eat/`: riscritta in JavaScript, con uscita uguale a PyTorch (coseno 0,99998) e circa 40 ms a finestra sul computer per mn05. Si riprova appena ci sono registrazioni d'auto etichettate. Come attivarla per una prova: `ml/eat/LEGGIMI.md`.

**Provato e scartato: CLAP.** È un modello audio-testo (LAION, Apache 2.0) che confronta il suono con frasi scritte, senza addestramento. Su ESC-50 riconosce il tipo nel 75% dei suoni puliti. Sulle 9 clip di prova dei componenti (braccio, testina, disco…) mette la famiglia giusta al primo posto 2 volte su 9 e il componente giusto 0 volte su 9. Pesa 745 MB: non adatto.

**Le 9 clip di prova.** Un file con 9 rumori di componenti, quasi tutti di sospensioni e sterzo. L'analisi è stata fatta prima di conoscere le etichette. Risultati:

- Componente giusto al primo posto: 0 su 9, senza domande. Su questi componenti non esiste un modello addestrato.
- Famiglia giusta al primo posto: 5 su 9 senza l'andamento, 7 su 9 con l'andamento.
- Questi numeri non provano niente. Le etichette sono ormai note, quindi non è più una prova alla cieca. E 8 clip su 9 sono della stessa famiglia, che è già prima con le sole frequenze di partenza. Serve una prova cieca con famiglie diverse.

**Strumenti per i dati** (non fanno parte dell'app):

- `ml/freesound_api.py` scarica suoni dall'API ufficiale di Freesound, solo con licenza CC0 o CC BY, con autore e licenza registrati. Serve una chiave gratuita personale nella variabile `FREESOUND_TOKEN`.
- `ml/etichetta.html` serve per ascoltarli e segnare a orecchio il tipo di rumore e la parte dell'auto.

Sono il passo prima di rifare il confronto delle basi su suoni d'auto veri.

## Versione 1.6.0: pagina più semplice, calcolo in vista

- **Tre passi**: veicolo, registrazione, racconto. Le caselle, il grafico del suono, l'IA, l'archivio e il registro sono in riquadri chiusi.
- **Risultato breve**: una frase, le prime tre cause (le altre si aprono con un tasto che ne dice il peso totale) e una sola domanda alla volta.
- **«Come ci sono arrivato»**: dice che cosa hanno fatto l'IA che ascolta, l'IA che legge e il calcolo. Se l'IA che legge ha aggiunto indizi, mostra la percentuale rifatta senza di essi.
- **Il calcolo, un indizio alla volta** (`KB.percorso`): ogni riga è la stima vera con gli indizi messi fin lì, con la fonte (tu, testo, suono, IA). L'ordine cambia i valori intermedi, non il risultato.
- **Correzione**: se l'IA va in errore, il motore viene scartato e al tentativo dopo si ricarica.
- Il metodo di stima non è cambiato. Prove nuove: `ui_test.py` (14 controlli), `percorso_test.js` (12).

## Versione 1.5.1: registro e modelli dell'IA aggiornati

- **Registro**: nuova scheda in fondo alla pagina, descritta al punto 6 di «Come funziona». Prova: `pwa-tests/log_test.py` (15 controlli).
- **IA sul telefono**: Llama 3.2 1B e Qwen 2.5 1.5B sostituiti da tre modelli del 2026 già presenti nella libreria WebLLM 0.2.89:

  | Modello | Memoria richiesta | Note |
  | --- | --- | --- |
  | Qwen 3.5 2B | circa 2,2 GB | predefinito |
  | Gemma 4 E2B | circa 3,4 GB | il più preciso, al limite per telefoni con 8 GB |
  | Qwen 3.5 0.8B | circa 1,6 GB | leggero |

  Sui Qwen 3.5 il «ragionamento» prima della risposta è spento (`enable_thinking: false`): sul telefono lo renderebbe troppo lento. Prova senza scaricare i modelli: `pwa-tests/llm_modelli_test.mjs` (8 controlli). Velocità e qualità reali vanno misurate sul telefono.

## Pubblicarla (serve una sola volta)

Basta un qualunque spazio web statico **in HTTPS** (microfono e funzionamento senza rete lo richiedono). Con GitHub Pages:

1. Crea un repository e caricaci tutti i file di questa cartella, così come sono.
2. In *Settings → Pages* scegli *Deploy from a branch*, ramo `main`, cartella `/ (root)`.
3. Dopo un minuto l'app risponde a `https://<utente>.github.io/<repository>/`.

## Installarla sul telefono

- **Android (Chrome):** apri l'indirizzo e tocca *Installa l'app* (oppure menu ⋮ → *Aggiungi a schermata Home*).
- **iPhone (Safari):** apri l'indirizzo, tocca *Condividi*, poi *Aggiungi alla schermata Home*.

La prima apertura scarica i file (circa 4,3 MB, quasi tutti del modello YAMNet); da lì in poi parte anche senza rete. La libreria dell'IA (6,8 MB) e il modello (1,6–3,4 GB di memoria, secondo il modello scelto) si scaricano solo se attivi la scheda *IA sul telefono*.

## Aggiornarla

Cambia i file e aumenta `VERSIONE` in `sw.js`: i telefoni prendono la versione nuova alla riapertura successiva.

## File

| File | Che cosa fa |
| --- | --- |
| `index.html`, `app.js` | interfaccia, registrazione, grafico, caselle e domande |
| `engine.js` | misura del suono (gira in un Worker) |
| `yamnet.js`, `models/yamnet.bin` | YAMNet, il classificatore del tipo di rumore, quello dei guasti e il rilevatore dei suoni sconosciuti, con i loro pesi |
| `kb.js` | unione dei due ascolti, base dei guasti, andamento nel tempo, famiglie e calcolo delle probabilità |
| `archivio.js` | archivio degli esempi sul telefono: salva, confronta, esporta, importa (1.5) |
| `rec-worklet.js` | prelievo dei campioni grezzi dal microfono |
| `sw.js`, `manifest.webmanifest`, `icons/` | installazione e funzionamento senza rete |
| `llm.js`, `vendor/web-llm-0.2.89.js` | IA locale facoltativa (WebLLM 0.2.89) |
| `fonts/` | caratteri, inclusi nell'app |
| `licenses/` | licenze del materiale di terzi |

## Limiti da conoscere

- Un telefono in abitacolo sente anche vento, voce e vibrazioni: registra da fermo o fai registrare un passeggero, mai mentre guidi.
- La stima vale quanto gli indizi che riceve: con due tocchi è larga, con cinque o sei risposte si stringe.
- Su freni, sterzo, ruote e airbag la app indica solo che cosa far controllare: non sono lavori da fare da soli.
- Il classificatore è addestrato su ESC-50, che ha licenza non commerciale: va bene per un'app gratuita a uso personale; per venderla o usarla in un'attività va riaddestrato su altri dati.

## Materiale di terzi

Caratteri Barlow, Barlow Condensed e IBM Plex Mono (SIL Open Font License 1.1). YAMNet di Google (Apache 2.0): i pesi vengono dal file TFLite ufficiale a 8 bit, riscritti in un formato leggibile dal browser senza cambiarne i valori; vedi `licenses/YAMNet-NOTICE.txt`. Il classificatore del tipo di rumore è stato addestrato per quest'app sulle registrazioni di ESC-50 (K. J. Piczak, *ESC: Dataset for Environmental Sound Classification*, 2015; licenza Creative Commons Attribuzione - Non commerciale 3.0), che non sono incluse; vedi `licenses/ESC-50-NOTICE.txt`. Il modello dei guasti è addestrato sul *Car Diagnostics Dataset* (Kaggle, Malak Ragaie), che non è incluso e la cui licenza non è indicata; vedi `licenses/CarDiagnostics-NOTICE.txt`. WebLLM con i suoi componenti (Apache 2.0; include loglevel, MIT). I testi delle licenze sono in `licenses/`.
