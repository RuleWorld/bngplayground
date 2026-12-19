import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { parseBNGL, parseBNGLRegexDeprecated } from '../../services/parseBNGL';
import { resolveAutoMethod, getSimulationOptionsFromParsedModel } from '../../services/bngl/simulationOptions';

describe('parseBNGL Error Handling in Parameter Evaluation', () => {
  it('should fallback mathematically invalid constants like Infinity to 0', () => {
    const bngl = `
begin parameters
  k1 10
  invalid 1 / 0
end parameters
`;
    const model = parseBNGLRegexDeprecated(bngl);
    expect(model.parameters).toBeDefined();
    expect(model.parameters.k1).toBe(10);
    // mathematically invalid operations return 0 by SafeExpressionEvaluator
    expect(model.parameters.invalid).toBe(0);
  });

  it('should handle syntactically invalid expressions or variables appropriately', () => {
    const bngl = `
begin parameters
  k1 10
  bad_func missing_function(k1)
  bad_syntax (k1 *
end parameters
`;
    const model = parseBNGLRegexDeprecated(bngl);
    expect(model.parameters).toBeDefined();
    expect(model.parameters.k1).toBe(10);
    // syntax/variable missing errors return 0 by SafeExpressionEvaluator
    expect(model.parameters.bad_func).toBe(0);
    expect(model.parameters.bad_syntax).toBe(0);
  });
});

describe('parseBNGL wrapper options and error handling', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should call options.checkCancelled if provided', () => {
    const checkCancelled = vi.fn();
    parseBNGL('begin parameters\nend parameters', { checkCancelled });
    expect(checkCancelled).toHaveBeenCalled();
  });

  it('should set modelName if options.modelName is provided and model.name is not set', () => {
    const model = parseBNGL('begin parameters\n a 1\nend parameters', { modelName: 'MyCustomModel' });
    expect(model.name).toBe('MyCustomModel');
  });
});

describe('parseBNGLRegexDeprecated', () => {
  it('should parse basic parameters and reactions', () => {
    const code = `
begin parameters
  k1 1.0
  k2 2.0
end parameters
begin molecule types
  A()
  B()
end molecule types
begin species
  A() 100
end species
begin reaction rules
  A() -> B() k1
end reaction rules
    `;
    const model = parseBNGLRegexDeprecated(code);
    expect(model.parameters).toEqual({ k1: 1.0, k2: 2.0 });
    expect(model.species).toEqual([ { name: 'A()', initialConcentration: 100 } ]);
    expect(model.reactionRules.length).toBe(1);
    expect(model.reactionRules[0].reactants).toEqual(['A()']);
    expect(model.reactionRules[0].products).toEqual(['B()']);
    expect(model.reactionRules[0].rate).toBe('k1');
  });

  it('should call checkCancelled if provided', () => {
    const checkCancelled = vi.fn();
    parseBNGLRegexDeprecated('begin parameters\nend parameters\n', { checkCancelled });
    // checkCancelled is called per statement processing, so it should be called
    expect(checkCancelled).toHaveBeenCalled();
  });

  it('should handle debug flag', () => {
    const consoleSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
    parseBNGLRegexDeprecated('generate_network({max_iter=>10,overwrite=>1})', { debug: true });
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('parses staged protocols with continuations, suffixes, concentration resets, and fixed species', () => {
    const stagedCode = `
begin model
  begin parameters
    Ag_tot_1 100
    Ag_tot_0 0
    k_on 0.1
  end parameters
  begin molecule types
    Ag(DNP)
    R(a)
  end molecule types
  begin seed species
    $Ag(DNP) Ag_tot_1
    R(a) 50
  end seed species
  begin observables
    Molecules R_bound R(a!+)
  end observables
  begin reaction rules
    Ag(DNP) + R(a) -> Ag(DNP!1).R(a!1) k_on
  end reaction rules
end model

begin actions
  generate_network({overwrite=>1})
  setConcentration("Ag(DNP)","Ag_tot_1")
  simulate({suffix=>"p1_5",method=>"ode",\\
    t_end=>5,n_steps=>50})
  saveConcentrations()
  setConcentration("Ag(DNP)","Ag_tot_0")
  simulate({suffix=>"p2_5",method=>"ode",\\
    t_end=>5,n_steps=>50})
  resetConcentrations()
  setConcentration("Ag(DNP)","Ag_tot_0")
  simulate({suffix=>"p2_30",method=>"ode",\\
    t_end=>30,n_steps=>300})
  setConcentration("Ag(DNP)","Ag_tot_1")
  simulate({suffix=>"p3_30",method=>"ode",\\
    t_end=>5,n_steps=>50})
end actions
`;
    const model = parseBNGL(stagedCode);
    expect(model.species.find((s) => s.name === '$Ag(DNP)')?.isConstant).toBe(true);
    expect(model.simulationPhases?.map((p) => `${p.suffix}:${p.method}:${p.t_end}/${p.n_steps}`)).toEqual([
      'p1_5:ode:5/50',
      'p2_5:ode:5/50',
      'p2_30:ode:30/300',
      'p3_30:ode:5/50',
    ]);
    expect(model.concentrationChanges?.some((c) => c.mode === 'save')).toBe(true);
    expect(model.concentrationChanges?.some((c) => c.mode === 'reset')).toBe(true);
    expect(model.actions?.length).toBeGreaterThanOrEqual(11);
  });

  it('parses simulate_nf with arithmetic t_end expressions and ignores commented actions', () => {
    const nfCode = `
begin model
  begin parameters
    k 0.01
  end parameters
  begin molecule types
    A()
  end molecule types
  begin seed species
    A() 10
  end seed species
  begin observables
    Molecules nA A()
  end observables
  begin reaction rules
    A() -> 0 k
  end reaction rules
end model
# simulate_ode({t_end=>10,n_steps=>10});
simulate_nf({suffix=>nf,t_end=>30*3600,n_steps=>300});
#writeXML();
`;
    const model = parseBNGL(nfCode);
    expect(model.simulationPhases).toEqual([
      { method: 'nf', suffix: 'nf', t_end: 108000, n_steps: 300 },
    ]);
    expect(resolveAutoMethod(model, 'default')).toBe('nf');
    expect(getSimulationOptionsFromParsedModel(model, 'default')).toMatchObject({
      method: 'default',
      t_end: 108000,
      n_steps: 300,
    });
    expect(getSimulationOptionsFromParsedModel(model, 'nf')).toMatchObject({
      method: 'nf',
      t_end: 108000,
      n_steps: 300,
    });
  });
});
