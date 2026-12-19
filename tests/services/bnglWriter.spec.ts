import { describe, expect, it } from 'vitest';
import { parseBNGL } from '../../services/parseBNGL';
import { writeBNGL } from '../../services/bngl/BNGLWriter';
import { runFiniteActionsWithBng3 } from '../../services/bng3Loader';
import type { BNGLModel } from '../../types';

describe('BNGLWriter valid BioNetGen syntax', () => {
  it('emits space-separated rule modifiers including TotalRate and omits invalid exclude_intramolecular', async () => {
    const baseSource = `begin model
begin parameters
  k 1
end parameters
begin molecule types
  A(b)
  B(a)
end molecule types
begin seed species
  A(b!1).B(a!1) 10
end seed species
begin observables
  Molecules Atot A()
end observables
begin reaction rules
  A(b!1).B(a!1) -> 0 k
end reaction rules
end model`;

    const parsed = parseBNGL(baseSource);
    const model: BNGLModel = {
      ...parsed,
      reactionRules: [
        {
          ...parsed.reactionRules[0],
          totalRate: true,
          deleteMolecules: true,
          moveConnected: true,
          allowsIntramolecular: false,
        },
      ],
    };

    const written = writeBNGL(model);
    const ruleLine = written
      .split('\n')
      .find((line) => line.includes('A(b!1).B(a!1) -> 0'));

    expect(ruleLine).toBeDefined();
    expect(ruleLine).toContain('TotalRate DeleteMolecules MoveConnected');
    expect(ruleLine).not.toContain('DeleteMolecules,');
    expect(ruleLine).not.toContain('exclude_intramolecular');

    // Must parse and simulate cleanly in BNG3 WASM
    const sim = await runFiniteActionsWithBng3({
      bnglSource: written,
      mode: 'one_phase',
      phaseOptions: { method: 'ode', t_end: 1, n_steps: 2 },
    });
    expect(sim.data).toHaveLength(3);
  });

  it('omits begin reactions block by default so parsed models round-trip as valid .bngl', () => {
    const src = `begin model
begin parameters
  k 1
end parameters
begin molecule types
  A()
  B()
end molecule types
begin seed species
  A() 10
end seed species
begin observables
  Molecules Atot A()
  Molecules Btot B()
end observables
begin reaction rules
  A() -> B() k
end reaction rules
end model`;

    const parsed = parseBNGL(src);
    expect(parsed.reactions.length).toBeGreaterThan(0);

    const writtenDefault = writeBNGL(parsed);
    expect(writtenDefault).not.toContain('begin reactions');

    const writtenWithReactions = writeBNGL(parsed, { includeReactions: true });
    expect(writtenWithReactions).toContain('begin reactions');
  });
});
