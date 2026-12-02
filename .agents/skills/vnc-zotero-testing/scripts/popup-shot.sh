#!/bin/bash
# usage: popup-shot.sh NAME [x y w h] [--scale S]   -> /tmp/bvx/NAME.png
# Captures the topmost viewable Zotero menu/popup window
# and prints popup=<id> geometry=<WxH+X+Y> to stderr.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=_common.sh
source "$HERE/_common.sh"

if [ $# -lt 1 ] || [ "${1:-}" = "-h" ] || [ "${1:-}" = "--help" ]; then
    echo "usage: popup-shot.sh NAME [x y w h] [--scale S]" >&2
    [ $# -lt 1 ] && exit 2 || exit 0
fi

OUT="$(bvx_out_path "$1")"
shift

bvx_stream_to_png "$OUT" "$@" <<'EOF'
set -euo pipefail
export DISPLAY="$1"
TARGET=""
TARGET_LINE=""

while IFS= read -r LINE; do
    [ -z "$LINE" ] && continue
    W="$(awk '{print $1}' <<< "$LINE")"
    if xwininfo -id "$W" 2>/dev/null | grep -q 'IsViewable'; then
        TARGET="$W"
        TARGET_LINE="$LINE"
    fi
done < <(xwininfo -root -tree | grep -F '"Zotero"' | grep -vE ' (1x1|10x10|200x200)\+|Navigator' || true)

if [ -z "$TARGET" ]; then
    echo "no popup is open on DISPLAY=$DISPLAY" >&2
    exit 2
fi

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
}' <<< "$TARGET_LINE")"
echo "popup=$TARGET geometry=${GEOM:-unknown}" >&2
xwd -id "$TARGET" -silent | gzip -1
EOF
