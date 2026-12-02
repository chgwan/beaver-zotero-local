"""Send Beaver's provider test request without exposing the API key in argv.

usage: apitest.py [URL_BASE] [--format anthropic|openai] [--timeout SEC] [extra curl args...]

Reads JSON config from stdin: {"api_key": ..., "snapshot": ..., "api_base": ..., "format": ...}.
Passes headers and payload via `curl -K -` stdin and redacts non-empty keys from stdout/stderr.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys

CURL_VALUE_FLAGS = frozenset({
    '-x', '--proxy', '--preproxy', '--resolve', '--connect-to',
    '--cacert', '--capath', '--cert', '--key', '--pass',
    '-H', '--header', '-A', '--user-agent', '--interface',
    '-m', '--max-time', '--connect-timeout', '-u', '--user',
    '--proxy-user', '-U', '-e', '--referer', '--tlsv1.2',
})
HTTP_STATUS_RE = re.compile(r'^__HTTP (\d{3})\b')


def _print_help() -> None:
    print(
        'usage: apitest.py [URL_BASE] [--format anthropic|openai] [--timeout SEC] [extra curl args...]\n'
        '\n'
        'Reads JSON from stdin (e.g. from getkey.py). URL_BASE defaults to stdin "api_base".\n'
        'Format defaults to stdin "format" or "anthropic". Remaining args are passed to curl.'
    )


def parse_args(argv: list[str]) -> tuple[str | None, str | None, str, list[str]]:
    """Parse apitest flags while preserving arbitrary extra curl arguments."""
    url_base: str | None = None
    fmt: str | None = None
    timeout = '30'
    extra: list[str] = []

    i = 0
    expect_curl_val = False
    while i < len(argv):
        arg = argv[i]
        if expect_curl_val:
            extra.append(arg)
            expect_curl_val = False
            i += 1
            continue
        if arg == '--':
            extra.extend(argv[i + 1:])
            break
        if arg in ('-h', '--help'):
            _print_help()
            raise SystemExit(0)
        if arg == '--format':
            if i + 1 >= len(argv):
                raise SystemExit('apitest: --format requires an argument (anthropic|openai)')
            fmt = argv[i + 1]
            i += 2
            continue
        if arg.startswith('--format='):
            fmt = arg.split('=', 1)[1]
            i += 1
            continue
        if arg == '--timeout':
            if i + 1 >= len(argv):
                raise SystemExit('apitest: --timeout requires a numeric argument')
            timeout = argv[i + 1]
            i += 2
            continue
        if arg.startswith('--timeout='):
            timeout = arg.split('=', 1)[1]
            i += 1
            continue
        if url_base is None and not arg.startswith('-') and arg.lower().startswith(('http://', 'https://')):
            url_base = arg
            i += 1
            continue
        extra.append(arg)
        if arg in CURL_VALUE_FLAGS:
            expect_curl_val = True
        i += 1

    try:
        if float(timeout) <= 0:
            raise ValueError('must be > 0')
    except ValueError as exc:
        raise SystemExit(f'apitest: invalid --timeout {timeout!r}: {exc}') from exc

    return url_base, fmt, timeout, extra


def build_endpoint_url(url_base: str, fmt: str) -> str:
    """Normalize provider base URL to the messages or chat/completions endpoint."""
    base = url_base.strip().rstrip('/')
    if not base:
        raise SystemExit('apitest: missing URL_BASE (pass as argument or include "api_base" in stdin JSON)')
    lower = base.lower()
    if fmt == 'anthropic':
        if lower.endswith('/v1'):
            base = base[:-3]
        return base + '/v1/messages'
    if fmt == 'openai':
        if lower.endswith('/chat/completions'):
            return base
        if lower.endswith('/v1'):
            return base + '/chat/completions'
        return base + '/v1/chat/completions'
    raise SystemExit(f'apitest: unsupported format {fmt!r} (expected anthropic or openai)')


def _curl_quote(value: str) -> str:
    """Escape a string for a double-quoted curl -K config value."""
    escaped = (
        value.replace('\\', '\\\\')
        .replace('"', '\\"')
        .replace('\n', '\\n')
        .replace('\r', '\\r')
        .replace('\t', '\\t')
    )
    return f'"{escaped}"'


def build_curl_config(api_key: str, fmt: str, body: str) -> str:
    """Build curl -K config content so secrets and payloads never appear in argv."""
    lines = ['header = "Content-Type: application/json"']
    if api_key:
        if any(ch in api_key for ch in ('\r', '\n')):
            raise SystemExit('apitest: api_key contains invalid newline characters')
        if fmt == 'anthropic':
            lines.append(f'header = {_curl_quote("x-api-key: " + api_key)}')
        else:
            lines.append(f'header = {_curl_quote("Authorization: Bearer " + api_key)}')
    if fmt == 'anthropic':
        lines.append('header = "anthropic-version: 2023-06-01"')
        lines.append('header = "anthropic-dangerous-direct-browser-access: true"')
    lines.append(f'data = {_curl_quote(body)}')
    return '\n'.join(lines) + '\n'


def extract_sse_text(output: str, fmt: str) -> str:
    """Extract streamed text deltas from SSE lines, ignoring malformed chunks."""
    chunks: list[str] = []
    for line in output.splitlines():
        if not line.startswith('data:'):
            continue
        payload = line[5:].strip()
        if not payload or payload == '[DONE]':
            continue
        try:
            obj = json.loads(payload)
        except ValueError:
            continue
        if not isinstance(obj, dict):
            continue
        if fmt == 'anthropic':
            delta = obj.get('delta')
            if isinstance(delta, dict):
                text = delta.get('text')
                if isinstance(text, str):
                    chunks.append(text)
        elif fmt == 'openai':
            choices = obj.get('choices')
            if isinstance(choices, list) and choices and isinstance(choices[0], dict):
                delta = choices[0].get('delta')
                if isinstance(delta, dict):
                    content = delta.get('content')
                    if isinstance(content, str):
                        chunks.append(content)
    return ''.join(chunks)


def redact(text: str, secret: str) -> str:
    """Redact non-empty secret values from output."""
    return text.replace(secret, '<key>') if secret else text


def main(argv: list[str] | None = None) -> int:
    url_arg, fmt_arg, timeout, extra_curl = parse_args(sys.argv[1:] if argv is None else argv)

    try:
        cfg = json.load(sys.stdin)
    except ValueError as exc:
        raise SystemExit(f'apitest: invalid JSON on stdin: {exc}') from exc
    if not isinstance(cfg, dict):
        raise SystemExit('apitest: stdin JSON must be an object')

    api_key = str(cfg.get('api_key') or '')
    snapshot = str(cfg.get('snapshot') or '').strip()
    if not snapshot:
        raise SystemExit('apitest: missing "snapshot" in stdin JSON')

    fmt = (fmt_arg or str(cfg.get('format') or 'anthropic')).strip().lower()
    url_base = url_arg or str(cfg.get('api_base') or '')
    url = build_endpoint_url(url_base, fmt)

    body = json.dumps({
        'model': snapshot,
        'stream': True,
        'max_tokens': 64,
        'messages': [{'role': 'user', 'content': 'Reply with one short sentence to confirm you received this message.'}],
    })
    curl_cfg = build_curl_config(api_key, fmt, body)

    cmd = [
        'curl',
        '-sS',
        '-m',
        timeout,
        '-w',
        '\n__HTTP %{http_code} in %{time_total}s, ssl_verify=%{ssl_verify_result}',
        '-K',
        '-',
        *extra_curl,
        '-X',
        'POST',
        url,
    ]
    res = subprocess.run(cmd, input=curl_cfg, capture_output=True, text=True)

    out = redact(res.stdout, api_key)
    err = redact(res.stderr.strip(), api_key)
    text = extract_sse_text(out, fmt)

    lines = out.splitlines()
    http_line = ''
    http_code: int | None = None
    for line in reversed(lines):
        m = HTTP_STATUS_RE.match(line)
        if m:
            http_line = line
            http_code = int(m.group(1))
            break

    print('URL:', url, '| format:', fmt, '| curl rc:', res.returncode, err[:200])
    print('reply:', repr(text))
    if text and http_line:
        print(http_line)
    else:
        print(out[-500:])

    if res.returncode != 0:
        return res.returncode
    if http_code is None or not (200 <= http_code < 300):
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
