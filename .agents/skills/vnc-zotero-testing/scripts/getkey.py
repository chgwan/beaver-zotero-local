"""Read Beaver's customChatModels config from Zotero's prefs.js.

usage: getkey.py [--prefs PATH | --profile DIR] [--index N] [--match TEXT] [--list] [--allow-tty]

By default, prints compact JSON for the selected model strictly for piping to
apitest.py and refuses to write a raw API key to an interactive TTY unless
--allow-tty or --list is passed.
"""
from __future__ import annotations

import argparse
import configparser
import json
import os
import re
import sys

DEFAULT_ZOTERO_ROOT = os.path.expanduser('~/.zotero/zotero')
FALLBACK_PROFILE_DIR = os.path.join(DEFAULT_ZOTERO_ROOT, 'fdgw1hiw.default')
PREF_PATTERN = re.compile(
    r'user_pref\(\s*"extensions\.zotero\.beaver\.customChatModels"\s*,\s*("(?:[^"\\]|\\.)*")\s*\)\s*;'
)


def resolve_prefs_path(
    prefs_arg: str | None = None,
    profile_arg: str | None = None,
    zotero_root: str = DEFAULT_ZOTERO_ROOT,
) -> str:
    """Resolve Zotero's prefs.js path from args, env vars, or profiles.ini."""
    if prefs_arg:
        return os.path.expanduser(prefs_arg)
    if profile_arg:
        return os.path.join(os.path.expanduser(profile_arg), 'prefs.js')

    env_prefs = os.environ.get('ZOTERO_PREFS', '').strip()
    if env_prefs:
        return os.path.expanduser(env_prefs)
    env_profile = os.environ.get('ZOTERO_PROFILE', '').strip()
    if env_profile:
        return os.path.join(os.path.expanduser(env_profile), 'prefs.js')

    root = os.path.expanduser(zotero_root)
    ini_path = os.path.join(root, 'profiles.ini')
    if os.path.isfile(ini_path):
        cp = configparser.RawConfigParser()
        cp.read(ini_path, encoding='utf-8')

        for section in cp.sections():
            if section.startswith('Install') and cp.has_option(section, 'Default'):
                raw_path = cp.get(section, 'Default').strip()
                if raw_path:
                    cand_dir = raw_path if os.path.isabs(raw_path) else os.path.join(root, raw_path)
                    cand_prefs = os.path.join(cand_dir, 'prefs.js')
                    if os.path.isfile(cand_prefs):
                        return cand_prefs

        profile_sections = [s for s in cp.sections() if s.startswith('Profile')]
        ordered = [s for s in profile_sections if cp.get(s, 'Default', fallback='0').strip() == '1']
        ordered.extend(s for s in profile_sections if s not in ordered)
        for section in ordered:
            raw_path = cp.get(section, 'Path', fallback='').strip()
            if not raw_path:
                continue
            is_rel = cp.get(section, 'IsRelative', fallback='1').strip() != '0'
            cand_dir = os.path.join(root, raw_path) if is_rel else raw_path
            cand_prefs = os.path.join(cand_dir, 'prefs.js')
            if os.path.isfile(cand_prefs):
                return cand_prefs

    return os.path.join(root, 'fdgw1hiw.default', 'prefs.js')


def load_custom_models(prefs_path: str) -> list[dict]:
    """Extract and parse the last customChatModels pref entry from prefs.js."""
    try:
        with open(prefs_path, encoding='utf-8') as f:
            text = f.read()
    except OSError as exc:
        raise SystemExit(f'getkey: cannot read prefs.js at {prefs_path}: {exc}') from exc

    matches = PREF_PATTERN.findall(text)
    if not matches:
        raise SystemExit(f'getkey: extensions.zotero.beaver.customChatModels not found in {prefs_path}')

    try:
        inner_json = json.loads(matches[-1])
        models = json.loads(inner_json) if isinstance(inner_json, str) else inner_json
    except json.JSONDecodeError as exc:
        raise SystemExit(f'getkey: malformed customChatModels JSON in {prefs_path}: {exc}') from exc

    if not isinstance(models, list) or not models:
        raise SystemExit(f'getkey: customChatModels is empty or not a list in {prefs_path}')

    result: list[dict] = []
    for i, item in enumerate(models):
        if not isinstance(item, dict):
            raise SystemExit(f'getkey: customChatModels[{i}] is not an object')
        result.append(item)
    return result


def redact_key(api_key: object) -> str:
    """Return a non-secret placeholder describing an API key."""
    if isinstance(api_key, str) and api_key:
        return f'<set (len={len(api_key)})>'
    return '<empty>'


def _matches_query(model: dict, query: str) -> bool:
    needle = query.lower()
    for field in ('name', 'snapshot', 'api_base', 'provider'):
        val = model.get(field)
        if isinstance(val, str) and needle in val.lower():
            return True
    return False


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Read Beaver customChatModels from Zotero prefs.js.')
    parser.add_argument('--prefs', help='Explicit path to prefs.js (overrides ZOTERO_PREFS)')
    parser.add_argument('--profile', help='Explicit Zotero profile directory (overrides ZOTERO_PROFILE)')
    parser.add_argument('--index', type=int, default=0, help='Model index to select (default: 0)')
    parser.add_argument('--match', help='Case-insensitive substring filter on name/snapshot/api_base/provider')
    parser.add_argument('--list', '--redact', action='store_true', dest='list_models',
                        help='Print all models with api_key redacted (safe to display)')
    parser.add_argument('--allow-tty', action='store_true',
                        help='Allow printing unredacted JSON when stdout is a TTY')
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    prefs_path = resolve_prefs_path(args.prefs, args.profile)
    models = load_custom_models(prefs_path)

    indexed = list(enumerate(models))
    if args.match:
        indexed = [(i, m) for i, m in indexed if _matches_query(m, args.match)]
        if not indexed:
            raise SystemExit(f'getkey: no customChatModels entry matched {args.match!r}')

    if args.list_models:
        summary = []
        for idx, m in indexed:
            entry = {
                'index': idx,
                'name': m.get('name', ''),
                'provider': m.get('provider', ''),
                'format': m.get('format', ''),
                'api_base': m.get('api_base', ''),
                'snapshot': m.get('snapshot', ''),
                'api_key': redact_key(m.get('api_key')),
            }
            summary.append(entry)
        print(json.dumps(summary, indent=2))
        return

    if args.index < 0 or args.index >= len(indexed):
        raise SystemExit(f'getkey: index {args.index} out of range (0..{len(indexed) - 1})')

    if sys.stdout.isatty() and not args.allow_tty:
        raise SystemExit(
            'getkey: refusing to print raw api_key to a terminal '
            '(pipe to apitest.py, use --list for redacted output, or pass --allow-tty)'
        )

    _, selected = indexed[args.index]
    payload: dict[str, object] = {
        'api_key': selected.get('api_key') or '',
        'snapshot': selected.get('snapshot') or '',
    }
    for key in ('api_base', 'format', 'name'):
        val = selected.get(key)
        if isinstance(val, str) and val.strip():
            payload[key] = val.strip()

    print(json.dumps(payload))


if __name__ == '__main__':
    main()
