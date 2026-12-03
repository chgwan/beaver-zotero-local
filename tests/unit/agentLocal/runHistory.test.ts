import { describe, expect, it } from 'vitest';
import type { AgentRun, ModelMessage } from '@beaver/agent-core/agents/types';
import { buildRunHistory, estimateTokens, scrubToolReturnPart } from '@beaver/agent-local/run/runHistory';
import { ELIDED_TOOL_RESULT } from '@beaver/agent-local/run/contextBudget';

function run(id: string, prompt: string, messages: ModelMessage[], overrides: Partial<AgentRun> = {}): AgentRun {
    return {
        id,
        user_id: 'local',
        thread_id: 'thread-1',
        agent_name: 'beaver',
        user_prompt: { content: prompt },
        status: 'completed',
        model_messages: messages,
        model_name: 'm',
        created_at: '2026-01-01T00:00:00Z',
        consent_to_share: false,
        ...overrides,
    } as AgentRun;
}

const response = (runId: string, parts: any[]): ModelMessage => ({ kind: 'response', run_id: runId, parts });
const request = (runId: string, parts: any[]): ModelMessage => ({
    kind: 'request',
    run_id: runId,
    parts,
    instructions: '',
});
const text = (content: string) => ({ part_kind: 'text', content });
const call = (id: string, args: unknown = { query: 'x' }) => ({
    part_kind: 'tool-call',
    tool_name: 'search_items',
    tool_call_id: id,
    args,
});
const ret = (id: string, content: unknown, outcome: 'success' | 'failed' = 'success') => ({
    part_kind: 'tool-return',
    tool_name: 'search_items',
    tool_call_id: id,
    content,
    outcome,
});

