"""Convert an XWD (v7 ZPixmap) screenshot to PNG, optionally cropping and scaling.

Supports raw or gzip-compressed XWD files and stdin (`-`).

usage: xwd2png.py IN.xwd OUT.png [x y w h] [--scale S]
"""
from __future__ import annotations

import argparse
import gzip
import os
import struct
import sys

from PIL import Image

XWD_HEADER_SIZE = 100
XWD_FILE_VERSION = 7
ZPIXMAP = 2
SUPPORTED_MODES = frozenset({'RGB', 'BGR', 'RGBX', 'BGRX', 'XRGB', 'XBGR'})


def _read_input(src: str) -> bytes:
    if src == '-':
        data = sys.stdin.buffer.read()
    else:
        with open(src, 'rb') as f:
            data = f.read()
    if not data:
        raise SystemExit('xwd2png: empty input')
    if data[:2] == b'\x1f\x8b':
        try:
            data = gzip.decompress(data)
        except OSError as exc:
            raise SystemExit(f'xwd2png: invalid gzip input: {exc}') from exc
        if not data:
            raise SystemExit('xwd2png: empty decompressed input')
    return data


def _resolve_raw_mode(
    bpp: int,
    byte_order: int,
    bpl: int,
    width: int,
    red_mask: int,
    green_mask: int,
    blue_mask: int,
) -> str:
    if byte_order not in (0, 1):
        raise SystemExit(f'xwd2png: unsupported byte_order={byte_order}')

    if bpp in (24, 32):
        nbytes = bpp // 8
        if bpl < width * nbytes:
            raise SystemExit(f'xwd2png: invalid bytes_per_line={bpl} for width={width} bpp={bpp}')
        if red_mask | green_mask | blue_mask:
            chars: list[str] = []
            for i in range(nbytes):
                shift = i * 8 if byte_order == 0 else (nbytes - 1 - i) * 8
                mask = 0xFF << shift
                if red_mask == mask:
                    chars.append('R')
                elif green_mask == mask:
                    chars.append('G')
                elif blue_mask == mask:
                    chars.append('B')
                else:
                    chars.append('X')
            mode = ''.join(chars)
        elif bpp == 32:
            mode = 'BGRX' if byte_order == 0 else 'XRGB'
        else:
            mode = 'BGR' if byte_order == 0 else 'RGB'
        if mode not in SUPPORTED_MODES:
            raise SystemExit(
                f'xwd2png: unsupported pixel layout mode={mode!r} '
                f'(bpp={bpp} byte_order={byte_order} bpl={bpl} '
                f'masks=({red_mask:#x}, {green_mask:#x}, {blue_mask:#x}))'
            )
        return mode

    if bpp == 16:
        if bpl < width * 2:
            raise SystemExit(f'xwd2png: invalid bytes_per_line={bpl} for width={width} bpp=16')
        if byte_order == 0 and (red_mask, green_mask, blue_mask) == (0xF800, 0x07E0, 0x001F):
            return 'BGR;16'

    raise SystemExit(
        f'xwd2png: unsupported layout bpp={bpp} byte_order={byte_order} bpl={bpl} '
        f'masks=({red_mask:#x}, {green_mask:#x}, {blue_mask:#x})'
    )


def decode_xwd(data: bytes) -> Image.Image:
    """Decode raw XWD v7 ZPixmap bytes into a Pillow RGB Image."""
    if len(data) < XWD_HEADER_SIZE:
        raise SystemExit(f'xwd2png: truncated XWD header ({len(data)} bytes)')

    f = struct.unpack('>25I', data[:XWD_HEADER_SIZE])
    header_size = f[0]
    file_version = f[1]
    pixmap_format = f[2]
    width, height = f[4], f[5]
    byte_order = f[7]
    bpp, bpl = f[11], f[12]
    red_mask, green_mask, blue_mask = f[14], f[15], f[16]
    ncolors = f[19]

    if file_version != XWD_FILE_VERSION:
        raise SystemExit(f'xwd2png: unsupported XWD file_version={file_version}')
    if pixmap_format != ZPIXMAP:
        raise SystemExit(f'xwd2png: unsupported pixmap_format={pixmap_format} (expected ZPixmap=2)')
    if width <= 0 or height <= 0:
        raise SystemExit(f'xwd2png: invalid dimensions {width}x{height}')
    if header_size < XWD_HEADER_SIZE:
        raise SystemExit(f'xwd2png: invalid header_size={header_size}')

    off = header_size + ncolors * 12
    needed = off + bpl * height
    if needed > len(data):
        raise SystemExit(f'xwd2png: truncated pixel data (need {needed} bytes, got {len(data)})')

    mode = _resolve_raw_mode(bpp, byte_order, bpl, width, red_mask, green_mask, blue_mask)
    raw = data[off:needed]
    img = Image.frombuffer('RGB', (width, height), raw, 'raw', mode, bpl, 1)
    return img.convert('RGB') if img.mode != 'RGB' else img.copy()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description='Convert an XWD (v7 ZPixmap) screenshot to PNG, optionally cropping and scaling.'
    )
    parser.add_argument('src', help='Input XWD path, or "-" for stdin (raw or gzip)')
    parser.add_argument('dst', help='Output PNG path')
    parser.add_argument('crop', nargs='*', help='Optional crop box: x y w h')
    parser.add_argument('--scale', type=float, default=1.0, help='Resize scale factor (> 0)')
    args = parser.parse_args(argv)

    if len(args.crop) not in (0, 4):
        parser.error('crop must be either omitted or 4 integers: x y w h')
    if args.crop:
        try:
            args.crop = tuple(int(v) for v in args.crop)
        except ValueError as exc:
            parser.error(f'crop values must be integers: {exc}')
    else:
        args.crop = None

    if args.scale <= 0:
        parser.error('--scale must be > 0')
    return args


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    data = _read_input(args.src)
    img = decode_xwd(data)

    if args.crop:
        x, y, w, h = args.crop
        if w <= 0 or h <= 0:
            raise SystemExit(f'xwd2png: crop width and height must be > 0 (got {w}x{h})')
        left = max(0, x)
        top = max(0, y)
        right = min(img.width, x + w)
        bottom = min(img.height, y + h)
        if left >= right or top >= bottom:
            raise SystemExit(
                f'xwd2png: crop box ({x}, {y}, {w}, {h}) does not intersect {img.width}x{img.height} image'
            )
        img = img.crop((left, top, right, bottom))

    if args.scale != 1.0:
        resample = getattr(Image, 'Resampling', Image).LANCZOS
        new_w = max(1, round(img.width * args.scale))
        new_h = max(1, round(img.height * args.scale))
        img = img.resize((new_w, new_h), resample)

    dst_dir = os.path.dirname(os.path.abspath(args.dst))
    if dst_dir:
        os.makedirs(dst_dir, exist_ok=True)
    img.save(args.dst)
    print(args.dst, img.size)


if __name__ == '__main__':
    main()
