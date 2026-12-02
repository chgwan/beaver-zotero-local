# Shared helpers for VNC Zotero screenshot scripts.

BVX_HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BVX_HOST="${BVX_HOST:-ManToGPU}"
BVX_DISPLAY="${BVX_DISPLAY:-:53099}"
BVX_DIR="${BVX_DIR:-/tmp/bvx}"
BVX_CONDA_ENV="${BVX_CONDA_ENV:-torch}"

bvx_out_path() {
    local name="${1:-}"
    if [ -z "$name" ]; then
        echo "bvx: output NAME must not be empty" >&2
        return 2
    fi
    if [[ "$name" == */* || "$name" == *.png ]]; then
        mkdir -p "$(dirname "$name")"
        printf '%s\n' "$name"
    else
        mkdir -p "$BVX_DIR"
        printf '%s/%s.png\n' "$BVX_DIR" "$name"
    fi
}

bvx_run_xwd2png() {
    local out="$1"
    shift

    if [ -n "${BVX_PYTHON:-}" ]; then
        "$BVX_PYTHON" -I "$BVX_HERE/xwd2png.py" - "$out" "$@"
        return $?
    fi

    if command -v python3 >/dev/null 2>&1 && python3 -I -c 'import PIL' 2>/dev/null; then
        python3 -I "$BVX_HERE/xwd2png.py" - "$out" "$@"
        return $?
    fi

    if ! command -v conda >/dev/null 2>&1 && type module >/dev/null 2>&1; then
        module load mypy/torch >/dev/null 2>&1 || true
    fi

    if command -v conda >/dev/null 2>&1; then
        local conda_base
        conda_base="$(conda info --base 2>/dev/null || true)"
        if [ -n "$conda_base" ] && [ -x "$conda_base/envs/$BVX_CONDA_ENV/bin/python" ]; then
            "$conda_base/envs/$BVX_CONDA_ENV/bin/python" -I "$BVX_HERE/xwd2png.py" - "$out" "$@"
            return $?
        fi
        conda run --no-capture-output -n "$BVX_CONDA_ENV" python -I "$BVX_HERE/xwd2png.py" - "$out" "$@"
        return $?
    fi

    echo "bvx: no Python with Pillow found (set BVX_PYTHON or load mypy/torch)" >&2
    return 1
}

bvx_stream_to_png() {
    local out="$1"
    shift
    local rc_ssh=0
    local rc_conv=0

    set +e
    ssh "$BVX_HOST" bash -s -- "$BVX_DISPLAY" | bvx_run_xwd2png "$out" "$@"
    local ps=("${PIPESTATUS[@]}")
    set -e
    rc_ssh="${ps[0]:-1}"
    rc_conv="${ps[1]:-1}"

    if [ "$rc_ssh" -ne 0 ]; then
        rm -f "$out"
        return "$rc_ssh"
    fi
    return "$rc_conv"
}
