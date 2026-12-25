# PicO veröffentlichen

Die GitHub-Pipeline baut und startet das Linux-AppImage. Beide Plattformen werden anschließend auf dem Windows-Rechner signiert. Der private Schlüssel bleibt außerhalb des Projekts unter `~/.tauri/pico-updater.key`. Bewahre ihn zusätzlich in einer verschlüsselten Sicherung auf. Bereits installierte Versionen akzeptieren nur Pakete, die mit diesem Schlüssel signiert wurden. Mit `PICO_SIGNING_KEY_PATH` lässt sich ein anderer Speicherort angeben. Die passende Datei mit der Endung `.pub` muss danebenliegen.

## Vorbereiten

Erhöhe die Version in `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` und `src-tauri/Cargo.lock`. Prüfe vor dem Push die Tests. Die Befehle laufen in PowerShell im Projektverzeichnis. Nach dem Test ist ein regulärer Build erforderlich, damit die Testversion nicht im Setup landet.

```powershell
npm.cmd ci
npm.cmd test
# Lokale Benutzernamen aus den vom Compiler eingebetteten Dateipfaden entfernen.
$env:CARGO_ENCODED_RUSTFLAGS = "--remap-path-prefix=$env:USERPROFILE=/build"
npm.cmd run build
python tests/verify_bundle.py
```

Pushe den geprüften Commit auf `main`. Warte, bis der Linux-Workflow desselben Commits erfolgreich ist. Wenn nur Dokumentation geändert wurde, starte den Workflow über `gh workflow run linux.yml --ref main`. Prüfe bei mehreren Durchläufen die Commit-ID. Der Download-Ordner sollte leer sein.

```powershell
$version = (Get-Content -Raw src-tauri/tauri.conf.json | ConvertFrom-Json).version
$run = gh run list --workflow linux.yml --commit (git rev-parse HEAD) --status success --limit 1 --json databaseId --jq '.[0].databaseId'
if (!$run -or $run -eq 'null') { throw 'Linux-Build fehlt' }
gh run download $run -n pico-linux-x86_64 -D "output/linux-$run"
node tools/prepare-release.mjs "output/linux-$run/PicO-x86_64.AppImage"
cargo run --manifest-path src-tauri/Cargo.toml --release --features custom-protocol --locked --example verify_release -- "Release/$version"
```

Die letzte Prüfung liest `latest.json` und kontrolliert beide Pakete mit dem in PicO hinterlegten öffentlichen Schlüssel. Bei Fehlern vor der Veröffentlichung abbrechen.

## Auf GitHub freigeben

Verwende für jede Version einen neuen Tag. Lade nur die sieben genannten Dateien hoch. Prüfe den Entwurf und veröffentliche ihn anschließend als aktuelle stabile Version.

```powershell
git tag -a "v$version" -m "PicO $version"
git push origin "refs/tags/v$version"
$assets = 'PicO-Setup-x64.exe','PicO-Setup-x64.exe.sig','PicO-x86_64.AppImage','PicO-x86_64.AppImage.sig','install-omarchy.sh','latest.json','SHA256.txt' | ForEach-Object { "Release/$version/$_" }
gh release create "v$version" --verify-tag --draft --title "PicO $version" --generate-notes @assets
gh release view "v$version" --json assets --jq '.assets[].name'
```

```powershell
gh release edit "v$version" --draft=false --latest
cargo run --manifest-path src-tauri/Cargo.toml --release --features custom-protocol --locked --example verify_release -- --online
```

Der Onlinetest simuliert eine ältere PicO-Version. Er lädt über den öffentlichen Update-Kanal beide Pakete herunter und kontrolliert die Signaturen, ohne sie zu installieren.
