/**
 * Lock on the host registrations in the webpack entry.
 *
 * Registries are populated at module scope before the bundle's `onload` mounts
 * any React root. Dropping or deferring one of these calls type-checks cleanly
 * and only fails at runtime when the host path is hit.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ENTRY = resolve(__dirname, '../../../react/index.tsx');

const REQUIRED_REGISTRATIONS = [
    'configurePDFForBeaver',
    'registerZoteroHost',
    'registerZoteroDataProvider',
    'registerZoteroLibraryIdentity',
    'registerZoteroClientIdentity',
    'setActionClient',
    'registerZoteroBusyContext',
    'registerZoteroSyncPause',
];

/** Source lines with no leading whitespace, i.e. statements that run on import. */
function moduleScopeLines(source: string): string[] {
    return source.split('\n').filter((line) => line.length > 0 && !/^\s/.test(line));
}

describe('webpack entry host registrations', () => {
    const source = readFileSync(ENTRY, 'utf8');
    const topLevel = moduleScopeLines(source);

    it.each(REQUIRED_REGISTRATIONS)('calls %s at module scope', (name) => {
        expect(topLevel.some((line) => line.startsWith(`${name}(`))).toBe(true);
    });
});
