#!/bin/bash
# usage: wshot.sh NAME [x y w h] [--scale S]   -> /tmp/bvx/NAME.png
# Captures the Zotero main window itself (coordinates are window-relative)
# and prints window=<id> geometry=<WxH+X+Y> to stderr.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=_common.sh
source "$HERE/_common.sh"

if [ $# -lt 1 ] || [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    echo "usage: wshot.sh NAME [x y w h] [--scale S]" >&2
    [ $# -lt 1 ] && exit 2 || exit 0
fi

OUT="$(bvx_out_path "$1")"
shift

bvx_stream_to_png "$OUT" "$@" <<'EOF'
set -euo pipefail
export DISPLAY="$1"
LINE="$(xwininfo -root -tree | grep -F '"Navigator" "Zotero"' | head -n 1 || true)"
if [ -z "$LINE" ]; then
    echo "wshot: no Zotero Navigator window found on DISPLAY=$DISPLAY" >&2
    exit 2
fi
W="$(awk '{print $1}' <<< "$LINE")"
GEOM="$(awk '{
    size=""; pos="";
    for (i=1; i<=NF; i++) {
        if ($i ~ /^[0-9]+x[0-9]+[+-][0-9]+[+-][0-9]+$/) {
            split($i, a, /[+-]/); size=a[1];
            pos=substr($i, length(size)+1);
        } else if ($i ~ /^[+-][0-9]+[+-][0-9]+$/) {
            pos=$i;
        }
    }
    if (size != "") print size pos;
}' <<< "$LINE")"
echo "window=$W geometry=${GEOM:-unknown}" >&2
xwd -id "$W" -silent | gzip -1
EOF
