#!/usr/bin/env bash
# Run only in the clean CI session with an isolated headless compositor.
set -euo pipefail
export XDG_RUNTIME_DIR="$(mktemp -d)"
export XDG_DATA_HOME="$XDG_RUNTIME_DIR/data"
export XDG_SESSION_TYPE=wayland WLR_BACKENDS=headless WLR_RENDERER=pixman
export WLR_LIBINPUT_NO_DEVICES=1 WLR_HEADLESS_OUTPUTS=1
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK
printf '%s\n' 'xwayland disable' 'output * mode 1440x900' 'default_border none' > "$XDG_RUNTIME_DIR/sway.conf"
sway -c "$XDG_RUNTIME_DIR/sway.conf" &
compositor=$!
trap 'kill "$compositor" 2>/dev/null || true' EXIT
for n in {1..100}; do
  kill -0 "$compositor"
  socket=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -type s -name 'wayland-*' -print -quit)
  if [[ -n "$socket" ]]; then break; fi
  sleep 0.1
done
export WAYLAND_DISPLAY="${socket:?Wayland socket missing}"
export GDK_BACKEND=wayland WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1
"$HOME/.local/opt/pico/PicO.AppImage" &
app=$!
for n in {1..50}; do
  kill -0 "$app"
  if [[ -s "$XDG_DATA_HOME/app.pico.fototisch/pico.sqlite3" ]]; then break; fi
  sleep 1
done
test -s "$XDG_DATA_HOME/app.pico.fototisch/pico.sqlite3"
sleep 6
kill -0 "$app"
grim dist/wayland.png
kill "$app" || true
# A running GTK window can still contain a blank WebKit surface.
# The built-in welcome photo should render thousands of distinct colours.
/usr/bin/python3 - <<'PY'
from PIL import Image
with Image.open('dist/wayland.png') as image:
    colors = image.convert('RGB').getcolors(4096)
    assert colors is None, 'Missing welcome photo on Wayland'
    print('PicO welcome screen rendered on Wayland', image.size)
PY
