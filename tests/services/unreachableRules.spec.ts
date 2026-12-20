import { describe, expect, it } from 'vitest';
import { parseBNGL } from '../../services/parseBNGL';
import { findUnreachableRules } from '../../services/bngl/UnreachableRules';
import type { BNGLModel } from '../../types';

describe('findUnreachableRules', () => {
  it('propagates reachability across the reverse direction of bidirectional rules', () => {
    const model = parseBNGL(`
      begin model
      begin parameters
        kf 0.1
        kr 0.2
      end parameters
      begin molecule types
        A()
        B()
        C()
      end molecule types
      begin seed species
        B() 100
      end seed species
      begin reaction rules
        R_rev: A() <-> B() kf, kr
        R_down: A() -> C() kf
      end reaction rules
      end model
    `);

    expect(findUnreachableRules(model)).toEqual([]);
  });

  it('does not treat a bidirectional rule with an explicit zero reverse rate as reverse-reachable', () => {
    const model = parseBNGL(`
      begin model
      begin parameters
        kf 0.1
      end parameters
      begin molecule types
        A()
        B()
      end molecule types
      begin seed species
        B() 100
      end seed species
      begin reaction rules
        R_rev_zero: A() <-> B() kf, 0
      end reaction rules
      end model
    `);

    expect(findUnreachableRules(model)).toEqual(['R_rev_zero']);
  });

  it('tracks reachability per rule index so duplicate rule names do not mask unreachable rules', () => {
    const model: BNGLModel = {
      name: 'DuplicateNames',
      parameters: { kf: 0.1 },
      moleculeTypes: [
        { name: 'A', components: [] },
        { name: 'Ghost', components: [] },
      ],
      species: [{ name: 'A()', initialConcentration: 10, isConstant: false }],
      observables: [],
      reactions: [],
      reactionRules: [
        {
          name: 'SharedName',
          reactants: ['A()'],
          products: ['A()'],
          rate: 'kf',
          isBidirectional: false,
        },
        {
          name: 'SharedName',
          reactants: ['Ghost()'],
          products: ['A()'],
          rate: 'kf',
          isBidirectional: false,
        },
      ],
    };

    expect(findUnreachableRules(model)).toEqual(['SharedName']);
  });

  it('treats explicit degradation/synthesis sink tokens as empty reactant sets', () => {
    const model: BNGLModel = {
      name: 'SinkSynth',
      parameters: { ksyn: 1.0, kuse: 0.1 },
      moleculeTypes: [
        { name: 'A', components: [] },
        { name: 'B', components: [] },
      ],
      species: [],
      observables: [],
      reactions: [],
      reactionRules: [
        {
          name: 'Synth',
          reactants: ['0'],
          products: ['A()'],
          rate: 'ksyn',
          isBidirectional: false,
        },
        {
          name: 'UseA',
          reactants: ['A()'],
          products: ['B()'],
          rate: 'kuse',
          isBidirectional: false,
        },
      ],
    };

    expect(findUnreachableRules(model)).toEqual([]);
  });
});
