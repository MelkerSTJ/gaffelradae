# Gaffelradar

Mobilen på gaffeln blir en AI-kamera, och truckdatorn visar en radar.

- **Kameran (mobilen)** kör objektigenkänning direkt i webbläsaren (TensorFlow.js, COCO-SSD) med 15–30 bilder per sekund. Den uppskattar avståndet till människor och föremål utifrån hur stora de är i bild.
- **Videon** går direkt från mobilen till skärmen via WebRTC. Rutorna skickas med i en egen datakanal.
- **Skärmen (truckdatorn)** visar livebilden med röda rutor för människor och blå för föremål. Bredvid finns en radar sedd uppifrån med zoner (rött < 3 m, gult < 6 m) och ett larmljud.

## Användning

1. Öppna sidan på datorn. En QR-kod och en kod på fyra tecken visas.
2. Scanna QR-koden med mobilen och tryck **Starta kameran**.
3. **Kalibrera**: ställ en person 3 m framför kameran och tryck Kalibrera, på mobilen eller på skärmen.

## Teknik

Statisk sida utan byggsteg (`index.html`, `style.css`, `app.js`). Kopplingen sköts av PeerJS (signalering och TURN-relä) och modellen laddas från CDN. Inga bilder sparas eller skickas till någon server.

## Begränsningar

- Avstånden är uppskattningar från en enda kamera. För människor blir felet ungefär ±20–30 % efter kalibrering.
- Modellen känner igen människor och ungefär 80 vardagssaker, men inte pallar eller kartonger.
- Det här är en demo och inget certifierat säkerhetssystem.

Byggd av Melker Stjärnqvist.
