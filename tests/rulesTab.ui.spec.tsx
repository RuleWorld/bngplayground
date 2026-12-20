// @vitest-environment jsdom
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { parseBNGL as parseBNGLStrict } from '../services/parseBNGL';
import { RulesTab } from '../components/tabs/RulesTab';

const STATE_CHANGE_MODEL = `begin model
begin parameters
k 1.0
end parameters

begin molecule types
A(site~u~p)
end molecule types

begin seed species
A(site~u) 1
end seed species

begin reaction rules
A(site~u) -> A(site~p) k
end reaction rules
end model`;

describe('RulesTab UI', () => {
  it('labels unchanged rule atoms as context', () => {
    const model = parseBNGLStrict(STATE_CHANGE_MODEL);

    render(<RulesTab model={model} results={null} selectedRuleId="_R1" />);

    expect(screen.getByText('Context', { exact: true })).toBeTruthy();
    expect(screen.queryByText('Modifies', { exact: true })).toBeNull();
  });

  it('inspects rules for fixed-species models containing $Ag(DNP) and @EC:$Lig(a)', () => {
    const fixedSpeciesModel = `begin model
begin parameters
  kf 0.1
end parameters
begin molecule types
  Ag(DNP)
  R(a)
end molecule types
begin seed species
  $Ag(DNP) 100
  @EC:$Ag(DNP) 50
  R(a) 25
end seed species
begin observables
  Molecules Bound R(a!+)
end observables
begin reaction rules
  Bind: Ag(DNP) + R(a) -> Ag(DNP!1).R(a!1) kf
end reaction rules
end model`;
    const model = parseBNGLStrict(fixedSpeciesModel);

    render(<RulesTab model={model} results={null} selectedRuleId="Bind" />);

    expect(screen.getByRole('heading', { name: 'Bind' })).toBeTruthy();
  });
});
