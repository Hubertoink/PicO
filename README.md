# PicO

PicO ist ein lokaler Fotoeditor für Windows x64 und Linux x86_64. Öffne einen Ordner, sichte die Bilder und bearbeite sie mit Looks, LUTs, Masken und Overlays. PicO merkt sich den Arbeitsstand. Erst wenn du die Auswahl bestätigst, exportiert PicO die fertigen Fotos lokal oder überträgt sie an Immich.

[Aktuelle Version und Prüfsummen](https://github.com/Hubertoink/PicO/releases/latest) · [Windows-Setup](https://github.com/Hubertoink/PicO/releases/latest/download/PicO-Setup-x64.exe) · [Linux-AppImage](https://github.com/Hubertoink/PicO/releases/latest/download/PicO-x86_64.AppImage)

![PicO im Bearbeitungsmodus mit Werkzeugen, Filmstreifen und einem Foto von Manarola](docs/editor.jpg)

## Installation

**Windows** · Schließe eine ältere Version und starte `PicO-Setup-x64.exe`. Das Setup installiert PicO für dein Windows-Konto. Die Update-Signatur ist unabhängig von Windows Authenticode. Das Setup hat kein Authenticode-Zertifikat.

**Linux und Omarchy** · Lade das AppImage und optional [install-omarchy.sh](https://github.com/Hubertoink/PicO/releases/latest/download/install-omarchy.sh) in denselben Ordner. Das Skript legt das Programm unter `~/.local/opt/pico` ab und richtet das Symbol im App-Menü ein. Wechsle im Terminal in den Download-Ordner und führe den folgenden Befehl ohne sudo aus.

```bash
bash install-omarchy.sh
```

Alternativ kannst du die Datei mit `chmod +x PicO-x86_64.AppImage` ausführbar machen und direkt starten. Speichere sie an einem dauerhaft beschreibbaren Ort. Auf Arch und Omarchy brauchst du für das Einhängen des AppImage gegebenenfalls [fuse2](https://archlinux.org/packages/extra/x86_64/fuse2/). Die Ordnerauswahl verwendet ein XDG-Dateiportal. Zum Speichern von API-Schlüsseln muss in der Sitzung ein entsperrter Secret Service wie [GNOME Keyring](https://archlinux.org/packages/extra/x86_64/gnome-keyring/) verfügbar sein.

<details>
<summary>Erster Start unter Wayland</summary>

![PicO auf einem virtuellen Linux-Desktop mit Sway und Wayland](docs/wayland.png)

</details>

### Schmale Fenster und Grafikdiagnose unter Linux

PicO lässt sich bis auf 540 Pixel Breite verkleinern. Bei schmalen Kacheln liegen die Bildinformationen unter dem Filmstreifen. Über das Seitenleistensymbol oben kannst du die Werkzeuge ausblenden, um mehr Platz für das Bild zu bekommen.

Falls Omarchy beim Start einen Absturz von `WebKitWebProcess` meldet, beende PicO vollständig. Zum Vergleich kannst du im App-Menü die Zusatzaktion **Mit Software-Rendering starten** verwenden, sofern dein Launcher sie anzeigt. Alternativ funktioniert nach der Installation folgender einmaliger Start im Terminal.

```bash
WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 ~/.local/opt/pico/PicO.AppImage
```

Diese Einstellungen gelten nur für diesen Start. Falls die Meldung damit ausbleibt, ist der Grafikpfad ein möglicher Auslöser. Die Signalnummer allein verrät die Ursache nicht.

Mit `coredumpctl --no-pager info PID` kannst du gezielt den Absturz aus der Meldung prüfen. Ersetze `PID` durch die dort angezeigte Prozessnummer. Kontrolliere Zeitpunkt und Pfad, da auch andere Apps WebKit verwenden. Für einen Fehlerbericht helfen die ersten Zeilen ab `Stack trace` und die Terminalmeldungen beim normalen Start mit `~/.local/opt/pico/PicO.AppImage`. Persönliche Pfade kannst du schwärzen.

## Neue Fotos von der Kamera

1. Schließe die Kamera mit einem Datenkabel an und schalte sie für die Bildübertragung ein. Klicke beim Start auf **Kamera** oder auf dem Arbeitstisch links auf **Kamera abgleichen**.
2. PicO gruppiert die Fotos nach Aufnahmetag und wählt alle neuen Aufnahmen vor. Pro Tag siehst du die Gesamtzahl, wie viele neu sind und wie viele du ausgewählt hast. Mit dem Häkchen wählst du einen ganzen Tag aus oder ab. Klicke auf das Datum, um einzelne Dateien nach Name und Uhrzeit auszuwählen. Über **Keine** kannst du von vorn anfangen, über **Alle neuen** die Vorauswahl wiederherstellen. Mit dem Stift änderst du den Speicherort. PicO merkt sich das Ziel und legt für jeden Abgleich einen eigenen Ordner an, standardmäßig unter **Bilder/PicO**.
3. Klicke auf **Fotos kopieren**. Während des Kopierens füllt sich die Anzeige von unten. Der Verlauf mit der Körnung aus [Toolcraft](ui/Toolcraft-LICENSE.txt) zeigt den Fortschritt zusammen mit der Fotozahl und dem Prozentwert. Nach dem Kopieren öffnet PicO die lokale Serie als eigenen Arbeitstisch. Du kannst die Kamera jetzt trennen. Falls die Übertragung abbricht, bleiben erfolgreich geprüfte Kopien erhalten. Über **Letzten Import öffnen** gelangst du wieder zur letzten Serie.
4. Sortiere mit **X** aus. Fahre in der Ordneransicht über **Aussortiert** und klicke auf den Papierkorb. PicO fragt vor dem gemeinsamen Verschieben noch einmal nach. Im Editor geht das einzeln mit **Entf** oder über **… → In den Papierkorb**. Die zugehörigen Bearbeitungen in PicO werden entfernt. Originale auf der Kamera und bereits hochgeladene Immich-Fotos bleiben erhalten.
5. Markiere deine Favoriten mit **A**. Über **Exportieren → In Immich importieren** sendest du die Auswahl in voller Auflösung. Bei bearbeiteten Bildern wird die bearbeitete Fassung übertragen. Sichere die unveränderten Originale bei Bedarf separat.

Bei JPEGs und RAWs auf der Speicherkarte bevorzugt PicO das Aufnahmedatum aus dem Dateikopf. Sonst verwendet es den Zeitstempel der Datei oder der USB-Kamera. Fehlt auch dieser, erscheint das Foto unter **Ohne Datum**.

Der Abgleich läuft in eine Richtung und startet erst auf deinen Klick. PicO erkennt bekannte Fotos am Pfad in DCIM, an Dateigröße und Zeitstempel. Beim Kopieren prüft es zusätzlich den Inhalt über SHA-256. Der Verlauf gehört zum jeweiligen Benutzerkonto und Rechner. Auch umbenannte oder in den Papierkorb verschobene Importe bleiben als bekannt markiert. Wenn du bekannte Fotos auswählst, zeigt PicO vorab an, wie viele davon erneut in den neuen Ordner kopiert werden. Frühere Kopien bleiben erhalten. Bereits vor dem ersten PicO-Abgleich von Hand kopierte Dateien sind nicht automatisch im Verlauf. PicO unterstützt JPEG, PNG, WebP und RAW. Videos bleiben auf der Karte.

<details>
<summary>Vorschau des Kameraabgleichs</summary>

![Kameraabgleich mit Tagesübersicht, einzeln ausgewählten Aufnahmen und Speicherort](docs/kamera.jpg)

</details>

### Kamerazugriff unter Windows und Omarchy

Windows liest die Kamera über Windows Portable Devices, auch ohne Laufwerksbuchstaben. Unter Omarchy verwendet PicO für USB-Kameras [gphoto2](https://archlinux.org/packages/extra/x86_64/gphoto2/). Installiere das Paket einmalig, falls es noch fehlt.

```bash
sudo pacman -S --needed gphoto2
```

Ist die Kamera im Dateimanager bereits geöffnet, kann dieser den direkten USB-Zugriff blockieren. Wähle in PicO **DCIM wählen** und öffne den eingebundenen Kameraordner oder die SD-Karte. Alternativ gib die Kamera im Dateimanager frei und klicke auf **Neu suchen**. PicO berücksichtigt unter Linux auch eingebundene Kameras über [GVfs](https://archlinux.org/packages/extra/x86_64/gvfs-gphoto2/). Zum Verschieben in den Papierkorb verwendet es `gio trash`.

## Updates

Unter **Einstellungen → Updates** kannst du GitHub nach neuen Versionen fragen oder die Prüfung beim Start aktivieren. Sie ist standardmäßig aus. Der Download beginnt nach deiner Bestätigung. PicO speichert vor der Installation den Arbeitsstand und prüft das Paket samt Versionsnummer über den [Tauri-Updater](https://v2.tauri.app/plugin/updater/). Bei Fehlern bleibt der aktuelle Stand erhalten. Unter Linux unterstützt die direkte Installation die AppImage-Ausgabe.

<details>
<summary>Update-Einstellungen anzeigen</summary>

![Die Update-Einstellungen mit manueller Suche und optionaler Prüfung beim Start](docs/updates.jpg)

</details>

## Betrieb

- Öffne einen bereits lokal gesicherten Ordner mit Fotos. Bildbearbeitungen lassen die Quelldaten unangetastet. Beim bestätigten Umbenennen ändert sich der Dateiname im Quellordner. PicO verwaltet die Auswahl, die zuletzt geöffnete Ansicht, Tags, importierte LUTs, Paketvorlagen, Overlays und Einstellungen in `%LOCALAPPDATA%\app.pico.fototisch\pico.sqlite3` bzw. unter Linux in `$XDG_DATA_HOME/app.pico.fototisch/pico.sqlite3` (standardmäßig `~/.local/share/app.pico.fototisch/pico.sqlite3`). Das Verzeichnis `Vorschauen` enthält lokal erzeugte JPEGs. Sichere die Originale separat und die Datenbank bei beendeter App.
- Bilder werden anhand von Pfad, Dateigröße und Änderungszeit zugeordnet. Bei veränderten Quellen bitte den Ordner erneut öffnen. Verschobene Fotos werden nicht automatisch neu zugeordnet. Bei der Suche nach ähnlichen Bildern werden Farbmittelwerte und Helligkeitsverläufe verglichen. Bei der Sammelaktion gelangen auch die Originaldateien aus lokal geöffneten Ordnern in den Systempapierkorb.
- Die schnelle Vorschau hat maximal 1.800 Pixel Kantenlänge. Bei Bedarf lädt PicO mehr Details nach. Der Export benutzt das Original. Die Werkzeuge arbeiten in sRGB. Bei anderen Farbprofilen kann die Ansicht abweichen. Bearbeitete Bilder werden standardmäßig als JPEG mit einstellbarer Qualität (60–100 %, Standard 96 %) und ausgewählten EXIF-Daten exportiert.

## RAW-Fotos entwickeln

Über **Ordner öffnen** und **Kamera abgleichen** verarbeitet PicO RAF, CR2, CR3, NEF, ARW, DNG, ORF und RW2. Die Unterstützung einzelner Kameras, Sensoren und Kompressionsarten hängt von [Rawler 0.8.0](https://crates.io/crates/rawler/0.8.0) ab. Die [LGPL 2.1](ui/Rawler-LICENSE.txt) liegt bei. Die Entwicklung läuft lokal. Für das Raster kann PicO die eingebettete Kameravorschau verwenden. Im Editor wird das Bild aus den Sensordaten entwickelt. Farbe und Kontrast können daher vom Kamera-JPEG abweichen.

Gleichnamige RAWs und JPEGs im selben Ordner bilden ein Paar. Beim Kameraimport kannst du im aufgeklappten Tag beide Dateien gemeinsam oder einzeln auswählen. PicO zählt und prüft jede Datei einzeln. Im Raster steht das RAW für das Paar. **Paare aufklappen** zeigt beide Dateien. Auswahl, Tags, Bearbeitungen, Umbenennen, Export und Papierkorb beziehen sich jeweils auf die einzelne Datei.

Ab PicO 0.22.1 gleicht die RAW-Entwicklung bei RGB-Kameras mit D65-Farbmatrix (darunter die Fujifilm X-M5) Farbstiche in fast weißen, überbelichteten Bildbereichen aus. So erscheinen helle Reflexe und Lichtspuren seltener rosa. PicO erstellt die betroffenen RAW-Vorschauen beim nächsten Öffnen automatisch neu. Bereits exportierte Fotos bleiben unverändert.

Für die kleinen Vorschauen von Looks, Presets und im Filmstreifen verwendet PicO dasselbe zwischengespeicherte JPEG. Das macht den Wechsel schneller. Besonders bei Belichtung und Weißabgleich kann die kleine Vorschau vom großen Bild abweichen. Für die Beurteilung der Farben ist das aus dem RAW entwickelte Editorbild maßgeblich.

Unter **Licht** veränderst du Belichtung, Lichter und Schatten. Unter **Farbe** passen Temperatur und Tönung den Weißabgleich relativ zur Kameraeinstellung an. PicO rechnet diese fünf Regler vor der Umwandlung nach sRGB in linearen Bilddaten. Ein Zurücknehmen der Belichtung kann Details oberhalb von Bildschirmweiß sichtbar machen. Bereits im Sensor ausgebrannte Stellen bleiben ohne Zeichnung. Danach kannst du wie gewohnt Looks, Presets, Masken und weitere Werkzeuge einsetzen.

Die RAW-Datei bleibt beim Bearbeiten unverändert. Für Immich und zum Teilen rendert PicO ein JPEG. Unter **Lokal herunterladen → Als TIFF exportieren** erhältst du eine verlustfreie TIFF-Datei. Die reine RAW-Entwicklung einschließlich Zuschnitt und 90°-Drehungen behält 16 Bit je Farbkanal. Weitere Werkzeuge wie Looks, Masken und Begradigen verwenden die bestehende 8-Bit-Verarbeitung. TIFF enthält die Bildpixel ohne EXIF-Daten.

## Einstellungen und Dateinamen

Über das Zahnrad oben rechts öffnest du das seitliche Menü. Unter **Immich** und **OpenAI** hinterlegst oder entfernst du die jeweiligen Schlüssel. Der OpenAI-Schlüssel gilt für die Bildanalyse und die Retusche. Die Personenauswahl läuft lokal. Das gewählte Modell gilt auch im Bereich „KI anpassen“.

Unter **Export** stellst du die JPEG-Qualität und den Namenszusatz „-PicO“ für bearbeitete Bilder ein. Die Einstellungen gelten für beide Ausgabeziele. Tags lassen sich beim Immich-Import vorauswählen. Der orangefarbene Exportbutton oben rechts öffnet die Auswahl zwischen Immich und dem lokalen Download.

Bei **Looks**, **Bearbeiten** und **KI anpassen** öffnet ein Klick auf den Dateinamen neben dem PicO-Logo die Umbenennung. Wähle Datum, Uhrzeit und die dreistellige Position im Ordner oder tippe einen Namen ein. Die Formatierung für Datum und Trennzeichen steht unter **Dateinamen**. Erst Enter oder **Umbenennen** benennt die Datei auf dem Datenträger um. Die Endung bleibt bestehen. PicO überschreibt keine andere Datei. **Voriger Name** lädt den letzten Namen zurück in die Eingabe. Bei KI-Kopien wird nur der interne Name geändert.

## Bedienung

Mit gedrückter linker Maustaste kannst du den Filmstreifen seitlich verschieben, ohne das aktuelle Bild zu wechseln. Passen alle Bilder in die Leiste, ziehe von einem Vorschaubild zum nächsten und lasse dort los. Beim Bildwechsel per Klick, Ziehen oder Pfeiltaste zeigt PicO kurz die Position in der aktuellen Ansicht an, etwa **04 / 08**. Bewege den Mauszeiger über den Filmstreifen, um die Position erneut zu sehen.

Über **… → Aussortierte entfernen** im Editor oder den Papierkorb neben **Aussortiert** kannst du alle mit **X** aussortierten lokalen Fotos in den Papierkorb verschieben. Das gilt für den gesamten aktiven Ordner einschließlich seiner eingelesenen Unterordner, unabhängig von der aktuellen Suche. Die Rückfrage nennt den Ordner, die Anzahl und gegebenenfalls die Zahl der lokalen Originaldateien. KI-Kopien legt PicO als JPEG in den Papierkorb. Die Bearbeitungen in PicO werden entfernt. Fehlende, zwischenzeitlich geänderte und in mehreren geöffneten Ordnern erfasste Dateien bleiben erhalten. Kameraordner namens DCIM sind geschützt. Die Schaltfläche neben dem Filter erscheint auch beim Navigieren per Tabulatortaste.

In der Titelleiste ziehst du das Fenster an freien Stellen oder am PicO-Schriftzug. Minimieren, Maximieren und Schließen findest du ganz rechts. Verfügbare Updates erscheinen bei aktivierter Startprüfung als Meldung rechts unten. Mit **Update ansehen** öffnest du die Einstellungen. Die Installation startest du dort separat.

Links stehen die geöffneten Ordner untereinander. Klicke auf eine Zeile zum Wechseln oder auf das kleine × zum Entfernen des Arbeitstisches. Im Fotoeditor stehen **Auswählen** (A) und **Aussortieren** (X) direkt untereinander. Ein zweiter Klick hebt die Markierung auf.

In **Einstellungen → Darstellung** wählst du die Akzentfarbe aus sechs Vorschlägen oder über das Plus frei aus. Dunkle Farben hellt PicO für die Lesbarkeit auf.

**Omarchy** · Unter Linux liest PicO zuerst die [aktive Omarchy-Palette](https://github.com/omacom/omarchy/blob/v4.6.3/bin/omarchy-theme-set-foot) aus `~/.local/state/omarchy/current/theme/colors.toml`. Auch der frühere Speicherort unter `~/.config/omarchy/current/theme/` und abweichende XDG-Verzeichnisse werden unterstützt. Bei sichtbarem Fenster übernimmt PicO einen Theme-Wechsel nach etwa zwei Sekunden. Startseite, Übersicht und Einstellungen verwenden die hellen oder dunklen Theme-Farben. Die schwebenden Werkzeugleisten bleiben für gute Lesbarkeit über Fotos dunkel und übernehmen die Farbtöne des Themes. Der gewählte Fotohintergrund, die Bearbeitung und der Export bleiben unverändert.

Deaktiviere **Einstellungen → Darstellung → Omarchy-Theme übernehmen**, um deine eigene PicO-Farbe zu verwenden. Die Wahl bleibt nach dem Neustart erhalten. Falls die Palette fehlt oder ungültig ist, verwendet PicO die eigene Farbe, bis wieder eine gültige Palette vorliegt. PicO ändert keine Omarchy-Dateien.

Unter **Einstellungen → Darstellung** oder direkt im Editor unter **… → Hintergrund** wählst du eine einfarbige Fläche, eine weichgezeichnete Vorschau des Fotos oder das Schachbrett. Vier neutrale Grautöne stehen zur Wahl. PicO startet mit Anthrazit und merkt sich die letzte Auswahl für alle Ordner. Der Hintergrund bleibt beim Export außen vor. Die Fotovorschau zeigt alle vier Ecken des aktuellen Ausschnitts.

Einfarbig · Foto weichzeichnen · Schachbrett · Hintergrund wechseln

Die vier Symbole oben wechseln zwischen Arbeitstisch, Bearbeiten, Looks und KI anpassen. Beim Bearbeiten steht das Foto zwischen zwei schwebenden Leisten. Links öffnet das Bildsymbol die Ordner und Filter. Das Herz nimmt das Foto in die Exportauswahl auf, das Etikett öffnet die Tags. Enter fügt einen Tag hinzu. Über die drei Punkte kannst du aussortierte Fotos entfernen, ähnliche Fotos suchen oder den Bildstand zurücksetzen.

Links unten am Filmstreifen kannst du mit **A** ein Foto auswählen und mit **X** aussortieren. Beide Kürzel sind anklickbar. **T** öffnet die Tag-Eingabe für das aktuelle Foto. **Enter** fügt den Tag hinzu und lässt das Feld für den nächsten Tag offen. **Esc** schließt die Eingabe. Ein Klick auf die Auflösung öffnet Bildinformationen wie Aufnahmezeit, Kamera, Objektiv, ISO und Belichtungszeit. Für den Ort liest PicO die Stadt aus den XMP-Daten oder zeigt die GPS-Koordinaten des JPEGs. Die Ortsanzeige funktioniert lokal ohne Kartenabfrage.

Rechts zeigen die sechs Tabs die Grundlagen, den Farbmischer, die lokale Maske, den Zuschnitt, Kreativ und die vollständige Werkzeugliste mit Bildanalyse. In **Bearbeiten** und **Looks** erreichst du rechts oben deine **Eigenen Presets**. Über **Einstellungen → Paket-Import** importierst du Pakete, Vorlagen und einzelne Bilder für alle Arbeitstische.

Für ein einzelnes Foto klickst du im Raster, im Filmstreifen oder auf dem großen Bild mit der rechten Maustaste und wählst **Lokal herunterladen** oder **In Immich importieren**. Der Dateiname im Menü zeigt, welches Foto du exportierst. Deine Markierungen und das im Editor geöffnete Foto bleiben erhalten.

Im selben Menü findest du weitere Aktionen.

- **[KI-Vergrößerung](#fotos-lokal-mit-ki-vergrößern)** zeigt einen direkten Vergleich und lässt dich die höhere Auflösung für das Foto in PicO übernehmen.
- **Bild kopieren** legt das Foto mit deinen Bearbeitungen in voller Auflösung in die Zwischenablage. Mit **Strg + V** kannst du es in eine andere App einfügen.
- **Bildpfad kopieren** kopiert den vollständigen Pfad der Originaldatei. Bei internen KI-Kopien ohne eigene Datei ist der Eintrag deaktiviert.
- **Teilen …** öffnet unter Windows das Teilen-Menü und unter Linux die App-Auswahl. Du entscheidest, an welche App du die Datei übergibst. PicO verwendet die gleichen Einstellungen wie beim Export und entfernt die temporären Kopien beim Beenden. Unbearbeitete Originale können Standortdaten enthalten.
- **Bild entfernen …** zeigt eine Vorschau und den Namen des angeklickten Fotos. Erst mit **In den Papierkorb** verschiebst du die lokale Datei und entfernst ihre Bearbeitungen aus PicO. Bei einer Originaldatei weist PicO ausdrücklich darauf hin. Fotos auf der Kamera und in Immich bleiben erhalten.

Der Exportbutton oben rechts öffnet die aktuelle Auswahl. Die Übertragung an Immich startet erst nach deiner Bestätigung. Für den lokalen Download wählst du einen Zielordner.

Drehe das **Mausrad** über dem Foto, um am Mauszeiger hinein- und herauszuzoomen. **Strg + Mausrad** funktioniert weiterhin auch auf der freien Fläche um das Foto. Halte die **mittlere Maustaste** gedrückt und ziehe das Foto, um die Ansicht zu verschieben. Das funktioniert auch bei aktivem Pinsel, Radierer und Zuschnitt. Beim Loslassen kannst du direkt weiterarbeiten. **Einpassen** im Zoommenü zentriert das Foto wieder. Unter Linux und Omarchy kannst du zum Zoomen auch zwei Finger auf dem Touchpad auseinander- oder zusammenziehen. Die Bedienelemente behalten ihre Größe. Die Ansicht ist unabhängig vom gespeicherten Zuschnitt.

Die Prozentanzeige bezieht sich auf die Pixel des aktuellen Bildausschnitts und berücksichtigt die Display-Skalierung. Über **100 % · 1:1** im Zoommenü kannst du Details in Originalgröße prüfen, wenn diese Stufe im Zoombereich liegt. PicO zeigt zuerst eine schnelle Vorschau und lädt bei Bedarf mehr Details aus der Originaldatei nach, bis maximal 8.192 Pixel an der langen Seite. Bei einem 6K-Foto steht damit die volle Auflösung zur Verfügung. Die Exportauflösung bleibt unverändert.

Der Pfeil am rosa markierten Wert setzt diesen Wert zurück, der Pfeil am Werkzeug den ganzen Bereich. Ein Punkt kennzeichnet Änderungen in geschlossenen Werkzeugen. Bei Tags speichert PicO für jeden Namen einmalig eine zufällig gewählte Pastellfarbe. Die Markierung gilt auch im Raster und in anderen Projekten desselben Benutzerkontos. Immich erhält den Tagtext.

Geänderter Zuschnitt · Bereiche und Regler · KI anpassen · Vorschau

### Ein Werkzeug ausblenden

Halte das Auge am Werkzeug gedrückt, um dessen Wirkung vorübergehend auszublenden. Ein kurzer Klick schaltet den Vergleich um. Ein weiterer Klick, Esc oder die nächste Bearbeitung beendet ihn. Im Vergleich ohne Farbmischer bleiben Licht und alle übrigen Einstellungen erhalten. Das funktioniert auch beim Zuschnitt, bei der lokalen Maske, bei Looks und bei der LUT-Feinabstimmung. PicO ändert dabei nur die große Vorschau. Die Bearbeitung, der Verlauf und die Exportdaten bleiben erhalten.

## Kreativ

Die Sternschnuppe unter **Bearbeiten → Kreativ** öffnet vier kombinierbare Werkzeuge. Sie arbeiten lokal am zugeschnittenen Bild. Auswählen einer Vorlage oder Verstellen eines Reglers aktiviert das Werkzeug. Mit 0 % Stärke bzw. Deckkraft blendest du es aus. Der Pfeil in der Überschrift setzt alle Werte des jeweiligen Werkzeugs zurück.

- Unter **Overlays** wählst du ein Bild für die erste Ebene. Klicke für jedes weitere Bild auf **Ebene hinzufügen** und dann auf eine Miniatur. Die neue Ebene liegt ganz oben. Ein Klick auf eine Miniatur ohne diesen Zwischenschritt ersetzt das Bild der ausgewählten Ebene. Mit den Pfeilen änderst du die Reihenfolge. Das Auge blendet die jeweilige Ebene aus und wieder ein, der Papierkorb entfernt sie vom Foto. Deckkraft, Mischmodus, Spiegelung und Platzierung gelten jeweils für die ausgewählte Ebene.
  - Verschiebe die Ebene direkt im Foto und skaliere sie an den Ecken. Ziehe knapp neben dem Eckgriff, um die Ebene um ihre Mitte zu drehen. **Umschalt** lässt den Winkel in 15°-Schritten einrasten. Bei hohem Zoom verschiebt **Umschalt + Ziehen** die Fotoansicht. **Esc** bricht die Bewegung ab, **Strg+Z** nimmt eine abgeschlossene Bewegung zurück.
  - Unter **Position, Größe und Drehung** kannst du die Ebene auch nach unten ausblenden. Bei Filmkorn empfiehlt sich **Weiches Licht**, bei Lichtreflexen auf Schwarz **Negativ multiplizieren**.
- Bildalterung bringt die acht Vorlagen aus Image Aging in den Fotoeditor. Wähle zum Beispiel 70er-Film, VHS-Kassette oder Historisches Archiv. Der Würfel verteilt die Spuren neu. PicO speichert auch die gewählte Verteilung.
- Aura überträgt die seitliche Lichtbrechung aus Aura Carousel auf ein einzelnes Foto. Die drei Vorlagen Sanft, Prisma und Glas lassen sich über Stärke, Randbreite, Wölbung und Leuchten abstimmen.
- **Warm Skylight** hellt die Mitteltöne auf. Die Farbkorrektur steuert die Wärme von fast neutral bis golden.
- **Bleach Bypass** verstärkt den Kontrast und dämpft die Farben. Über den lokalen Kontrast betonst du Strukturen. Positive Sättigung bringt Farbe zurück.
- Verlauf legt eine Farbe über das Foto und blendet sie ins Transparente aus. Schwarz und der Pfeil nach unten dunkeln den oberen Bildrand ab. Wähle eine Farbe oder den Farbwähler, eine der vier Richtungen oder einen Winkel. Beginn legt den Bereich mit konstanter Deckkraft fest. Länge bestimmt, über welchen Anteil des restlichen Bildes die Farbe ausläuft. Pro Foto lässt sich ein Verlauf einstellen.

Warm Skylight und Bleach Bypass sind eigene PicO-Annäherungen. Für ältere Luminar-Vorlagen das ursprüngliche Paket über **Einstellungen → Paket-Import** erneut öffnen. PicO ergänzt fehlende Regler in den vorhandenen Vorlagen. Bereits bearbeitete Fotos bleiben unverändert. Wähle die Vorlage erneut, um die neuen Effekte anzuwenden.

PicO berechnet zuerst Warm Skylight und Bleach Bypass, dann die sichtbaren Overlays von unten nach oben, die Lichtbrechung, die Alterung und zuletzt den Verlauf. Alle Ebenen lassen sich mit eigenen Presets speichern und übertragen. Die Anpassungen aus den beiden Toolcraft-Projekten liegen in `src-tauri/src/creative.rs`, die Oberfläche in `ui/kreativ.js` und `ui/kreativ.css`. Die [MIT-Lizenz](ui/Toolcraft-LICENSE.txt) liegt bei.

## Gesichter aufhellen

Unter **Bearbeiten → Grundlagen → Gesichter** sucht **Gesichter aufhellen** im aktuellen Ausschnitt nach Gesichtern. PicO hebt vor allem dunkle Bildbereiche innerhalb der weich auslaufenden Gesichtskontur an. Mit **Aufhellung** regelst du die Stärke, mit **Bereich** die Größe. Über das Auge vergleichst du die Wirkung.

Fahre im Foto über ein Gesicht, um die Kontur einzublenden. Ziehe es innen, um die Mitte zu verschieben. Am Rand änderst du die Größe für dieses Gesicht. **Esc** bricht die Bewegung ab. Bei vergrößertem Foto kannst du mit **Umschalt** die Ansicht verschieben.

Fahre über ein rundes Vorschaubild, um die zugehörige Stelle im Foto zu sehen. Per Klick kannst du den Bereich aus- und wieder einschalten. Bei kleinen Gesichtern, seitlichen Ansichten oder wenig Licht kann die Erkennung danebenliegen. Mit **+** kannst du von der Gesichtsmitte bis zum Rand ziehen. **Neu erkennen** ersetzt die bisherige Auswahl bei einem Treffer. **Strg+Z** macht die Änderung rückgängig.

Für die Aufhellung bestimmt [MediaPipe Face Landmarker](https://huggingface.co/senty-au/face_landmarks_detector-ONNX/tree/337d58218b5b1cc597ca3c67360880b920f6ce7b) nach der Erkennung die Gesichtsform. PicO speichert nur den Rand und die Position, keine inneren Gesichtspunkte. Er folgt Wangen und Kinn und spart den Haaransatz nach Möglichkeit aus. Bei unsicherer Kontur und manuellen Markierungen bleibt das Oval verfügbar. Vorhandene Ovale bleiben bis **Neu erkennen** erhalten. Das Modell `src-tauri/face_landmarks.onnx` ist die unveränderte ONNX-Konvertierung von Google MediaPipe (SHA-256 `7d6e82dee82a1dca5fbddb282b3cc74571833a530de317fc22ae325c3358beeb`). [Lizenz und Quellen](ui/MediaPipe-LICENSE.txt).

Die Suche läuft lokal auf der CPU mit [YuNet aus dem OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) und RTen. Ohne Treffer prüft PicO den Ausschnitt in einer zweiten Größe für Nahaufnahmen. Gespeichert werden die Bereiche und Regler pro Bild. PicO gleicht keine Personen zwischen Bildern ab. Für diese Funktion ist kein API-Schlüssel erforderlich.

PicO enthält das unveränderte Modell `face_detection_yunet_2023mar.onnx` als `src-tauri/yunet.onnx` (SHA-256 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`). [MIT-Lizenz und Copyright](ui/YuNet-LICENSE.txt) liegen der App bei.

## Farbe, Details und Looks

Wenn neben dem Foto genug Platz ist, zeigt **Looks** links die **Sammlungen** als scrollbares Kartendeck. Die Titelbilder zeigen typische Motive der Pakete. Die Zahl auf jeder Karte gibt an, wie viele Looks enthalten sind. Die Vorschau rechts zeigt die Wirkung auf deinem aktuellen Foto. Klicke links auf eine Sammlung und wähle rechts einen Farbfilter oder eine Vorlage aus. Erst diese Auswahl verändert dein Foto. Bei wenig Platz erreichst du alle Sammlungen über die Liste rechts.

Markiere unter **Looks** beim Überfahren einer Filtervorschau das Herz. Das Herz neben der Überschrift zeigt deine Favoriten aus allen Sammlungen. Ein weiterer Klick öffnet wieder die Sammlung. Die Auswahl bleibt lokal nach dem Neustart erhalten. Auch unter **KI anpassen → Looks mitverwenden** kannst du die Favoriten als Sammlung wählen.

Gradationskurve · Farbmischer · Details · LUTs · Lokale Maske

Unter **Bearbeiten → Grundlagen → Gradationskurve** verändert RGB alle drei Farbkanäle gemeinsam. Rot, Grün und Blau lassen sich auch einzeln formen. Links liegen die Schatten, rechts die Lichter. Klicke ins Diagramm, um Punkte hinzuzufügen. Verschiebe sie mit der Maus oder den Pfeiltasten. Umschalt vergrößert die Schrittweite. Doppelklick oder Entf entfernt einen inneren Punkt. Der Pfeil am Kanal setzt nur diesen Kanal zurück, der Pfeil am Abschnitt alle vier. Eigene Presets speichern die Kurven mit.

Die KI kann die Kurve bereits ohne Stilwunsch anpassen. **Licht optimieren** nutzt nur die gemeinsame RGB-Kurve und die Lichtregler. Bei der normalen Analyse stehen auch die einzelnen Farbkanäle zur Verfügung. In der Vorschau kannst du den Kurvenvorschlag abwählen oder die Gesamtstärke anpassen.

Die acht Farbbereiche des HSL-Mischers lassen sich unabhängig in Farbton, Sättigung und Helligkeit regeln. Unter **Looks → Feinabstimmung** können Sättigung und Kontrast der LUT verändert sowie Schatten und Lichter geschützt werden. Die Filterstärke wirkt nur auf die LUT.

### Eigene Presets

Öffne in der oberen Symbolleiste das Lesezeichen **Eigene Presets** links neben **Rückgängig**. Klicke auf **Preset speichern** und vergib einen Namen. Das Preset ist auf allen Arbeitstischen verfügbar. Es speichert die globalen Werte für Licht, Farben, Kurven, Details, Filter, Effekte und Overlay-Ebenen. Ausschnitt, Masken, Gesichter und Retuschen bleiben beim jeweiligen Foto. Bereits gespeicherte Looks sind weiter verfügbar und ändern nur die darin enthaltenen Einstellungen.

Wähle ein Preset aus der Liste. Mit **Gesamtstärke** stellst du die Wirkung auf dem aktuellen Foto ein. Bei 0 % siehst du den Stand vor der Auswahl, bei 100 % die gespeicherten Werte. Bis 150 % kannst du die Wirkung im Rahmen der einzelnen Regler verstärken. Ein erneuter Klick auf das Preset addiert den Effekt nicht. **Vor dem Preset** kehrt zum Ausgangsstand zurück. In **Looks** kannst du unter **Anpassungen** einzelne Werte ändern. Das gespeicherte Preset bleibt dabei erhalten.

Unter **Looks → Anpassungen → Auf Auswahl anwenden** überträgst du das aktive eigene Preset in der gewählten Stärke auf die weiteren markierten Fotos. PicO berechnet die Änderungen für jedes Foto separat.

- **Grundlagen → Effekte** regelt die Stärke des Filmkorns. Korngröße und Rauheit verändern die Struktur und Verteilung. Bei Stärke null bleibt das Foto unverändert. In der Bearbeitungsansicht passt PicO das Korn mit WebGL 2 an jede Zoomstufe an. Beim Verschieben bleibt das Muster am Foto verankert. Prüfe feine Körnung bei **100 % · 1:1**. Ohne WebGL 2 verwendet PicO die Körnung der jeweiligen Vorschaustufe. Der Export berechnet das Korn unabhängig vom Ansichtszoom in der Ausgabeauflösung.
- **Grundlagen → Licht → Tonwertschutz** dämpft die Wirkung von Belichtung und Kontrast an den hellsten und dunkelsten Stellen. **Tonwertkontrast** bietet eigene Kontrastregler mit verschiebbarem Mittelpunkt für Schatten, Mitteltöne und Lichter. Zusätzlich kannst du Schatten aufhellen oder die Schattierung verändern.
- **Farbe → Split Toning** färbt Schatten und Lichter mit getrennten Farbtönen und Sättigungen. Positive Balance verschiebt den Übergang zugunsten der Lichter. **Farbbalance** bietet für Schatten, Mitteltöne und Lichter jeweils die Achsen Cyan–Rot, Magenta–Grün und Gelb–Blau.
- **Farbe → Dämmerung** kombiniert Dichte, Temperatur, Tönung und Abendlicht. Positioniere den Horizont in Prozent der Bildhöhe von oben. Der Regler Spiegelung beeinflusst den Verlauf unterhalb des Horizonts. Setze ihn bei Motiven ohne Wasser auf null. PicO nähert die Lichtstimmung aus Luminar Neo mit weichen Farbverläufen an. Himmel und Wasser werden dabei nicht automatisch erkannt.

Unter **Looks** findest du die sieben **PicO Originals**. **Original** setzt den Farbfilter und seine Feinabstimmung zurück. Die anderen Bearbeitungen bleiben erhalten. PicO ordnet bekannte LUTs nach ihrer Bildwirkung in **Analog Film**, **Cinematic**, **Street & Urban**, **Neon & Night**, **Portrait & Pastel**, **Golden Hour**, **Black & White** und **Artistic** ein. Nur gefüllte Sammlungen erscheinen. Weitere Pakete behalten ihre eigenen Namen. Wenn du auf einer Vorschau verweilst, siehst du die Herkunft der LUT. Vorlagen mit Reglern bleiben separat.

Unter **Looks → Vorlagen mit Reglern** steuerst du die **Gesamtstärke** von 0 bis 150 %. Bei 0 % siehst du die Bearbeitung vor der Vorlage, bei 100 % ihre volle Wirkung. Unter **Feinabstimmung** siehst du die verwendeten Regler mit ihren aktuellen Werten. Passt du einen Wert von Hand an, berücksichtigt die Gesamtstärke diese Änderung. Der Pfeil am einzelnen Regler stellt den Vorlagenwert für die gewählte Stärke wieder her. Der Pfeil neben **Feinabstimmung** setzt alle manuellen Anpassungen der Vorlage zurück. Bei Vorlagen mit LUT findest du dort auch die separate **Filterstärke**.

Ein Akzentpunkt oben bei **Bearbeiten** zeigt Änderungen an den Werkzeugen an, auch wenn sie aus einer Vorlage stammen. Der Punkt bei **Looks** zeigt unabhängig davon, ob ein Look aktiv oder angepasst ist.

Wenn du eine Vorlage auswählst, ersetzt sie den bisherigen Look. Nur eine in der Vorlage verknüpfte LUT wird mit angewendet. Beim Wechsel zu einem Farbfilter nimmt PicO die Regler der vorherigen Vorlage zurück. Von Hand nachjustierte Regler bleiben erhalten. **Strg+Z** und **Strg+Y** stellen die Auswahl samt Bildwirkung wieder her. Auch nach einem Neustart erkennt PicO neu angewendete Vorlagen. Bei älteren Bearbeitungen bleiben die bisherigen Reglerwerte erhalten.

Mitgeliefert werden acht 3D-LUTs mit je 33³ Einträgen aus dem [Lightframes-Paket](https://www.lightframes.si/free-presets-luts), freigegeben unter [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Die CUBE-Dateien liegen in `src-tauri/lightframes-cc0.zip`. Private Pakete bleiben außerhalb der Installationsdateien.

### Spektra

Wechsle unter **Looks** zu **Spektra** und öffne das Bild unter **Filmmaterial**. In der Galerie siehst du dein Foto auf 13 Filmen und in einer zusätzlichen Schwarz-Weiß-Variante. Bewege die Maus über ein Vorschaubild und klicke auf das Herz, um den Film als Favoriten zu markieren. Das Herz neben **Filmmaterial** öffnet deine Lieblingsfilme.

**Film entwickeln**

- **Filmstärke** mischt die Entwicklung mit dem Ausgangsbild. **Filmbelichtung** verändert das Licht vor der virtuellen Aufnahme. Für eine weichere Entwicklung probiere −1 oder −2 (Pull), für mehr Kontrast +1 oder +2 (Push). Bei Portra 800 verwendet PicO für +1 und +2 die zugehörigen Filmprofile. Sonst simuliert PicO diese Wirkung über die Dichtekurve und das Korn.
- Unter **Filmformat** wirkt das Korn bei 16 mm gröber, beim Mittelformat feiner. **Filmkorn** steuert die Struktur in den Farbschichten. Bewege die Maus über das Foto, um die aktuelle Vorschaustufe mit der Lupe bis auf 400 % zu vergrößern. Der Würfel erzeugt eine neue Kornverteilung. PicO merkt sich die Verteilung mit der Entwicklung. Das separate Korn in **Bearbeiten** kann zusätzlich wirken.
- Unter **Licht & Halation** legt **Lichtschwelle** fest, welche hellen Bildteile einen Hof bekommen. Für beleuchtete Straßenszenen probiere **Kino** oder **Neon**. **Lichtstreuung** und **Diffusion** mildern harte Übergänge ab.
- Für Negative stehen sieben Materialien unter **Fotopapier** zur Verfügung. Passe die Helligkeit des Abzugs getrennt von der Filmbelichtung an. Die Oberflächen sind kreative Tonwertvarianten von PicO. Dias werden direkt gescannt. Unter **Farbentwicklung** steuerst du die Farbfilter und das Zusammenspiel der Farbschichten. Zum Schluss bietet **Scanner** Schwarzpunkt, Weißpunkt und Schärfe.

**Filmeinstellungen wiederverwenden**

Über das Lesezeichen in der oberen Leiste speicherst du die gesamte globale Bearbeitung einschließlich der Filmentwicklung als Preset. Mit **Auf Auswahl anwenden** im Spektra-Bereich übernimmst du den Film für die weiteren markierten Bilder.

PicO berechnet in Rust aus den Film- und Papierprofilen getrennte Tabellen für Film, Projektion und Abzug. Dazwischen werden optische Dichten und Lichtwerte mit Gleitkommazahlen verarbeitet. Die Simulation ist auf entwickelte sRGB-Bilder ausgelegt. Sie nähert den analogen Prozess an. Das Ergebnis durchläuft die vorhandene 8-Bit-Bildbearbeitung. Die Kornstruktur kann in verkleinerten Vorschauen anders wirken als im Export. Vorhandene Spektra-Looks ohne Dunkelkammer-Einstellungen behalten ihre frühere Berechnung, bis du die Entwicklung änderst.

Die unveränderten Profile stammen von [Andrea Volpato, spektrafilm](https://github.com/andreavolpato/spektrafilm/tree/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc/src/spektrafilm/data/profiles). Für die Profile und die von PicO daraus abgeleiteten Farbtabellen gilt [CC BY-SA 4.0](ui/SPEKTRAFILM_LICENSE.txt). Die Farbabstimmungen einschließlich der monochromen Variante stammen von PicO. Unter **Einstellungen → Contributors** findest du die Projektlinks und den Lizenztext.

## Persönliche Bibliothek

Über **Einstellungen → Paket-Import → Dateien auswählen** kannst du eine oder mehrere `.picolib`-Dateien von jedem Speicherort importieren. Dafür brauchst du kein OneDrive. Die 64-MiB-Grenze für einzelne Pakete gilt für diese Bibliotheksdateien nicht.

PicO ergänzt deine LUTs, Vorlagen, Overlays, eigenen Presets und Favoriten. Bereits vorhandene Einträge werden übersprungen. Gleichnamige eigene Presets mit unterschiedlichen Einstellungen erhalten einen Namenszusatz wie „(2)“. Verknüpfungen zu Filtern und Overlay-Ebenen bleiben erhalten. Fotos, Projekte und Zugangsdaten sind in einer Bibliothek nicht enthalten. Bei einer fehlerhaften Bibliothek verwirft PicO den Import dieser Datei vollständig.

Über **Einstellungen → Paket-Import → Persönliche Bibliothek** kannst du bei vorhandenem OneDrive-Ordner die automatische Sicherung aktivieren. PicO schreibt importierte LUTs, Reglervorlagen, Overlays, eigene Presets und Favoriten nach `OneDrive/FotoSoftware/PicO-Bibliothek/Bibliothek.picolib`. Fotos, Projektbearbeitungen und Anmeldedaten bleiben lokal. Halte den Ordner privat.

Auf einem neuen Gerät muss diese Datei im lokalen OneDrive-Ordner verfügbar sein. Beim Start mit leerer Bibliothek übernimmt PicO den Inhalt automatisch. **Jetzt sichern** schreibt eine neue Momentaufnahme. Bei abweichenden Beständen bleiben beide erhalten. Es gibt keinen automatischen Abgleich zwischen zwei unterschiedlich bearbeiteten Bibliotheken. Die Sicherung ersetzt kein Backup der Fotoprojekte.

## Pakete importieren

Öffne **Einstellungen → Paket-Import → Dateien auswählen**. Das geht auch ohne geöffnetes Foto. Du kannst mehrere Dateien bis jeweils 64 MiB und gemischte ZIPs etwa von Luminar direkt auswählen, auch mit verschachtelten Archiven. PicO erkennt identische LUTs und Bilddateien und verknüpft passende Vorlagen mit vorhandenen LUTs. Die importierten Inhalte stehen danach allen Arbeitstischen zur Verfügung. Beim Import bleibt das aktuelle Foto unverändert.

- **LUTs** unterstützen RGB-3D-CUBE-Tabellen mit 2 bis 65 Stützstellen je Achse.
- **Luminar Neo** lässt sich als LNPC-Sammlung oder einzelne LMPS-Vorlage einlesen, auch innerhalb einer ZIP-Datei. PicO übernimmt unterstützte globale Regler aktiver Ebenen. Separate LUTs und gleichnamige Vorlagen im Paket sind unabhängig wählbar. Bei einem gemischten Kit kannst du beispielsweise eine Vorlage wählen und anschließend mehrere Overlays darüberlegen.
- Unter **Looks** enthält die Sammlungsauswahl sowohl **Farbfilter** als auch **Vorlagen mit Reglern**. Die Vorschau einer Vorlage zeigt die unterstützten Einstellungen aus Luminar-, Aurora- und Lightroom-Vorlagen. Einträge mit dem Zusatz „LUT“ verknüpfen die Regler mit einer Farbtabelle. Die Wirkung ist angenähert. Proprietäre Effekte, KI-Masken und spezielle Farbprofile bleiben außen vor.
- **Kreativ → Overlays** enthält die importierten JPEG-, PNG- und WebP-Bilder. Die Bilder werden auch beim Export lokal eingerechnet.

## KI anpassen

Das Funkensymbol **KI anpassen** oben neben **Looks** öffnet die rechte Seitenleiste. Das Foto bleibt in der großen Ansicht. **Licht optimieren** schlägt direkt eine Anpassung von Belichtung, Kontrast, Lichtern, Schatten, Weiß und Schwarz vor. Wunschtext und Filterauswahl gelten nur für **Analysieren**.

Mit **Looks mitverwenden** darf die KI einen Farbfilter aus der gewählten Sammlung vorschlagen oder beim bisherigen Look bleiben. Der Schalter ist anfangs aus. Pro Anfrage stehen bis zu 32 Filter zur Auswahl. Größere Sammlungen sind in Gruppen aufgeteilt. PicO sendet dafür kurze Stilbeschreibungen oder sechs RGB-Farbproben pro LUT. Namen und Pfade der Filter bleiben lokal. Im Vorschlag lässt sich der Filter einzeln abwählen.

![KI-Seitenleiste im Editor mit Lichtoptimierung und eigenem Wunsch](docs/ki.jpg)

 Ein leeres Wunschfeld führt zu einer natürlichen Korrektur. Ein Stil lässt sich frei beschreiben oder mit „Verträumt“, „Analogfilm“, „Goldene Stunde“, „Kino“, „VHS“ oder „Verlauf“ vorgeben. Bei leerem Wunsch sind Änderungen an Kreativwerkzeugen gesperrt. Die Vorschau mit simuliertem KI-Vorschlag zeigt, wie du die Effekte einzeln abwählst. Die erste Auswahl ist [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol), daneben steht [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) zur Verfügung. Die letzte Modellwahl bleibt lokal gespeichert. Bei fehlender Freigabe wechselt PicO das Modell nicht automatisch.

**Licht optimieren** und **Analysieren** senden eine JPEG-Vorschau ohne EXIF (maximal 1.024 Pixel Kantenlänge), gegebenenfalls den Wunsch, Reglerwerte, den Aktivitätsstatus der LUT und Helligkeitsperzentile an die OpenAI Responses API. Die Analyse verwendet `store: false` und [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs). Dateinamen, Tags und LUT-Dateien bleiben lokal. Antworten dürfen nur die freigegebenen Regler beeinflussen. Unbekannte oder doppelte Regler werden abgelehnt, die Änderungen begrenzt. Mit der Option „Leuchten“ unter „Effekte“ können helle Bildteile sanft in ihre Umgebung ausstrahlen.

PicO rendert den Vorschlag lokal und zeigt die Werte vor und nach der Anpassung. Stärke, einzelne Häkchen und der Vorher-nachher-Vergleich benötigen keine weiteren Anfragen. **Übernehmen** ändert das gewählte Foto in einem rückgängig zu machenden Schritt. Ausschnitt und Masken bleiben erhalten. Nur wenn du einen vorgeschlagenen Filter übernimmst, ersetzt er die bisherige LUT samt Feinabstimmung. Die Bildverarbeitung verwendet beim Export die volle Auflösung des Ausschnitts. Bei „Als Preset speichern“ merkt sich PicO den Namen und die tatsächlich übernommenen Änderungen relativ zu den vorherigen Reglerwerten. Ausgewählte Filter und Kreativeffekte speichert PicO mit festen Werten einschließlich Vorlage und Verlaufsfarbe. Über das Lesezeichen **Eigene Presets** können diese auch auf anderen Fotos angewendet werden. Die Analyse selbst sowie der Wunschtext werden nicht in die Sitzungsdatenbank geschrieben.

## Optionale KI-Retusche

Eine einzelne KI-Kopie kannst du im Fotoeditor mit **Entf** oder über **… → In den Papierkorb** entfernen. Bestätige direkt über dem aktiven Vorschaubild mit **In den Papierkorb**. Mit **Esc** kannst du abbrechen. Nach Bestätigung landet die KI-Kopie als JPEG im Systempapierkorb. Ihre PicO-Bearbeitungen werden entfernt. Original, weitere KI-Kopien und bereits exportierte Bilder bleiben erhalten.

**KI → Retusche** bietet Vorlagen für Hautretusche, T-Shirt-Farben und den Hintergrund sowie ein freies Textfeld. Für ein T-Shirt gibst du die gewünschte Zielfarbe als Farbname oder Hexcode ein. Unter **KI → Anpassen** bleiben die Vorschläge für Licht, Farben und Looks. Bei beiden Aktionen zeigt ein Wellenschein direkt auf dem Foto die laufende Anfrage an. PicO berechnet den aktuellen Bildstand lokal und erzeugt ein JPEG ohne EXIF. Der Dateiname bleibt lokal. Nach ausdrücklicher Freigabe übermittelt PicO das auf der Arbeitsfläche gezeigte JPEG und die Anweisung mit einer Ergänzung zum Erhalt unveränderter Bildteile an [GPT-Image-2.6 Sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst). Der [Image-Edit-Endpunkt](https://developers.openai.com/api/reference/resources/images/methods/edit) erhält `store: false`, Qualität `high` oder `max` und `complexity: high`. Bildseiten müssen Vielfache von 16 sein und das Ergebnis ist auf 8.294.400 Pixel und 3.840 Pixel pro Seite begrenzt. Die Eingangsgröße steht mit dem Dateinamen auf dem Bild, die Ausgabegröße im Seitenmenü. Die Ausgabe kann auch außerhalb des gewünschten Bereichs abweichen.

Der Vergleich zeigt den aktuellen Bildstand und die KI-Fassung. Die Trennlinie lässt sich verschieben, mit dem Mausrad zoomst du in beide Fassungen gleichzeitig. Erst beim Übernehmen entsteht eine lokale JPEG-Kopie in der SQLite-Tabelle `ai_copies`. Die Kopie steht neben dem Ausgangsfoto, erbt die Tags und kann selbst bearbeitet, ausgewählt, exportiert oder zu Immich gesendet werden. Beim Entfernen des Arbeitstisches werden auch seine lokalen KI-Kopien entfernt. Zuvor alle gewünschten Kopien exportieren. Die Vorschläge werden in der App nur im Arbeitsspeicher gehalten. Die Benutzeroberfläche sendet ohne ausdrückliche Freigabe keine OpenAI-Anfrage. Abbrechen beendet das lokale Warten. Bereits ausgelöste API-Kosten können bestehen bleiben.

## Lokale Personenmaske

Unter **Bearbeiten → Lokale Maske** malst du den Vordergrund mit dem Pinsel oder wählst Personen automatisch aus. Die Maske teilt das Foto in zwei Ebenen. Klicke auf **Vordergrund** oder **Hintergrund**, um Belichtung, Kontrast, Sättigung und wahlweise Weichzeichnung oder Schärfung getrennt einzustellen. So kannst du das Motiv aufhellen und gleichzeitig den Hintergrund abdunkeln. Das Auge neben jeder Ebene schaltet ihre Korrekturen aus und wieder ein.

In den Miniaturen steht Weiß für den Bereich der jeweiligen Ebene. **Maske zeigen** markiert die ausgewählte Ebene im Foto. Der Pinsel erweitert den Bereich, der Radierer verkleinert ihn. **Weiche Kante** regelt den gemeinsamen Übergang. **Umkehren** vertauscht die Bereiche beider Ebenen.

**Personen auswählen** markiert erkannte Personen im aktuellen Bildausschnitt. Prüfe die rosa Vorschau und klicke für einen neutralen Start auf **Als Maske übernehmen**. Alternativ kannst du direkt den Hintergrund weichzeichnen oder die Personen schärfen bzw. weichzeichnen. Erst die Bestätigung ersetzt die bisherige Maske samt Einstellungen. Die Auswahl folgt späteren Ausschnitten und Drehungen. Alte Masken bleiben nutzbar.

Die Erkennung nutzt [PPHumanSeg aus dem OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/human_segmentation_pphumanseg) auf der CPU über [RTen](https://github.com/robertknight/rten). Sie benötigt weder einen API-Schlüssel noch einen Download. Mehrere erkannte Personen werden gemeinsam ausgewählt. Bei kleinen oder verdeckten Personen, einzelnen Haaren und ähnlichen Hintergrundfarben können Teile fehlen. Bei zu geringer Sicherheit bleibt die bisherige Maske erhalten.

Das Modell in `src-tauri/pphumanseg.onnx` ist die unveränderte Datei `human_segmentation_pphumanseg_2023mar.onnx` (SHA-256 `552d8a984054e59b5d773d24b9b12022b22046ceb2bbc4c9aaeaceb36a9ddf24`). [Lizenz und Copyright](ui/PPHumanSeg-LICENSE.txt) sind in der App enthalten. Das Testporträt in `tests/astronaut.png` zeigt Eileen Collins (NASA, gemeinfrei, über [scikit-image](https://scikit-image.org/docs/stable/api/skimage.data.html#skimage.data.astronaut)).

### KI-Fokus für einzelne Personen

1. Öffne **Bearbeiten → Lokale Maske**. Male mit dem Pinsel über den unscharfen Bereich. Bei einem Porträt kannst du auch **Personen auswählen → KI-Fokus für Personen** wählen. Das startet mit **Fehlfokus** bei 55 %. Auf Gruppenbildern erfasst die Automatik mehrere Personen. Nutze den Radierer oder markiere gezielt nur ein Gesicht mit dem Pinsel.
2. Wähle **Vordergrund** oder **Hintergrund** und unter **KI-Fokus** den passenden Modus. **Fehlfokus** eignet sich für leicht weiche Konturen, **Bewegung** für kurze Wischspuren. Prüfe bei starker Vergrößerung besonders die Augen, Haare und Gesichtskanten.
3. Regle die **Stärke** zwischen 0 und 100 %. Bleiben die Konturen weich, aktiviere **Größere Unschärfe**. PicO kombiniert dann die feinen Details mit einer zweiten Berechnung für breitere Konturen. Diese Option ist pro Ebene gespeichert und standardmäßig aus.
4. Bei 25 % Zoom sind feine Unterschiede oft kaum sichtbar. Mit **1:1** neben KI-Fokus springst du bei größeren Fotos zur Auswahl in Originalgröße. Mit **Einpassen** siehst du wieder das ganze Foto. Halte das Auge direkt neben **KI-Fokus** gedrückt oder klicke es an, um nur diese Korrektur der gewählten Ebene auszublenden. Ein weiterer Klick oder Esc beendet den Vergleich. Erneutes Anklicken des aktiven Modus entfernt die Korrektur.

KI-Fokus, Schärfen und Weichzeichnen schließen sich innerhalb einer Ebene aus. Du kannst zum Beispiel Fehlfokus im Vordergrund korrigieren und den Hintergrund weichzeichnen. Die Ebenen teilen sich die Maske und ihre weiche Kante. Das Original bleibt erhalten. Die Korrektur wird mit dem Foto gespeichert, lässt sich rückgängig machen und wird beim Export in der Auflösung des Ausschnitts neu berechnet. In der verkleinerten Vorschau kann sie deshalb anders wirken. Eine Vergrößerung beim Export ist optional.

PicO verwendet zwei eigene kleine neuronale Netze für Helligkeitskorrekturen. Das [Trainingsskript](tools/train-focus.py) erzeugt synthetische Kanten, Strukturen und Unschärfen. Die Modelle arbeiten lokal ohne Download, API-Schlüssel oder Gesichtsgenerierung. Die Hardwarewahl unter **Einstellungen → Export** gilt für Vorschau und Export. Stark verfehlter Fokus und lange Bewegungsspuren lassen sich nur begrenzt korrigieren. Reduziere bei Rauschen oder hellen Säumen die Stärke.

## Fotos lokal mit KI vergrößern

Klicke im Raster, im Filmstreifen oder auf dem großen Foto mit der rechten Maustaste auf ein Bild. Wähle **KI-Vergrößerung → 2×** oder **4×** und dann **Vergrößern und vergleichen**. Während PicO rechnet, erscheint eine Lichtwelle auf dem Foto. Die Seitenmenüs weichen vorübergehend dem Vergleich. Die obere Leiste und der Filmstreifen bleiben sichtbar. Ziehe die Trennlinie, zoome mit dem **Mausrad** und verschiebe den vergrößerten Ausschnitt mit gedrückter mittlerer Maustaste.

**Übernehmen** ersetzt die Bildbasis dieses Fotos in PicO. PicO speichert das vergrößerte, unbeschnittene Bild verlustfrei in der lokalen Datenbank. Die Originaldatei bleibt unverändert. Beide Ansichten im Vergleich zeigen deine aktuellen Bearbeitungen. Zuschnitt, Masken und Effekte bleiben separat einstellbar und werden nur einmal angewendet. Auch beim Wechsel von 2× auf 4× beginnt PicO wieder mit dem Original. Über **KI-Vergrößerung → Zurück zum Original** entfernst du die Vergrößerung und behältst deine Bearbeitungen.

Mit **Verwerfen** oder **Esc** kehrst du ohne Änderung zur bisherigen Ansicht zurück. Während der Berechnung kannst du mit **Abbrechen** oder **Esc** stoppen.

Für eine einmalige Vergrößerung beim Export wählst du **Lokal herunterladen → Auflösung → KI · 2×** oder **KI · 4×**. PicO vergrößert den gewählten Ausschnitt und wendet anschließend die Effekte und Overlays an. Ein Ausschnitt von 1.200 × 800 Pixeln ergibt damit 2.400 × 1.600 oder 4.800 × 3.200 Pixel. Bei bereits übernommenen Vergrößerungen exportiert **Aktuelle Größe** das Foto ohne weiteren KI-Durchlauf.

Die KI-Ausgabe beim Export ist ein JPEG mit der eingestellten Qualität oder ein TIFF mit 8 Bit je Farbkanal. Bei RAW-Fotos verwendet die KI eine neutrale Entwicklung des Originals. Für eine RAW-Entwicklung mit 16 Bit kehre zum Original zurück, wähle **Originalgröße** und beachte die Hinweise unter [RAW-Fotos entwickeln](#raw-fotos-entwickeln). Die KI kann Details ergänzen, die im Original fehlen. Prüfe besonders Gesichter, Schrift und feine Muster.

PicO rechnet lokal ohne Modelldownload oder API-Schlüssel. Große Fotos können mehrere Minuten dauern. Die Grenze liegt bei 120 Megapixeln und 65.535 Pixeln pro Seite im Ergebnis. Mit **Abbrechen** stoppst du die Vergrößerung nach der laufenden Kachel. Schon gespeicherte Dateien bleiben erhalten.

PicO verwendet [LocalSR Photo S von Hermes Reisner](https://github.com/HerRei/localsr-models/releases/tag/v1) unter [CC BY 4.0](ui/LocalSR-LICENSE.txt). Das unveränderte FP32-Modell `4xLocalSRPhoto_PULSE-64x8.onnx` liegt als `src-tauri/localsr_photo_s.onnx` bei. PicO berechnet überlappende Kacheln in vierfacher Auflösung. Für 2× verkleinert PicO jede Kachel anschließend mit Lanczos3 und übernimmt nur den inneren Bereich.

### Hardware für KI-Vergrößerung und KI-Fokus

Unter Windows öffnest du **Einstellungen → Export → KI-Vergrößerung und KI-Fokus → Hardware testen**. Der Test verwendet das mitgelieferte Manarola-Foto. Nach einem Aufwärmdurchlauf misst PicO pro Modell den Mittelwert aus zwei Durchläufen inklusive Datenübertragung. Eine Testkachel misst bei der Vergrößerung 192 × 192 Pixel, bei Fehlfokus und Bewegung jeweils 256 × 256 Pixel. Startzeit, Kachelüberlappung, Maskengröße und Dateiausgabe beeinflussen die Gesamtdauer eines Fotos.

**Automatisch** wählt für jedes Modell das Gerät mit der kürzesten gemessenen Kachelzeit, das die Bildprüfung besteht. Die Ergebnisse gelten bis zum Beenden oder zum nächsten Test. Ohne vorherigen Test prüft PicO die Geräte bei der ersten Verwendung des jeweiligen Modells. Das kann durch die NPU-Kompilierung einige Sekunden dauern.

- **GPU** verwendet Windows ML mit DirectX. Die Rechenzeit hängt von Grafikkarte und Treiber ab.
- **NPU** ist experimentell für AMD Phoenix und Hawk Point (PCI 1022:1502). Getestet mit [AMD-Treiberpaket 376](https://ryzenai.docs.amd.com/en/1.8/inst.html) und [AMD Ryzen AI 1.5 für Windows](https://github.com/amd/RyzenAI-SW/tree/v1.7.1/Ryzen-AI-CVML-Library/windows/onnx/ryzen15). Die AMD-Laufzeit wird separat installiert. PicO verwendet `RYZEN_AI_INSTALLATION_PATH` oder, falls nicht gesetzt, `%LOCALAPPDATA%\PicO\RyzenAI`. Für die getestete Version liegen die AMD-DLLs und `vaip_config_npu_1.json` unter `deployment`, die Firmware unter `voe-4.0-win_amd64/xclbins/phoenix/4x4.xclbin`. Nach der Installation PicO neu starten und **Hardware testen** anklicken. PicO prüft die Zuordnung der Faltungen zur NPU im AMD-Bericht, die Vitis-AI-Ausführung im Laufzeitprofil und die Bildqualität. Einzelne Operationen laufen auf der CPU.
- **CPU** funktioniert auch unter Linux und benötigt keine zusätzliche Installation. Die manuelle CPU-Wahl überspringt den Gerätetest.

Bei Ausfall eines Geräts berechnet PicO die betroffene Maskenebene oder Vergrößerung mit einem anderen Gerät vollständig neu. Fortschritt und Exportdetails zeigen bei der Vergrößerung das tatsächlich verwendete Gerät.

Für die AMD-NPU enthält PicO drei INT8-Modelle mit fester Eingabegröße. Die Konvertierungsskripte für [LocalSR](tools/localsr-int8.py) und [KI-Fokus](tools/focus-int8.py) verwenden die Beispielbilder aus `entwurf/fotos` zur Kalibrierung. Bei LocalSR bleiben Interpolation, letzte Faltung und Bildrekonstruktion in FP32. Durch die geringere Genauigkeit können sich feine Details verändern. Der Hardwaretest setzt für die Vergrößerung mindestens 32 dB PSNR für die NPU und 45 dB für die GPU gegenüber der CPU-Ausgabe voraus. Bei KI-Fokus muss der quadratische Mittelwert des Fehlers unter 1,5 Helligkeitsstufen und unter 45 % der Referenzkorrektur liegen.

## Rückmeldung zum Export

Wenn du von 20 bereits übertragenen Fotos drei bearbeitest, kannst du alle 20 im Ordner markiert lassen. Beim nächsten Immich-Export zeigt PicO die drei Änderungen mit Bild und Dateinamen. Die übrigen 17 sind für diesen Export abgewählt. Wenn auch neue Fotos in der Auswahl sind, kannst du diese als Gruppe ausschließen.

Mit **Als Hauptbild stapeln** wird die neue Fassung zum Titelbild und die bisherige bleibt im Stapel. PicO schlägt diese Option bei mehreren Fotos vor, wenn die Verbindung die Rechte `asset.read` und `stack.create` bestätigt hat. Mit **Separat hochladen** bleibt das frühere Foto selbstständig. Mit **Überspringen** nimmst du die Änderungen aus dem Export. Keine dieser Optionen löscht frühere Fassungen.

Identische Fassungen werden auch bei erneuter Auswahl nur geprüft. Dabei kannst du fehlende Tags ergänzen. Für ein einzelnes Foto gibt es dafür **Nur Tags ergänzen**.

PicO vergleicht die Prüfsumme der fertigen Datei mit dem lokalen Übertragungsprotokoll für diese Serveradresse und diesen API-Schlüssel. Umbenennen allein ändert die Prüfsumme nicht. Eine andere Bearbeitung oder JPEG-Qualität kann eine neue Datei ergeben. Der Verlauf kann veraltet sein, wenn du Fotos in Immich gelöscht hast.

Über **Originale in Immich suchen** kannst du bei unbekannten Fotos zusätzlich den Server fragen. PicO sendet dafür nur Prüfsummen der Originaldateien und laufende Nummern an `/api/assets/bulk-upload-check`. Gefundene Originale merkt sich PicO für diese Verbindung. War nur eine frühere Bearbeitung auf dem Server und fehlt die lokale Zuordnung, lässt sie sich über das Original allein nicht erkennen.

Bei lokalem Export und Immich erscheint rechts unten eine kurze Meldung. Öffne **Details** für Ziel und Ergebnis je Foto. Die Meldung bleibt bei Fehlern und angehaltenen Übertragungen stehen. Bei Erfolg verschwindet sie nach fünf Sekunden. Die Zeit pausiert, solange du die Maus darüber hältst, mit der Tastatur in der Meldung navigierst oder die Details geöffnet hast. **Esc** oder das **X** schließt sie sofort. Die Animation berücksichtigt die Einstellung für reduzierte Bewegung.

Nach einem lokalen Export öffnest du die gespeicherte Datei direkt in der Standard-App. Klicke unter **Details** auf die Dateizeile oder wähle sie mit **Tab** aus und drücke **Enter**. Auch bei einem Formatwechsel oder einer automatisch nummerierten Kopie öffnet PicO die exportierte Fassung.

## Fotos aus Immich bearbeiten

1. Öffne **Immich** auf dem Startbildschirm oder **Immich durchsuchen** unter dem Kameraabgleich. Ohne Verbindung öffnet PicO zunächst die Einstellungen.
2. Der Kalender zeigt zuerst den aktuellen Monat. Die Zahlen beziehen sich auf Medien, einschließlich Videos. Klicke auf einen Aufnahmetag. Das funktioniert auch ohne Tageszahlen. Alternativ kannst du ein Schlagwort, ein Album, eine Person, Favoriten oder die Uploads der letzten 30 Tage öffnen und nach Aufnahmetag eingrenzen. **Alle Fotos** ist eine eigene Auswahl.
3. Markiere die gewünschten Vorschauen und klicke auf **Am Arbeitstisch öffnen**. **Weitere Fotos laden** erweitert die Liste. **Alle geladenen auswählen** gilt nur für die bisher geladenen Treffer. Pro Arbeitstisch sind bis zu 2.000 Fotos möglich. PicO zeigt unterstützte Fotoformate aus der normalen Zeitleiste an. Videos, HEIC, gesperrte, archivierte und gelöschte Dateien bleiben außen vor.
4. Zum Bearbeiten lädt PicO das Original aus Immich. Ein in Immich gesetzter Zuschnitt wird dabei nicht übernommen. Die Bearbeitung und Auswahl bleiben lokal, bis du einen Export bestätigst. Du kannst einen Arbeitstisch entfernen, ohne dabei auf dem Server Fotos zu löschen.

### In Immich speichern

Klicke mit der rechten Maustaste auf ein bearbeitetes Immich-Foto und wähle **In Immich speichern**. Der Exportbutton oben rechts funktioniert auch für mehrere ausgewählte Fotos. Wenn alle gewählten Fotos bearbeitete Immich-Originale sind, kannst du zwischen zwei Varianten wählen.

- **Als Hauptbild stapeln** lädt die fertige JPEG-Fassung hoch und stellt sie im Stapel vor das Original. Bei einem vorhandenen Stapel wird die neue Fassung zum Titelbild. Alben (auch geteilte) und Immich-Tags übernimmst du bei Bedarf über die entsprechenden Häkchen. Freigabelinks werden nicht kopiert.
- **Als Kopie speichern** verwendet den normalen Immich-Upload. Identische Dateien kann Immich als Duplikate erkennen. Für eine Datei auf deinem Rechner wählst du **Lokal herunterladen**.

PicO lädt nach Bedarf Vorschauen und Originale bis 256 MiB. Unter **Einstellungen → Immich** kannst du den lokalen Cache begrenzen, leeren oder abschalten. Die Voreinstellung ist 1 GiB. PicO entfernt zuerst die am längsten ungenutzten Downloads. Bearbeitungen bleiben beim Leeren erhalten. Die Arbeitstische sind an die Verbindung und die ID des API-Schlüssels gebunden. Beim Trennen werden sie ausgeblendet. Trennen löscht den lokalen Cache nicht.

## Immich-Verbindung

Im Seitenmenü des Zahnrads wählst du **Immich**. Die Zugangsdaten kommen aus dem Konto der Fotografin. Der Schlüssel liegt im Systemschlüsselbund. Die Serveradresse und ein lokales Übertragungsprotokoll liegen in der SQLite-Datenbank. PicO folgt beim Senden keinen HTTP-Weiterleitungen.

Die HTTP-Freigabe gilt für die gespeicherte Adresse einschließlich Port und API-Pfad. Beim erneuten Öffnen ist das Häkchen auch für bestehende Verbindungen sichtbar. Mit **Verbindung prüfen** verwendest du den hinterlegten Schlüssel, ohne ihn neu einzugeben. **Trennen** entfernt die Verbindung und ihre Freigabe. Bei einem anderen HTTP-Ziel sind Schlüssel und Zustimmung erneut erforderlich. PicO prüft dabei nicht, mit welchem WLAN der Rechner verbunden ist.

Der Client fragt `/api/server/version` und `/api/api-keys/me` ab. Upload über `POST /api/assets`, optionale Tags über `PUT /api/tags` und `PUT /api/tags/assets`. Die Implementierung berücksichtigt die Pflichtfelder älterer 2.x-Server. Erforderlich sind `asset.upload`, für Tags zusätzlich `tag.create` und `tag.asset`. Siehe [Immich-API](https://docs.immich.app/api/) und [Upload-Anleitung](https://docs.immich.app/guides/python-file-upload/).

Zusätzlich zum Upload benötigt der Schlüssel für den Arbeitstisch `asset.read`, `asset.view` und `asset.download`. Je nach Funktion sind weitere Rechte nötig. Die Tageszahlen setzen eine passende Immich-Version und `user.read` voraus. Für die Listen brauchst du jeweils `album.read`, `person.read` oder `tag.read`. Für Stapel wird `stack.create` benötigt, für die Albumübernahme `asset.copy`. Ändere die Berechtigungen möglichst am bestehenden Schlüssel.

## Entwicklung

Die [Release-Anleitung](tools/RELEASE.md) beschreibt, wie du Windows-Setup und AppImage signierst und den Update-Kanal prüfst.

- Die [Phosphor-Icons](https://github.com/phosphor-icons/core) verwenden die Stile Duotone und Regular und liegen lokal bei ([MIT-Lizenz](ui/Phosphor-LICENSE.txt)). Bei Änderungen an der Auswahl in `scripts/icons.mjs` erzeugt `npm.cmd run icons` die eingebettete Datei `ui/icons.js` neu.

Für Linux sind Node.js, stabiles Rust und die [Tauri-Abhängigkeiten](https://v2.tauri.app/start/prerequisites/) erforderlich. Nach `npm ci` erstellt `npm run build` ein AppImage. Die [Linux-Pipeline](.github/workflows/linux.yml) führt die Rust-Tests aus und prüft den Start unter X11 und Wayland.

Unter Windows benötigst du Node.js, Rust mit MSVC, Visual Studio C++ Build Tools, das Windows SDK und WebView2. In PowerShell im Projektordner ausführen.

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
npm.cmd ci
npm.cmd run dev
```

- `npm.cmd test` startet die Rust-Tests und baut eine eigene Testversion mit separaten Daten und kontrollierten Eingabe- und Ausgabeordnern. Playwright steuert nur deren WebView2-Fenster. Der Immich-Test verwendet einen lokalen HTTP-Testserver und einen zufälligen Kontobezeichner mit Testschlüssel. Die Testversion ist nicht für die Auslieferung geeignet.
- Optional verweist `PICO_RAW_CHECK` auf einen Ordner mit RAW-Testdateien. Der Windows-Test verwendet daraus `7748.RAF` von [raw.pixls.us](https://raw.pixls.us/) und das eingebettete JPEG der Fujifilm X-M5. Er prüft Kameraimport, Paarbildung, Bearbeitung, TIFF-Bittiefe, JPEG-Zuschnitt und Wiederherstellung. Mit `cargo test --manifest-path src-tauri/Cargo.toml --release --features custom-protocol raw::camera_samples -- --ignored` lassen sich alle RAW-Dateien in diesem Ordner zusätzlich direkt durch die Entwicklung in `src-tauri/src/raw.rs` schicken. Die Beispieldateien sind separat zu beziehen.
- `npm.cmd run build` erstellt die reguläre Anwendung und den NSIS-Installer unter `src-tauri/target/release/bundle/nsis/`. Nach dem Testlauf erneut bauen.
- `python tests/verify_bundle.py` prüft das NSIS-Paket dieser Version und vergleicht den eingebetteten Programmcode mit dem Release-Build.
- Die Dateien in `ui/` sind die Oberfläche der App. Die schwebenden Leisten und Menüs liegen in `ui/studio.js` und `ui/studio.css`. Die Vorschaubilder und der hochauflösende Export verwenden dieselbe Rust-Bildverarbeitung in `src-tauri/src/photo.rs` und `src-tauri/src/develop.rs`. `ui/bild.js` verwaltet Standardwerte, die Koordinatentransformation der Maske und das Histogramm. Der Import und die Bildmischung liegen in `src-tauri/src/luts.rs`, `src-tauri/src/templates.rs` und `src-tauri/src/overlay.rs`. Die Oberfläche dafür liegt in `ui/pakete.js`, die Konturauswahl in `src-tauri/src/assistant.rs` und die Retusche in `src-tauri/src/retouch.rs`. Die Fotoanalyse liegt in `src-tauri/src/grade.rs` und `ui/anpassen.js`. Die Desktop-Tests prüfen die Dialoge mit simulierten Antworten ohne kostenpflichtige Anfragen.

Das Startbild ist [Manarola von Sander Crombach](https://unsplash.com/photos/a-small-village-on-a-cliff-by-the-ocean-88-498U_yAM), verwendet unter der [Unsplash-Lizenz](https://unsplash.com/license). Die [Bildnachweise der Testserie](entwurf/fotos.md) liegen bei.


Das [Immich-Symbol](https://github.com/immich-app/immich/blob/main/design/immich-logo.svg) stammt aus dem offiziellen Immich-Projekt. PicO ist ein eigenständiges Projekt.

