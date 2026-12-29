#!/usr/bin/env bash
# Run only in the clean CI session with an isolated headless compositor.
set -euo pipefail
XDG_RUNTIME_DIR="$(mktemp -d)"
export XDG_RUNTIME_DIR
export XDG_DATA_HOME="$XDG_RUNTIME_DIR/data"
export XDG_SESSION_TYPE=wayland WLR_BACKENDS=headless WLR_RENDERER=pixman
export WLR_LIBINPUT_NO_DEVICES=1 WLR_HEADLESS_OUTPUTS=1
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK
printf '%s\n' 'xwayland disable' 'output * mode 1440x900' 'default_border none' > "$XDG_RUNTIME_DIR/sway.conf"
sway -c "$XDG_RUNTIME_DIR/sway.conf" &
compositor=$!
trap 'kill "$compositor" 2>/dev/null || true' EXIT
for _ in {1..100}; do
  kill -0 "$compositor"
  socket=$(find "$XDG_RUNTIME_DIR" -maxdepth 1 -type s -name 'wayland-*' -print -quit)
  if [[ -n "$socket" ]]; then break; fi
  sleep 0.1
done
export WAYLAND_DISPLAY="${socket:?Wayland socket missing}"
export GDK_BACKEND=wayland
# Isolate the simulated Omarchy home even if this test is run outside CI.
theme_home="$XDG_RUNTIME_DIR/home"
current="$theme_home/.local/state/omarchy/current"
legacy="$theme_home/.config/omarchy/current/theme"
mkdir -p "$legacy"
printf 'background = "#282828"\nforeground = "#d4be98"\naccent = "#7daea3"\n' > "$legacy/colors.toml"
mkdir -p "$current/theme"
printf 'mode = "dark"\nbackground = "#1a1b26"\nforeground = "#a9b1d6"\naccent = "#7aa2f7"\nmagenta = "#ad8ee6"\n' > "$current/theme/colors.toml"
# Keep tracing until the last WebKit child exits, even after PicO closes.
trace="$XDG_RUNTIME_DIR/pico.trace"
appimage="$HOME/.local/opt/pico/PicO.AppImage"
HOME="$theme_home" XDG_STATE_HOME="$theme_home/.local/state" XDG_CONFIG_HOME="$theme_home/.config" \
  strace -f -e trace=execve -e signal=SIGABRT -o "$trace" "$appimage" &
tracer=$!
for _ in {1..50}; do
  kill -0 "$tracer"
  if [[ -s "$XDG_DATA_HOME/app.pico.fototisch/pico.sqlite3" ]]; then break; fi
  sleep 1
done
test -s "$XDG_DATA_HOME/app.pico.fototisch/pico.sqlite3"
sleep 6
kill -0 "$tracer"
grim dist/wayland.png
mkdir "$current/next-theme"
printf 'background = "#eff1f5"\nforeground = "#4c4f69"\naccent = "#1e66f5"\n' > "$current/next-theme/colors.toml"
mv "$current/theme" "$current/old-theme"
mv "$current/next-theme" "$current/theme"
sleep 5
kill -0 "$tracer"
grim dist/light.png
# Ask the isolated compositor to close the focused window normally. A renderer
# can abort while freeing graphics resources after the window disappears.
swaymsg -s "$XDG_RUNTIME_DIR/sway-ipc.$UID.$compositor.sock" kill
wait "$tracer"
grep -F '/WebKitWebProcess"' "$trace" || { echo 'WebKit startup was not traced' >&2; exit 1; }
if grep -F -- '--- SIGABRT' "$trace"; then
  echo 'A PicO process aborted during the Wayland test' >&2
  exit 1
fi
# A running GTK window can still contain a blank WebKit surface.
# The built-in welcome photo should render thousands of distinct colours.
/usr/bin/python3 - <<'PY'
from PIL import Image
with Image.open('dist/wayland.png') as image:
    colors = image.convert('RGB').getcolors(4096)
    assert colors is None, 'Missing welcome photo on Wayland'
    print('PicO welcome screen rendered on Wayland', image.size)
for file, bg, accent in [('wayland.png', (26,27,38), (122,162,247)), ('light.png', (239,241,245), (30,102,245))]:
    with Image.open('dist/'+file) as image:
        counts = dict((rgb,n) for n,rgb in image.convert('RGB').getcolors(image.width*image.height))
        assert counts.get(bg,0)>10000 and counts.get(accent,0)>500, f'Omarchy palette missing on {file}'
        print('Omarchy palette rendered on Wayland', file)
PY
