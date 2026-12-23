import { describe, expect, it } from 'vitest';
import { parseBNGL } from '../../services/parseBNGL';

describe('parseBNGL rule label and compartment prefix handling', () => {
  it('preserves compartment prefixes on unlabeled rules instead of treating @COMP: as a rule label', () => {
    const model = parseBNGL(`
begin model
begin compartments
  EC 3 100
  PM 2 1 EC
end compartments
begin molecule types
  L(r)
  R(l)
end molecule types
begin seed species
  @EC:L(r) 100
  @PM:R(l) 100
end seed species
begin reaction rules
  @EC:L(r) + @PM:R(l) -> @PM:L(r!1).R(l!1) 0.1
  0 -> @EC:L(r) 1
  L(r) -> @EC:L(r) 0.5
  BindLR: @EC:L(r) + @PM:R(l) <-> @PM:L(r!1).R(l!1) 0.2, 0.05
end reaction rules
end model
`);

    expect(model.reactionRules).toHaveLength(4);

    expect(model.reactionRules[0]).toMatchObject({
      name: '_R1',
      reactants: ['@EC:L(r)', '@PM:R(l)'],
      products: ['@PM:L(r!1).R(l!1)'],
      rate: '0.1',
    });

    expect(model.reactionRules[1]).toMatchObject({
      name: '_R2',
      reactants: [],
      products: ['@EC:L(r)'],
      rate: '1',
    });

    expect(model.reactionRules[2]).toMatchObject({
      name: '_R3',
      reactants: ['L(r)'],
      products: ['@EC:L(r)'],
      rate: '0.5',
    });

    expect(model.reactionRules[3]).toMatchObject({
      name: 'BindLR',
      reactants: ['@EC:L(r)', '@PM:R(l)'],
      products: ['@PM:L(r!1).R(l!1)'],
      isBidirectional: true,
    });
  });

  it('does not treat leading null synthesis token 0 as a rule name, while keeping numeric rule indices', () => {
    const model = parseBNGL(`
begin model
begin molecule types
  A()
  B()
end molecule types
begin reaction rules
  0 -> A() 1.0
  1 A() -> B() 0.5
  2 0 -> B() 0.2
end reaction rules
end model
`);

    expect(model.reactionRules).toHaveLength(3);
    expect(model.reactionRules[0]).toMatchObject({
      name: '_R1',
      reactants: [],
      products: ['A()'],
    });
    expect(model.reactionRules[1]).toMatchObject({
      name: '1',
      reactants: ['A()'],
      products: ['B()'],
    });
    expect(model.reactionRules[2]).toMatchObject({
      name: '2',
      reactants: [],
      products: ['B()'],
    });
  });
});
