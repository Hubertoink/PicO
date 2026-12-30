# PicO · Reaktionszeit beim Bearbeiten

## Ergebnis auf dem Windows-Testsystem

Bei 60 Mausbewegungen im Belichtungsregler zeichnete PicO vorher 5 Zwischenbilder in 762 ms und nach der Änderung 31 in 638 ms. Beim Begradigen, bei der Vergrößerung und beim Verschieben des Ausschnitts wurden jeweils 60 Aktualisierungen gezählt. Gemessen wurden Zeichenaufrufe der Anwendung. Die tatsächliche Bildwiederholrate des Monitors wurde nicht gemessen.

| Bearbeitung | Vorher | Jetzt beim Ziehen | Jetzt nach Loslassen |
|---|---:|---:|---:|
| Belichtung | 99 ms | 22 ms | 92 ms |
| Look | 97 ms | 27 ms | 98 ms |
| Farbmischer | 98 ms | 20 ms | 100 ms |
| Schärfe und Klarheit | 148 ms | 21 ms | 114 ms |
| Leuchten | 133 ms | 20 ms | 92 ms |
| Lokale Belichtung | 120 ms | 22 ms | 97 ms |
| Hintergrund weichzeichnen | 123 ms | 29 ms | 114 ms |
| KI-Fokus mit vorhandenen Vorhersagen | 107 ms | 24 ms | 107 ms |
| Filtermix mit Maske | 163 ms | 25 ms | 128 ms |

Die drei Spalten vergleichen die Zeit bis zum dekodierten Vorschaubild für dasselbe Bearbeitungsrezept. Die reguläre Vorschau nutzt weiterhin bis zu 1.800 Pixel, die Zwischenvorschau bis zu 720 Pixel. Bei Look und Farbmischer liegt der Gewinn in der Reaktionszeit während des Ziehens. Die reguläre Neuberechnung dauert bei diesen beiden Werkzeugen ungefähr so lange wie vorher.

| Wiederholter Vorgang | Vorher | Jetzt |
|---|---:|---:|
| Wechsel zwischen zwei Originalen | 41 ms | 9 ms |
| Wechsel zwischen zwei bearbeiteten Bildern | 134 ms | 8 ms |
| Detailvorschau mit 3.600 px, Original | 658 ms | 296 ms |
| Detailvorschau mit 3.600 px, Belichtung | 837 ms | 325 ms |
| Detailvorschau mit 5.400 px, Belichtung | 749 ms | 708 ms |

Die Bildwechsel nutzen bereits geladene Fotos. Die Zoomwerte messen wiederholte Anfragen an Rust mit anschließendem Dekodieren im Browser. Der erste Aufruf der bearbeiteten 3.600-Pixel-Vorschau dauerte nach der Änderung 675 ms in einer Einzelmessung. Bei einem Treffer im Zoom-Speicher der Oberfläche entfällt die Anfrage ganz. Die größte Auflösung bleibt aufwendig.

## Änderungen an der Vorschau

Beim Bewegen eines Reglers berechnet PicO ein Zwischenbild mit bis zu 720 Pixeln an der langen Kante. Nach dem Loslassen oder 180 ms ohne Eingabe folgt die reguläre Vorschau. Die [Steuerung](../ui/vorschau.js) merkt sich während einer laufenden Berechnung nur die neueste Eingabe. Verspätete Zwischenbilder können weder einen abgeschlossenen Bearbeitungsschritt noch ein anderes Foto ersetzen.

Die schnelle Vorschau gilt auch für Kurven, Presets, Vorlagen und die Stärke eines KI-Vorschlags. Begradigen und Vergrößern nutzen dieselbe lokale Bildtransformation wie das Verschieben des Ausschnitts. Filmkorn nutzt bei verfügbarer Hardware weiterhin WebGL. Die feinsten Details und der Effekt von Schärfereglern lassen sich am besten nach dem Loslassen beurteilen.

Bei unprofilierten Bildern und dem bekannten HP-Profil sRGB IEC61966-2.1 liefert [Rust](../src-tauri/src/library/previews.rs) die Bildpunkte der Zwischenvorschau direkt an die Oberfläche. Bei anderen eingebetteten Farbprofilen wie Adobe RGB behält PicO den farbverwalteten JPEG-Weg bei. Die Detailansicht verarbeitet verkleinerte Originalpixel direkt. Dabei entfällt die vorherige JPEG-Zwischendatei im Arbeitsspeicher. RAW-Bilder nutzen eine eigene verkleinerte lineare Basis.

