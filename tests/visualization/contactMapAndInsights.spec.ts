import { describe, expect, it } from 'vitest';
import { buildContactMap } from '../../services/visualization/contactMapBuilder';
import { buildRegulatoryInsights } from '../../services/visualization/regulatoryInsights';
import type { BNGLModel, ReactionRule } from '../../types';

describe('contactMapBuilder and regulatoryInsights graph extraction', () => {
  it('merges ruleIds and ruleLabels when two rules write the same bond in reversed molecule order', () => {
    const rules: ReactionRule[] = [
      {
        name: 'Bind_AB',
        reactants: ['A(b)', 'B(a)'],
        products: ['A(b!1).B(a!1)'],
        rate: 'kf1',
        isBidirectional: false,
      },
      {
        name: 'Bind_BA',
        reactants: ['B(a)', 'A(b)'],
        products: ['B(a!1).A(b!1)'],
        rate: 'kf2',
        isBidirectional: false,
      },
    ];

    const contactMap = buildContactMap(rules);
    expect(contactMap.edges).toHaveLength(1);
    expect(contactMap.edges[0].ruleIds).toEqual(['Bind_AB', 'Bind_BA']);
    expect(contactMap.edges[0].ruleLabels).toEqual(['Bind_AB', 'Bind_BA']);
  });

  it('handles synthesis/degradation null tokens (0) in buildContactMap without throwing', () => {
    const rules: ReactionRule[] = [
      { name: 'Synth', reactants: ['0'], products: ['A(b)'], rate: 'ks', isBidirectional: false },
      { name: 'Deg', reactants: ['A(b)'], products: ['0'], rate: 'kd', isBidirectional: false },
    ];

    const contactMap = buildContactMap(rules);
    const molNode = contactMap.nodes.find((n) => n.type === 'molecule' && n.label === 'A');
    expect(molNode).toBeDefined();
  });

  it('handles multi-pattern BNGL observables and null synthesis/degradation rules in buildRegulatoryInsights', () => {
    const model: BNGLModel = {
      parameters: {},
      moleculeTypes: [
        { name: 'A', components: ['y~u~p'] },
        { name: 'B', components: ['y~u~p'] },
      ],
      species: [
        { name: 'A(y~u)', initialConcentration: 100 },
        { name: 'B(y~u)', initialConcentration: 50 },
      ],
      observables: [
        { type: 'molecules', name: 'TotalPhospho', pattern: 'A(y~p) B(y~p)' },
      ],
      reactions: [],
      reactionRules: [
        { name: 'SynthA', reactants: ['0'], products: ['A(y~u)'], rate: '1', isBidirectional: false },
        { name: 'PhosA', reactants: ['A(y~u)'], products: ['A(y~p)'], rate: '0.5', isBidirectional: false },
        { name: 'DegB', reactants: ['B(y~u)'], products: ['0'], rate: '0.1', isBidirectional: false },
      ],
    };

    const insights = buildRegulatoryInsights(model);
    expect(insights).not.toBeNull();
    expect(insights!.observableToAtoms.TotalPhospho).toEqual(['A.y~p', 'B.y~p']);
    expect(insights!.atomToObservables['A.y~p']).toEqual(['TotalPhospho']);
    expect(insights!.atomToObservables['B.y~p']).toEqual(['TotalPhospho']);
    expect(insights!.ruleImpacts.SynthA.produces).toEqual(['A.y~u']);
    expect(insights!.ruleImpacts.DegB.consumes).toEqual(['B.y~u']);
  });
});
