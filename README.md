# Gaffelradar 4.0

Mobilen på gaffeln blir en AI-kamera, och truckdatorn visar en radar.

## Vad den gör

- **Egen lager-AI.** En YOLO26n som är tränad på handmärkta rutor ur en film från Dogmans lager och på foton därifrån. Den känner igen människor, truckar (skjutstativ, ledstaplare, plocktruck), pallar och pallstaplar samt lastade och plastade pallar. Människodelen kommer från COCO och är kvar orörd. AI:n körs helt i mobilens webbläsare med ONNX Runtime Web: WebGPU om det finns, annars processorn.
- **Mask.** Dra med fingret över truckens egna delar som syns i bild, till exempel kåpa, mast och slangar. AI:n bortser då från de rutorna och skärmen visar dem streckade.
- **Demoläge.** Välj *Spela upp en film* på mobilen. Filmen körs genom hela AI-kedjan och skickas live till truckdatorn med en DEMO-skylt.
- **Avstånd mot golvet.** Gyrot ger kamerans lutning, och tillsammans med kamerahöjden räknas avståndet ut till punkten där ett objekt möter golvet. Det vägs ihop med storleken för människor och pallar.
- **Kollisionsvarning.** Objekten spåras mellan bilderna med fart och riktning. Varningarna visar kollisionstid och varifrån något kommer (*"Truck från höger"*).
- **Pallassistent.** Visar sidled och höjd i cm och *"RAKT IN ✓"*, räknat från EUR-pallens bredd.
- **Platsläsare.** Läser streckkoder på balkar (`H.50.5A`) och SSCC-pall-ID i en egen tråd (zxing-wasm).
- **Skärmen.** Kamera i fullskärm med golvlinjer som en backkamera, radar i fullskärm eller delad vy. Röstvarningar och en nära-ögat-logg.

## Tangenter på truckdatorn

| Tangent | Funktion |
|---|---|
| `1` `2` `3` | Kamera · radar · delad vy |
| `+` `−` `0` / mushjul | Zoom (mobilens kamera om den tillåter, annars digital) |
| `F` | Helskärm |
| `M` / `V` | Ljud / röst |
| `K` | Kalibrera (person 3 m framför kameran) |
| `P` | Spara gaffelmitt framför en pall |
| `R` | Radarns räckvidd |
| `L` | Logg |
| `C` | Kameravy: fyll skärmen / hela bilden |
| `A` | AI-läge: snabb / noggrann |

## Prestanda och anslutning

- Två AI-lägen med samma tränade modell. **Snabb** kör 640×384 och **Noggrann** 832×480, vilket ger bättre räckvidd för små och avlägsna objekt. Man byter med `A`. Modeller, klasser, trösklar och upplösning styrs av `models/models.json`.
- WebGPU används när det finns. Annars körs AI:n på flera kärnor, eftersom `vercel.json` sätter COOP/COEP-huvuden.
- Videon begränsas till 720p, 24 bilder/s och 1,6 Mbit/s. AI:n kör högst cirka 18 bilder/s för att spara värme.
- Om datakanalen tystnar öppnas den igen utan att videon bryts. Korta wifi-avbrott, till exempel byte av accesspunkt, tolereras i 9–15 s innan kopplingen görs om.

## Användning

1. Öppna sidan på truckdatorn och scanna QR-koden med mobilen.
2. Tryck **Starta kameran** och tillåt kamera och rörelse.
3. Kalibrera med en person 3 m rakt fram. Det ställer in brännvidd och kamerahöjd.
4. Om truckdelar syns i bild: gå till **Inställningar → Maska bort truckdelar** och måla över dem.

## Teknik

Statisk sida utan byggsteg. `js/detector.js` innehåller modellen, golvgeometrin, spårningen och larmen. `js/render.js` ritar overlayn, `js/cam.js` sköter mobilen och `js/screen.js` truckdatorn. Modellerna i `models/` är exporterade till ONNX fp16 i två format (16:9 liggande och stående). Video går via WebRTC (PeerJS). Inga bilder sparas eller skickas till någon server.

## Begränsningar

- AI:n är tränad på 40 handmärkta filmrutor och 13 foton. Det räcker för en demo men inte mer. Fler filmer, helst från gaffelhöjd, skulle göra den betydligt bättre.
- Avstånden är uppskattningar. Golvavståndet förutsätter plant golv och känd kamerahöjd.
- Det här är en demo och inget certifierat säkerhetssystem.

Byggd av Melker Stjärnqvist.
