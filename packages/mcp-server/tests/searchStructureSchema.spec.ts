import { describe, expect, it } from 'vitest';
import { handleSearchStructure } from '../src/handlers/searchStructure.js';
import { searchStructureArgsSchema } from '../src/schemas/index.js';

describe('search_structure retirement and schema', () => {
  it('retires search_structure with UNSUPPORTED_LEGACY_TOOL', async () => {
    const res = await handleSearchStructure({ code: 'begin model\nend model' });
    expect(res.isError).toBe(true);
    expect((res.structuredContent as { code: string }).code).toBe('UNSUPPORTED_LEGACY_TOOL');
  });

  it.each([
    { code: '', experimental_data: [{ time: 0, observable: 'A', value: 1 }] },
    { code: 'model', experimental_data: [] },
    { code: 'model', experimental_data: [{ time: 0, observables: {} }] },
    { code: 'model', experimental_data: [{ time: 0, observable: 'A' }] },
    { code: 'model', experimental_data: [{ time: 0, observable: 'A', value: Number.NaN }] },
    { code: 'model', experimental_data: [{ time: 0, observable: 'A', value: 1 }], inclusion_prior: -0.1 },
    { code: 'model', experimental_data: [{ time: 0, observable: 'A', value: 1 }], inclusion_prior: 1.1 },
  ])('rejects malformed input: %o', (input) => {
    expect(searchStructureArgsSchema.safeParse(input).success).toBe(false);
  });
});
