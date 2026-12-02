#!/bin/bash
# usage: shot.sh NAME [x y w h] [--scale S]   -> /tmp/bvx/NAME.png
# Captures the whole VNC root window (misses menu popups; use wshot.sh or popup-shot.sh for those).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=_common.sh
source "$HERE/_common.sh"

if [ $# -lt 1 ] || [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    echo "usage: shot.sh NAME [x y w h] [--scale S]" >&2
    [ $# -lt 1 ] && exit 2 || exit 0
fi

OUT="$(bvx_out_path "$1")"
shift

bvx_stream_to_png "$OUT" "$@" <<'EOF'
set -euo pipefail
export DISPLAY="$1"
xwd -root -silent | gzip -1
EOF
