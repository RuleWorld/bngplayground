import { describe, expect, it } from 'vitest';
import { handleComposeModel } from '../src/handlers/composeModel';

describe('compose_model (retired in PR-P5)', () => {
    it('returns explicit UNSUPPORTED_LEGACY_TOOL error with migration guidance for indra_nlp', async () => {
        const result = await handleComposeModel({
            source: 'indra_nlp',
            indra_text: 'BRAF phosphorylates MAP2K1',
        });

        expect(result.isError).toBe(true);
        const sc = result.structuredContent as { code: string; tool: string; recovery: string; relatedTools: string[] };
        expect(sc.code).toBe('UNSUPPORTED_LEGACY_TOOL');
        expect(sc.tool).toBe('compose_model');
        expect(sc.recovery).toContain('edit_model');
        expect(sc.recovery).toContain('MCP_MIGRATION_v1.md');
        expect(sc.relatedTools).toContain('edit_model');
    });

    it('returns explicit UNSUPPORTED_LEGACY_TOOL error with migration guidance for indra_db', async () => {
        const result = await handleComposeModel({
            source: 'indra_db',
            indra_query: { subject: 'BRAF', object: 'MAP2K1', type: 'Phosphorylation' },
        });

        expect(result.isError).toBe(true);
        const sc = result.structuredContent as { code: string; tool: string };
        expect(sc.code).toBe('UNSUPPORTED_LEGACY_TOOL');
        expect(sc.tool).toBe('compose_model');
    });
});