describe('buildRunHistory', () => {
    it('returns no history for a new thread', () => {
        expect(buildRunHistory([run('r1', 'hi', [response('r1', [text('hello')])])], null)).toEqual([]);
    });

    it('replays the user message and the assistant text of each run, oldest first', () => {
        const runs = [
            run('r1', 'first question', [response('r1', [text('first answer')])]),
            run('r2', 'second question', [response('r2', [{ part_kind: 'thinking', content: 'hmm' }, text('second answer')])]),
        ];

        expect(buildRunHistory(runs, 'thread-1')).toEqual([
            { role: 'user', content: 'first question' },
            { role: 'assistant', content: 'first answer' },
            { role: 'user', content: 'second question' },
            { role: 'assistant', content: 'second answer' },
        ]);
    });

    it('keeps each tool call paired with its return, the return right after the call', () => {
        const runs = [
            run('r1', 'find papers', [
                response('r1', [text('Searching.'), call('c1', { query: 'mice' })]),
                request('r1', [ret('c1', { type: 'search_response', request_id: 'q', items: [1, 2] })]),
                response('r1', [text('Found two.')]),
            ]),
        ];

        expect(buildRunHistory(runs, 'thread-1')).toEqual([
            { role: 'user', content: 'find papers' },
            {
                role: 'assistant',
                content: 'Searching.',
                toolCalls: [
                    { id: 'c1', name: 'search_items', args: { query: 'mice' }, rawArgs: '{"query":"mice"}', parseError: null },
                ],
            },
            { role: 'tool', content: '{"items":[1,2]}', toolCallId: 'c1' },
            { role: 'assistant', content: 'Found two.' },
        ]);
    });

    it('replays a failed tool return as its error text', () => {
        const runs = [
            run('r1', 'q', [
                response('r1', [call('c1')]),
                request('r1', [ret('c1', 'Library not searchable.', 'failed')]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1');
        expect(history[2]).toEqual({ role: 'tool', content: 'Library not searchable.', toolCallId: 'c1' });
    });

    it('parses string arguments and replays unparseable ones as an empty JSON object', () => {
        const runs = [
            run('r1', 'q', [
                response('r1', [call('c1', '{"query":"a"}'), call('c2', '{not json'), call('c3', '[1,2]')]),
                request('r1', [ret('c1', {}), ret('c2', {}), ret('c3', {})]),
            ]),
        ];

        const [, assistant] = buildRunHistory(runs, 'thread-1');
        expect(assistant.toolCalls).toEqual([
            { id: 'c1', name: 'search_items', args: { query: 'a' }, rawArgs: '{"query":"a"}', parseError: null },
            { id: 'c2', name: 'search_items', args: {}, rawArgs: '{}', parseError: null },
            { id: 'c3', name: 'search_items', args: {}, rawArgs: '{}', parseError: null },
        ]);
    });

    it('renders earlier prompts with their context, dropping context from libraries outside the scope', () => {
        const runs = [
            run('r1', '/explain', [response('r1', [text('done')])], {
                user_prompt: {
                    content: '/explain',
                    actions: [{ command: 'explain', action_id: 'a', prompt: 'Explain the method.' }],
                    attachments: [
                        { type: 'item', library_id: 1, library_ref: 'u', zotero_key: 'ITEMKEY1' },
                        { type: 'item', library_id: 9, zotero_key: 'SECRET01' },
                    ],
                },
            }),
        ];

        const [user] = buildRunHistory(runs, 'thread-1', { isLibrarySearchable: (id) => id === 1 });
        expect(user.role).toBe('user');
        expect(user.content).toContain('Explain the method.');
        expect(user.content).toContain('u-ITEMKEY1');
        expect(user.content).not.toContain('SECRET01');
    });

    it('drops all library context from earlier prompts when no scope check is given', () => {
        const runs = [
            run('r1', 'q', [response('r1', [text('a')])], {
                user_prompt: { content: 'q', attachments: [{ type: 'item', library_id: 1, zotero_key: 'ITEMKEY1' }] },
            }),
        ];
        expect(buildRunHistory(runs, 'thread-1')[0]).toEqual({ role: 'user', content: 'q' });
    });

    it('drops a tool call that never got a return, and a return with no call', () => {
        const runs = [
            run('r1', 'q', [
                response('r1', [text('Looking.'), call('c1'), call('c2')]),
                request('r1', [ret('c1', { ok: 1 }), ret('orphan', { ok: 2 })]),
            ], { status: 'canceled' }),
        ];

        const history = buildRunHistory(runs, 'thread-1');
        expect(history).toHaveLength(3);
        expect(history[1].toolCalls?.map((c) => c.id)).toEqual(['c1']);
        expect(history[2].toolCallId).toBe('c1');
    });

    it('drops an assistant turn left with neither text nor answered calls', () => {
        const runs = [run('r1', 'q', [response('r1', [call('c1')])], { status: 'canceled' })];

        expect(buildRunHistory(runs, 'thread-1')).toEqual([{ role: 'user', content: 'q' }]);
    });

    it('skips runs from other threads and runs without a user message', () => {
        const runs = [
            run('r1', 'other', [response('r1', [text('x')])], { thread_id: 'thread-2' }),
            run('r2', '', [response('r2', [call('c1')]), request('r2', [ret('c1', {})])]),
            run('r3', 'mine', [response('r3', [text('y')])]),
        ];

        expect(buildRunHistory(runs, 'thread-1')).toEqual([
            { role: 'user', content: 'mine' },
            { role: 'assistant', content: 'y' },
        ]);
    });

    it('drops whole runs from the oldest end to fit half the context window', () => {
        const long = 'x'.repeat(400); // ~100 tokens
        const runs = [
            run('r1', long, [response('r1', [text(long)])]),
            run('r2', long, [response('r2', [text(long)])]),
            run('r3', 'last', [response('r3', [text('reply')])]),
        ];

        const history = buildRunHistory(runs, 'thread-1', { contextWindow: 500 });

        // 250-token budget: r1 (200) must go, r2 (200) + r3 (~3) fit.
        expect(history.map((m) => m.content)).toEqual([long, long, 'last', 'reply']);
        expect(history[0].role).toBe('user');
    });

    it('keeps the most recent run, with its tool results elided, when it alone exceeds the budget', () => {
        const long = 'x'.repeat(4000); // ~1000 tokens
        const runs = [
            run('r1', 'older', [response('r1', [text('old answer')])]),
            run('r2', 'read the paper', [
                response('r2', [call('c1', { id: 'a' })]),
                request('r2', [ret('c1', long)]),
                response('r2', [text('Summary.')]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', { contextWindow: 200 });

        expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
        expect(history[0].content).toBe('read the paper');
        expect(history[2]).toEqual({ role: 'tool', content: ELIDED_TOOL_RESULT, toolCallId: 'c1' });
        expect(history[3].content).toBe('Summary.');
    });

    it('keeps everything when no context window is set', () => {
        const long = 'x'.repeat(4000);
        const runs = [run('r1', long, [response('r1', [text(long)])])];
        expect(buildRunHistory(runs, 'thread-1', { contextWindow: null })).toHaveLength(2);
    });

    it('estimates tokens from content and tool-call arguments', () => {
        expect(
            estimateTokens([
                { role: 'user', content: 'abcd' },
                {
                    role: 'assistant',
                    content: '',
                    toolCalls: [{ id: 'c', name: 'ab', args: {}, rawArgs: 'cd', parseError: null }],
                },
            ])
        ).toBe(2);
    });

    it('filters excluded-library items from mixed tool returns while preserving valid toolCall/tool pairing', () => {
        const runs = [
            run('r1', 'search papers', [
                response('r1', [call('c1', { title_query: 'climate' }), call('c2', { item_ids: ['1-ITEMA001', '2-SECRET01'] })]),
                request('r1', [
                    ret('c1', {
                        type: 'item_search_by_metadata',
                        request_id: 'req-1',
                        items: [
                            { item: { library_id: 1, library_ref: 'u', zotero_key: 'ITEMA001', title: 'Allowed Paper' }, attachments: [] },
                            { item: { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01', title: 'Secret Paper' }, attachments: [] },
                        ],
                    }),
                    ret('c2', JSON.stringify({
                        items: [
                            { item_id: '1-ITEMA001', title: 'Allowed Paper' },
                            { item_id: '2-SECRET01', title: 'Secret Paper' },
                        ],
                        not_found: ['2-MISSING2', '1-MISSING1'],
                    })),
                ]),
                response('r1', [text('Summarized.')]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: ({ library_ref, library_id }) =>
                library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null),
        });

        expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'assistant']);
        expect(history[1].toolCalls?.map((c) => c.id)).toEqual(['c1', 'c2']);
        expect(history[2].toolCallId).toBe('c1');
        expect(history[2].content).toContain('ITEMA001');
        expect(history[2].content).not.toContain('SECRET01');
        expect(history[2].content).not.toContain('Secret Paper');
        expect(history[3].toolCallId).toBe('c2');
        expect(history[3].content).toContain('1-ITEMA001');
        expect(history[3].content).toContain('1-MISSING1');
        expect(history[3].content).not.toContain('2-SECRET01');
        expect(history[3].content).not.toContain('Secret Paper');
        expect(history[3].content).not.toContain('2-MISSING2');
    });

    it('replaces wholly excluded-library tool returns cleanly while keeping toolCall/tool pairing intact', () => {
        const runs = [
            run('r1', 'read secret pdf and list collections', [
                response('r1', [
                    { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'c-att', args: { attachment_id: '2-SECRETPD' } },
                    { part_kind: 'tool-call', tool_name: 'list_collections', tool_call_id: 'c-col', args: { library: '2' } },
                    { part_kind: 'tool-call', tool_name: 'read_note', tool_call_id: 'c-note', args: { note_id: '2-SECRETNT' } },
                    { part_kind: 'tool-call', tool_name: 'list_libraries', tool_call_id: 'c-libs', args: {} },
                    { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'c-ext', args: { attachment_id: 'ext-LOCAL001' } },
                ]),
                request('r1', [
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_attachment',
                        tool_call_id: 'c-att',
                        content: {
                            type: 'read_attachment',
                            attachment_id: '2-SECRETPD',
                            attachment: { library_id: 2, zotero_key: 'SECRETPD' },
                            pages: [{ page_number: 1, text: 'Confidential Lib B content' }],
                        },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'list_collections',
                        tool_call_id: 'c-col',
                        content: {
                            type: 'list_collections',
                            library_id: 2,
                            library_name: 'Private Group',
                            collections: [{ collection_key: 'COL00001', name: 'Hidden Folder' }],
                            total_count: 1,
                        },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_note',
                        tool_call_id: 'c-note',
                        content: {
                            type: 'read_note',
                            note_id: '2-SECRETNT',
                            library_id: 2,
                            title: 'Private Note',
                            content: 'Top secret note body',
                        },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'list_libraries',
                        tool_call_id: 'c-libs',
                        content: {
                            type: 'list_libraries',
                            libraries: [
                                { library_id: 1, library_ref: 'u', name: 'My Library' },
                                { library_id: 2, library_ref: 'g42', name: 'Private Group' },
                            ],
                            total_count: 2,
                        },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_attachment',
                        tool_call_id: 'c-ext',
                        content: {
                            type: 'read_attachment',
                            attachment_id: 'ext-LOCAL001',
                            attachment: { library_id: -1, zotero_key: 'LOCAL001' },
                            pages: [{ page_number: 1, text: 'User computer file' }],
                        },
                    },
                ]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: ({ library_ref, library_id }) =>
                library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null),
        });

        expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'tool', 'tool']);
        expect(history[1].toolCalls?.map((c) => c.id)).toEqual(['c-att', 'c-col', 'c-note', 'c-libs', 'c-ext']);

        for (const msg of history.slice(2, 5)) {
            expect(msg.content).toContain('library_excluded');
            expect(msg.content).not.toContain('Confidential');
            expect(msg.content).not.toContain('Private Group');
            expect(msg.content).not.toContain('Hidden Folder');
            expect(msg.content).not.toContain('Private Note');
            expect(msg.content).not.toContain('Top secret note body');
        }

        const libsMsg = JSON.parse(history[5].content);
        expect(libsMsg.libraries).toEqual([{ library_id: 1, library_ref: 'u', name: 'My Library' }]);
        expect(libsMsg.total_count).toBe(1);

        expect(history[6].content).toContain('User computer file');
    });

    it('masks empty-result list_items/zotero_search/find_annotations/libraries_filter and failed returns targeting excluded libraries', () => {
        const resolveLib = ({ library_ref, library_id }: { library_id?: number | null; library_ref?: string | null }) =>
            library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null);
        const runs = [
            run('r1', 'browse secret group', [
                response('r1', [
                    { part_kind: 'tool-call', tool_name: 'list_items', tool_call_id: 'c-list', args: { library: 'g42', collection: 'Secret' } },
                    { part_kind: 'tool-call', tool_name: 'zotero_search', tool_call_id: 'c-zsearch', args: { library: 2, conditions: [] } },
                    { part_kind: 'tool-call', tool_name: 'find_annotations', tool_call_id: 'c-ann', args: { library: 'g42' } },
                    { part_kind: 'tool-call', tool_name: 'item_search_by_metadata', tool_call_id: 'c-meta', args: { libraries_filter: ['g42'], title_query: 'x' } },
                    { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'c-fail', args: { attachment_id: '2-SECRETPD' } },
                    { part_kind: 'tool-call', tool_name: 'read', tool_call_id: 'c-file-bad', args: { file: '2-SECRETFL' } },
                    { part_kind: 'tool-call', tool_name: 'read', tool_call_id: 'c-file-ext', args: { file: 'ext-ALLOW01' } },
                ]),
                request('r1', [
                    {
                        part_kind: 'tool-return',
                        tool_name: 'list_items',
                        tool_call_id: 'c-list',
                        content: { type: 'list_items', items: [], total_count: 0, library_name: 'Private Group', collection_name: 'Secret' },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'zotero_search',
                        tool_call_id: 'c-zsearch',
                        content: { type: 'zotero_search', items: [], total_count: 0 },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'find_annotations',
                        tool_call_id: 'c-ann',
                        content: { type: 'find_annotations', annotations: [], total_count: 0, note: 'Private Group has 0 highlights' },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'item_search_by_metadata',
                        tool_call_id: 'c-meta',
                        content: { type: 'item_search_by_metadata', items: [], total_count: 0 },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_attachment',
                        tool_call_id: 'c-fail',
                        outcome: 'failed',
                        content: 'Failed to read 2-SECRETPD: Confidential Title',
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read',
                        tool_call_id: 'c-file-bad',
                        content: { text: 'Hidden group PDF body' },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read',
                        tool_call_id: 'c-file-ext',
                        content: { text: 'Permitted external file body' },
                    },
                ]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: resolveLib,
        });

        expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'tool', 'tool', 'tool', 'tool', 'tool', 'tool']);
        for (const msg of history.slice(2, 8)) {
            expect(msg.content).toContain('library_excluded');
            expect(msg.content).not.toContain('Private Group');
            expect(msg.content).not.toContain('Secret');
            expect(msg.content).not.toContain('Confidential Title');
            expect(msg.content).not.toContain('Hidden group PDF body');
        }
        expect(history[8].content).toContain('Permitted external file body');
    });

    it('scrubs metadata.supplemental_data arrays and resets stale already_in_library on excluded matches', () => {
        const resolveLib = ({ library_ref, library_id }: { library_id?: number | null; library_ref?: string | null }) =>
            library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null);

        const scrubbed = scrubToolReturnPart(
            {
                part_kind: 'tool-return',
                tool_name: 'scholarly_search',
                tool_call_id: 'c-schol',
                outcome: 'success',
                content: {
                    references: [
                        { external_id: 'oa:W1', title: 'Only Lib B Match', already_in_library: true },
                        { external_id: 'oa:W2', title: 'Both Libs Match', already_in_library: true },
                    ],
                },
                metadata: {
                    supplemental_data: [
                        {
                            external_id: 'oa:W1',
                            source: 'openalex',
                            library_items: [{ library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01' }],
                        },
                        {
                            external_id: 'oa:W2',
                            source: 'openalex',
                            library_items: [
                                { library_id: 1, library_ref: 'u', zotero_key: 'ALLOW001' },
                                { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET02' },
                            ],
                        },
                    ],
                },
            },
            { isLibrarySearchable: (id) => id === 1, resolveLibraryId: resolveLib, mode: 'ui' }
        );

        expect(scrubbed).not.toBeNull();
        expect(scrubbed?.content.references).toEqual([
            { external_id: 'oa:W1', title: 'Only Lib B Match', already_in_library: false },
            { external_id: 'oa:W2', title: 'Both Libs Match', already_in_library: true },
        ]);
        expect(scrubbed?.metadata?.supplemental_data).toEqual([
            { external_id: 'oa:W1', source: 'openalex', library_items: [] },
            { external_id: 'oa:W2', source: 'openalex', library_items: [{ library_id: 1, library_ref: 'u', zotero_key: 'ALLOW001' }] },
        ]);
    });

    it('preserves permitted Library A read_note when all cited_items come from excluded Library B', () => {
        const resolveLib = ({ library_ref, library_id }: { library_id?: number | null; library_ref?: string | null }) =>
            library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null);
        const runs = [
            run('r1', 'read my note', [
                response('r1', [{ part_kind: 'tool-call', tool_name: 'read_note', tool_call_id: 'c-note-ok', args: { note_id: 'u-NOTEOK01' } }]),
                request('r1', [
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_note',
                        tool_call_id: 'c-note-ok',
                        content: {
                            type: 'read_note',
                            note_id: 'u-NOTEOK01',
                            library_id: 1,
                            library_ref: 'u',
                            title: 'My Summary Note',
                            content: 'Important Library A note text',
                            cited_items: [
                                { item_id: 'g42-SECRET01', library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01', title: 'Hidden Citation' },
                            ],
                        },
                    },
                ]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: resolveLib,
        });

        expect(history[2].content).toContain('Important Library A note text');
        expect(history[2].content).not.toContain('library_excluded');
        expect(history[2].content).not.toContain('SECRET01');
        expect(history[2].content).not.toContain('Hidden Citation');
    });

    it('fails closed when unresolved portable library_ref conflicts with stale library_id and supports resolveLibraryId', () => {
        const runs = [
            run('r1', 'check portable resolution', [
                response('r1', [
                    call('c-stale', { title_query: 'stale' }),
                    { part_kind: 'tool-call', tool_name: 'get_metadata', tool_call_id: 'c-port', args: { item_ids: ['u-PORTABL1', 'g42-PORTABL2'] } },
                ]),
                request('r1', [
                    ret('c-stale', {
                        items: [
                            { item: { library_id: 1, library_ref: 'g42', zotero_key: 'STALEKEY', title: 'Unavailable Group Paper' }, attachments: [] },
                            { item: { library_id: 1, zotero_key: 'LEGACY01', title: 'Legacy Personal Paper' }, attachments: [] },
                        ],
                    }),
                    ret('c-port', {
                        items: [
                            { item_id: 'u-PORTABL1', title: 'Portable Allowed' },
                            { item_id: 'g42-PORTABL2', title: 'Portable Excluded' },
                        ],
                    }),
                ]),
            ]),
        ];

        const withoutResolver = buildRunHistory(runs, 'thread-1', { isLibrarySearchable: (id) => id === 1 });
        expect(withoutResolver[2].content).toContain('LEGACY01');
        expect(withoutResolver[2].content).not.toContain('STALEKEY');
        expect(withoutResolver[2].content).not.toContain('Unavailable Group Paper');
        // Without a host resolver, portable-only u-/g42- fail closed -> whole c-port excluded
        expect(withoutResolver[3].content).toContain('library_excluded');

        const withResolver = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: ({ library_ref, library_id }) =>
                library_ref === 'u' ? 1 : library_ref === 'g42' ? null : (library_id ?? null),
        });
        expect(withResolver[2].content).toContain('LEGACY01');
        expect(withResolver[2].content).not.toContain('STALEKEY');
        expect(withResolver[3].content).toContain('Portable Allowed');
        expect(withResolver[3].content).not.toContain('Portable Excluded');
    });

    it('redacts rawArgs and args to {} for wholly-excluded tool calls during replay', () => {
        const resolveLib = ({ library_ref, library_id }: { library_id?: number | null; library_ref?: string | null }) =>
            library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null);
        const resolveName = (name: string) => (name.toLowerCase() === 'private group' ? 2 : null);

        const runs = [
            run('r1', 'inspect excluded library', [
                response('r1', [
                    { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'c-att', args: { attachment_id: '2-SECRETPD' } },
                    { part_kind: 'tool-call', tool_name: 'list_items', tool_call_id: 'c-name', args: { library: 'Private Group', collection: 'Hidden Lab' } },
                    { part_kind: 'tool-call', tool_name: 'item_search_by_metadata', tool_call_id: 'c-filter', args: { libraries_filter: ['g42'], title_query: 'confidential' } },
                    { part_kind: 'tool-call', tool_name: 'list_items', tool_call_id: 'c-return-excl', args: { collection: 'Secret Return Only' } },
                    { part_kind: 'tool-call', tool_name: 'read_attachment', tool_call_id: 'c-ok', args: { attachment_id: 'u-ALLOW001' } },
                ]),
                request('r1', [
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_attachment',
                        tool_call_id: 'c-att',
                        content: { type: 'read_attachment', attachment_id: '2-SECRETPD', pages: [{ page_number: 1, text: 'Secret' }] },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'list_items',
                        tool_call_id: 'c-name',
                        content: { type: 'list_items', items: [], total_count: 0 },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'item_search_by_metadata',
                        tool_call_id: 'c-filter',
                        content: { type: 'item_search_by_metadata', items: [], total_count: 0 },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'list_items',
                        tool_call_id: 'c-return-excl',
                        content: {
                            type: 'list_items',
                            library_id: 2,
                            items: [{ item: { library_id: 2, zotero_key: 'SECRET01', title: 'Hidden' }, attachments: [] }],
                        },
                    },
                    {
                        part_kind: 'tool-return',
                        tool_name: 'read_attachment',
                        tool_call_id: 'c-ok',
                        content: {
                            type: 'read_attachment',
                            attachment_id: 'u-ALLOW001',
                            attachment: { library_id: 1, library_ref: 'u', zotero_key: 'ALLOW001' },
                            pages: [{ page_number: 1, text: 'Permitted text' }],
                        },
                    },
                ]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: resolveLib,
            resolveLibraryName: resolveName,
        });

        const assistant = history[1];
        expect(assistant.role).toBe('assistant');
        expect(assistant.toolCalls).toEqual([
            { id: 'c-att', name: 'read_attachment', args: {}, rawArgs: '{}', parseError: null },
            { id: 'c-name', name: 'list_items', args: {}, rawArgs: '{}', parseError: null },
            { id: 'c-filter', name: 'item_search_by_metadata', args: {}, rawArgs: '{}', parseError: null },
            { id: 'c-return-excl', name: 'list_items', args: {}, rawArgs: '{}', parseError: null },
            {
                id: 'c-ok',
                name: 'read_attachment',
                args: { attachment_id: 'u-ALLOW001' },
                rawArgs: '{"attachment_id":"u-ALLOW001"}',
                parseError: null,
            },
        ]);
    });

    it('scrubs mixed searchable and excluded targets from toolCalls args and rawArgs during replay', () => {
        const resolveLib = ({ library_ref, library_id }: { library_id?: number | null; library_ref?: string | null }) =>
            library_ref === 'u' ? 1 : library_ref === 'g42' ? 2 : (library_id ?? null);
        const resolveName = (name: string) =>
            name.toLowerCase() === 'my library' ? 1 : name.toLowerCase() === 'private group' ? 2 : null;

        const runs = [
            run('r1', 'mixed targets', [
                response('r1', [
                    {
                        part_kind: 'tool-call',
                        tool_name: 'item_search_by_metadata',
                        tool_call_id: 'c-mix-libs',
                        args: { libraries_filter: ['u', 'g42', 'Private Group'], title_query: 'climate' },
                    },
                    {
                        part_kind: 'tool-call',
                        tool_name: 'get_metadata',
                        tool_call_id: 'c-mix-items',
                        args: JSON.stringify({ item_ids: ['1-ALLOW001', '2-SECRET01'], attachment_ids: ['u-ATTALLOW', 'g42-ATTEXCL'] }),
                    },
                ]),
                request('r1', [
                    ret('c-mix-libs', {
                        items: [
                            { item: { library_id: 1, library_ref: 'u', zotero_key: 'ALLOW001', title: 'Allowed' }, attachments: [] },
                            { item: { library_id: 2, library_ref: 'g42', zotero_key: 'SECRET01', title: 'Secret' }, attachments: [] },
                        ],
                    }),
                    ret('c-mix-items', {
                        items: [
                            { item_id: '1-ALLOW001', title: 'Allowed' },
                            { item_id: '2-SECRET01', title: 'Secret' },
                        ],
                    }),
                ]),
            ]),
        ];

        const history = buildRunHistory(runs, 'thread-1', {
            isLibrarySearchable: (id) => id === 1,
            resolveLibraryId: resolveLib,
            resolveLibraryName: resolveName,
        });

        const assistant = history[1];
        expect(assistant.toolCalls).toEqual([
            {
                id: 'c-mix-libs',
                name: 'item_search_by_metadata',
                args: { libraries_filter: ['u'], title_query: 'climate' },
                rawArgs: JSON.stringify({ libraries_filter: ['u'], title_query: 'climate' }),
                parseError: null,
            },
            {
                id: 'c-mix-items',
                name: 'get_metadata',
                args: { item_ids: ['1-ALLOW001'], attachment_ids: ['u-ATTALLOW'] },
                rawArgs: JSON.stringify({ item_ids: ['1-ALLOW001'], attachment_ids: ['u-ATTALLOW'] }),
                parseError: null,
            },
        ]);
    });
});