### Speichergrenzen

| Bereich | Was PicO wiederverwendet |
|---|---|
| Fotoeditor | Maximal acht Original- und Bearbeitungsvorschauen mit zusammen höchstens zwölf Millionen Pixeln. Ein Projektwechsel leert diesen Speicher. |
| Zoom | Bis zu zwei Detailbilder des aktuellen Fotos mit zusammen höchstens 32 Millionen Pixeln. Die Wartezeit für eine neue Stufe sinkt von 180 auf 90 ms. Verschieben bei gleicher Zoomstufe verlängert sie nicht. |
| Rust | Je eine dekodierte Eingabe für 720, 1.800 und 3.600 px. Maximal 36 MiB Bilddaten pro Stufe. Die Prüfung umfasst die tatsächlichen Eingabedaten. |
| Filter | Je ein Zwischenergebnis für Leuchten, Klarheit und Schärfe bei kleinen und regulären Vorschauen. Der Cache prüft Bildinhalt, Abmessungen und Filterradius vor der Wiederverwendung. |
| Immich | Eine zusätzliche Vorschau im Arbeitsspeicher bis 8 MiB. Der Zugriff prüft weiterhin das aktive Konto. |

Die Grenzen gelten für die jeweiligen Zwischenspeicher. Angezeigte Bilder, laufende Berechnungen und Grafikspeicher kommen hinzu. Miniaturen dürfen höchstens zwei der drei parallelen Vorschauaufträge belegen, sodass die Hauptansicht auch bei einer langen Warteschlange bedient werden kann.

## Was beim Zuschneiden geholfen hat

Vor der Änderung lieferte PicO beim Ziehen des Ausschnitts bei 60 gleichmäßig verteilten Mausbewegungen **8 Zeichenaktualisierungen**. Mit der lokalen Vorschau waren es **60**, jeweils mit und ohne Look.

[Die Oberfläche](../ui/pico.js) verwendet beim Ziehen ein unbeschnittenes Vorschaubild und verschiebt es unter dem Raster. Wenn die bearbeitete Vorschau noch lädt, steht das Kamerabild sofort bereit. Beim Loslassen berechnet PicO die exakte Vorschau, aktualisiert den Filmstreifen und legt einen Rückgängig-Schritt an. Während der Bewegung können Schärfe, Filmkorn und Effekte mit Bezug zum Bildrand abweichen. Die Exportberechnung bleibt unverändert.

## Ursachenanalyse vor der Optimierung

Median in Millisekunden aus 11 Durchläufen je Zeile im [Rust-Test](../src-tauri/src/photo.rs). Die Eingabe ist ein JPEG mit Qualität 94, die Ausgabe hat Qualität 96. Der Filtermix umfasst Belichtung, Look, Schärfe, Klarheit und Leuchten.

| Lange Kante | Bearbeitung | JPEG lesen | Bild bearbeiten | JPEG schreiben |
|---|---|---:|---:|---:|
| 1.660 px | Belichtung | 12,9 | 8,1 | 50,8 |
| 1.660 px | Filtermix | 13,8 | 64,2 | 52,7 |
| 960 px | Belichtung | 5,3 | 3,3 | 19,2 |
| 960 px | Filtermix | 4,7 | 22,9 | 18,7 |
| 420 px | Belichtung | 1,0 | 0,9 | 3,8 |
| 420 px | Filtermix | 1,0 | 5,3 | 4,4 |

Die drei Zeiten enthalten weder die Übertragung an die WebView noch das Dekodieren im Browser. Die Zeilen für 960 und 420 px zeigen das Potenzial kleinerer Zwischenbilder. Bei der Beurteilung von Details und beim Zoomen sinkt dabei die Genauigkeit.

## Ausgangsmessung in der Windows-App

Messung mit dem [WebView2-Test](../tests/editor.perf.mjs) im Release-Build bei 1.340 × 820 Fensterpixeln. Bild A ist [das mitgelieferte JPEG](../entwurf/fotos/0.jpg) mit 1.660 × 1.107 Pixeln. Bild B ist eine auf 5.400 × 3.600 Pixel vergrößerte Kopie. Die Vorschau mit einer Obergrenze von 1.800 Pixeln behält bei A die Originalgröße.

