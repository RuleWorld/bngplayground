import { describe, expect, it } from 'vitest';
import { handleQssaReduction } from '../src/handlers/qssaReduction.js';

describe('qssa_reduction handler (retired in PR-P5)', () => {
    it('returns UNSUPPORTED_LEGACY_TOOL for analyze mode', async () => {
        const result = await handleQssaReduction({
            code: 'begin model\nend model',
            mode: 'analyze',
        });

        expect(result.isError).toBe(true);
        const body = JSON.parse(result.content[0].text);
        expect(body.code).toBe('UNSUPPORTED_LEGACY_TOOL');
        expect(body.tool).toBe('qssa_reduction');
        expect(body.recovery).toContain('CVODE');
        expect(body.recovery).toContain('MCP_MIGRATION_v1.md');
        expect(body.relatedTools).toContain('simulate');
    });

    it('returns UNSUPPORTED_LEGACY_TOOL for apply mode and legacy args', async () => {
        const result = await handleQssaReduction({
            code: '',
            mode: 'apply',
            species_to_eliminate: ['ES'],
        });

        expect(result.isError).toBe(true);
        const body = JSON.parse(result.content[0].text);
        expect(body.code).toBe('UNSUPPORTED_LEGACY_TOOL');
        expect(body.tool).toBe('qssa_reduction');
    });
});
