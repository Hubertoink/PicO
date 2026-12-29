#!/usr/bin/env bash
# Register an already downloaded PicO AppImage for the current desktop user.
set -euo pipefail
src=${1:-"$(dirname -- "$0")/PicO-x86_64.AppImage"}
[[ $(uname -m) == x86_64 && -s "$src" ]] || { echo 'PicO benötigt Linux x86_64 und eine lokale PicO-x86_64.AppImage.' >&2; exit 1; }
[[ $(head -c 4 "$src") == $'\x7fELF' ]] || { echo 'Ungültige AppImage-Datei.' >&2; exit 1; }
data=${XDG_DATA_HOME:-"$HOME/.local/share"}
dest="$HOME/.local/opt/pico"
apps="$data/applications"
icons="$data/icons/hicolor/scalable/apps"
id=app.pico.fototisch
mkdir -p "$dest" "$apps" "$icons"
if ! [[ "$src" -ef "$dest/PicO.AppImage" ]]; then
  tmp=$(mktemp "$dest/.pico.XXXXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  install -m 755 -- "$src" "$tmp"
  mv -f -- "$tmp" "$dest/PicO.AppImage"
fi
cat > "$icons/$id.svg" <<'ICON'
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36" width="1024" height="1024">
<rect x="1" y="1" width="34" height="34" rx="8" fill="#222224"/>
<circle cx="18" cy="18" r="13.35" fill="#ff814d"/>
<path d="M12.45 18 15.23 13.2H20.77L23.55 18 20.77 22.8H15.23Z" fill="#222224"/>
<defs><path id="blade" d="M4 13.2H20.8"/></defs>
<g stroke="#222224" stroke-width="1.55"><use href="#blade"/><use href="#blade" transform="rotate(60 18 18)"/><use href="#blade" transform="rotate(120 18 18)"/><use href="#blade" transform="rotate(180 18 18)"/><use href="#blade" transform="rotate(240 18 18)"/><use href="#blade" transform="rotate(300 18 18)"/></g></svg>
ICON
cat > "$apps/$id.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=PicO
Comment=Fotos sichten und bearbeiten
Exec="$dest/PicO.AppImage"
Icon=$id
Terminal=false
Categories=Graphics;Photography;
StartupNotify=true
Actions=SoftwareRendering;

[Desktop Action SoftwareRendering]
Name=Mit Software-Rendering starten
Exec=env WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 "$dest/PicO.AppImage"
DESKTOP
echo "PicO ist im App-Menü verfügbar. Die Datei liegt unter $dest/PicO.AppImage."
if [[ ! -x /usr/bin/gphoto2 ]]; then
  echo 'Für den direkten Kameraimport unter Omarchy kannst du gphoto2 installieren.'
  echo 'sudo pacman -S --needed gphoto2'
fi