Die Werte sind Mediane nach einem Aufwärmdurchlauf, meist aus neun Wiederholungen. Gemessen wurde bis zum dekodierten Vorschaubild, bei den UI-Tests bis zum Ende von `paint()` oder `show()`. Das schließt die spätere Bildausgabe durch die Grafikkarte und den Monitor aus. Die Messreihen laufen separat und lassen sich nicht exakt voneinander abziehen.

| Vorgang | Zeit | Einordnung |
|---|---:|---|
| Bildwechsel A ↔ B, ohne Bearbeitung | 41 ms | 10 Wechsel mit warmem Cache |
| Bildwechsel A ↔ B, mit Belichtung | 134 ms | 10 Wechsel, Original und bearbeitete Vorschau nacheinander |
| Original A | 22 ms | Aus dem Vorschau-Cache |
| Look als Miniatur / als Hauptbild | 11 / 97 ms | 420 px / 1.660 px |
| Belichtung A | 81 / 99 / 116 ms | Bis zur Antwort aus Rust / inklusive Dekodieren / inklusive UI |
| Begradigen / Farbmischer | 91 / 98 ms | Einzelne Korrektur |
| Lokale Belichtung / Hintergrund weichzeichnen | 120 / 123 ms | Ein Pinselstrich |
| KI-Fokus | 107 ms | Gleiche kleine Maske, Vorhersagen bereits im Cache |
| Leuchten / Schärfe und Klarheit | 133 / 148 ms | Zusätzliche Filterdurchläufe |
| Filtermix mit lokaler Belichtung | 163 ms | Effekte gemeinsam |
| Filmkorn bei unverändertem Basisbild | 0,2 ms | CPU-Zeit für WebGL-Aktualisierung inklusive UI |

Beim tatsächlichen Ziehen des Belichtungsreglers kamen in zwei Durchläufen jeweils **5 Zeichenaktualisierungen bei 60 Mausbewegungen** an. Die Markierungen an den Reglern, das Einpassen und die Histogrammberechnung lagen jeweils unter 2 ms. Selbst mit 200 synthetischen Pinselstrichen zu je 80 Punkten kostete das Zeichnen der Auswahl rund 1,3 ms und die Aufbereitung der Bearbeitungsdaten für die Übertragung weitere 2 ms. Diese Werte betreffen nur die Oberfläche. Die Filterberechnung mit Maske ist separat erfasst.

### Warum eine kleinere Zoomstufe länger dauern kann

| Obergrenze für Bild B | Original | Mit Belichtung | Durchläufe |
|---|---:|---:|---:|
| 1.800 px | – | 103 ms | 9 |
| 3.600 px | 658 ms | 837 ms | 5 |
| 8.192 px, effektiv 5.400 px | 105 ms | 749 ms | 3 |

In [Library::preview](../src-tauri/src/library.rs) wurde das große JPEG für 3.600 px dekodiert, verkleinert und erneut kodiert. Bei aktiver Bearbeitung wurde dieses Zwischenbild anschließend wieder dekodiert. Bei der höchsten Stufe passte das Testfoto bereits in die gewünschte Größe, sodass PicO die Originalbytes direkt weitergeben konnte. Das erklärt die Umkehrung bei diesem Testbild. Die Wartezeit vor der Detailanforderung ist in der Tabelle nicht enthalten.

## Grenzen der Messung

Die Ergebnisse gelten für lokale JPEGs auf diesem Windows-System. RAW-Entwicklung, Linux, Netzwerkquellen, umfangreiche LUT-Sammlungen und der erste Modellstart benötigen eigene Messungen. Der künstlich vergrößerten Kopie fehlen die feinen Details einer echten hochauflösenden Aufnahme.

## Messung wiederholen

Im Projektverzeichnis mit installierten npm-Abhängigkeiten und Rust unter Windows ausführen. Die Messung verwendet die isolierte Test-App und eigene Daten unter `output`. Die Zeitwerte sind Vergleichswerte ohne feste Testschwellen.

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --release --features custom-protocol profile_preview_stages -- --ignored --nocapture
npm run tauri -- build --no-bundle --features fixtures --config tests/qa.json
node tests/fixture.mjs
$env:PICO_PERF='1'
node --test --test-name-pattern='Editor performance|Live editing|Crop drag' tests/desktop.test.mjs
Remove-Item Env:PICO_PERF
```
