#!/usr/bin/env bash
# Records the demo shown in the README and on the docs homepage.
# Needs asciinema (3.x), tmux, vim, and a built secco (pnpm build).
# Run from the repository root: ./docs/demo/record.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CLI="$ROOT/dist/cli.mjs"
OUT_DIR="$ROOT/docs/demo"
SVG="$ROOT/docs/public/demo.svg"

W=/tmp/d # Short, since node --watch prints the full path of changed files
SOCK=secco-demo
COLS=92
ROWS=24

rm -rf "$W"
mkdir -p "$W/code/acme-greet" "$W/code/my-app/node_modules/@acme/greet" "$W/bin"

cat > "$W/code/acme-greet/package.json" <<'EOF'
{ "name": "@acme/greet", "version": "1.0.0", "type": "module", "main": "index.js" }
EOF
cat > "$W/code/acme-greet/index.js" <<'EOF'
export function greet(name) {
  return `Hello, ${name}.`
}
EOF
# my-app has the published @acme/greet@1.0.0 installed
cp "$W/code/acme-greet/"* "$W/code/my-app/node_modules/@acme/greet/"
cat > "$W/code/my-app/package.json" <<'EOF'
{ "name": "my-app", "private": true, "type": "module", "packageManager": "npm@11.6.0", "dependencies": { "@acme/greet": "^1.0.0" } }
EOF
cat > "$W/code/my-app/index.js" <<'EOF'
import { styleText } from 'node:util'
import { greet } from '@acme/greet'

console.log(styleText(['bold', 'magenta'], greet('Ada')))
EOF
printf 'syntax on\nset noshowcmd shortmess+=I\n' > "$W/.vimrc"
printf '#!/bin/sh\nexec node %q "$@"\n' "$CLI" > "$W/bin/secco"
chmod +x "$W/bin/secco"

cat > "$W/tmux.conf" <<'EOF'
set -g status off
set -g pane-border-status top
set -g pane-border-format " #[bold]#{pane_title} "
set -g pane-border-style fg=colour240
set -g pane-active-border-style fg=colour240
set -g pane-border-lines heavy
EOF

# Bash with a short prompt and no rc files, started in the given directory
shell_in() { echo "cd $1 && PS1='\[\e[2m\]$2\[\e[0m\] \[\e[35m\]❯\[\e[0m\] ' exec bash --norc --noprofile"; }

T() { tmux -L "$SOCK" "$@"; }
T kill-server 2>/dev/null || true

# Clean environment: no CI or NONINTERACTIVE, so secco logs like it does in a terminal
env -i HOME="$W" PATH="$W/bin:$PATH" TERM=xterm-256color LANG=en_US.UTF-8 BASH_SILENCE_DEPRECATION_WARNING=1 \
  tmux -L "$SOCK" -f "$W/tmux.conf" new-session -d -s demo -x "$COLS" -y "$ROWS" "$(shell_in "$W/code/my-app" my-app)"
T split-window -v -t demo -l 6 "$(shell_in "$W/code/acme-greet" acme-greet)"
T split-window -v -t demo.0 -l 5 "$(shell_in "$W/code/my-app" my-app)"
T select-pane -t demo.0 -T "my-app · secco"
T select-pane -t demo.1 -T "my-app · running app"
T select-pane -t demo.2 -T "acme-greet · your editor"

type_in() { # pane, text
  local s="$2" i
  for ((i = 0; i < ${#s}; i++)); do
    T send-keys -t "demo.$1" -l "${s:i:1}"
    sleep 0.04
  done
}
run_in() { type_in "$1" "$2"; sleep 0.3; T send-keys -t "demo.$1" Enter; }

drive() {
  sleep 1
  run_in 1 "node --watch index.js"
  sleep 1
  run_in 0 "# my-app uses @acme/greet from npm. Try your local copy instead:"
  sleep 0.8
  run_in 0 "secco init --source ~/code/acme-greet --yes"
  sleep 1.5
  run_in 0 "secco"
  sleep 2
  run_in 2 "vim index.js"
  sleep 1.2
  T send-keys -t demo.2 -l "/Hello"; sleep 0.4; T send-keys -t demo.2 Enter; sleep 0.6
  T send-keys -t demo.2 -l "cw"; sleep 0.3
  type_in 2 "Welcome back"
  T send-keys -t demo.2 Escape; sleep 0.4
  T send-keys -t demo.2 -l "f.r!"; sleep 0.6
  type_in 2 ":w"; sleep 0.3; T send-keys -t demo.2 Enter
  sleep 3
  T kill-server
}

drive &
asciinema rec --headless --overwrite -f asciicast-v2 --window-size "${COLS}x${ROWS}" \
  -c "tmux -L $SOCK attach -t demo" "$W/raw.cast"
wait

node "$OUT_DIR/trim-cast.mjs" "$W/raw.cast" "$OUT_DIR/demo.cast"
npx -y svg-term-cli@2.1.1 --in "$OUT_DIR/demo.cast" --window --no-cursor --out "$SVG"
rm -rf "$W"
echo "Wrote $OUT_DIR/demo.cast and $SVG"
