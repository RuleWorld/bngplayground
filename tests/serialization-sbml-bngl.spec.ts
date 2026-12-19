import { describe, expect, it } from 'vitest';
import { parseBNGL } from '../services/parseBNGL';
import { writeBNGL } from '../services/bngl/BNGLWriter';
import { bnglToExportWithBng3, runFiniteActionsWithBng3 } from '../services/bng3Loader';

const build = ({
  params = 'k 1',
  mols = 'A()\n B()',
  extra = '',
  seeds = 'A() 10',
  obs = 'Molecules nA A()\n Molecules nB B()',
  rule = 'A() -> B() k',
  actions = '',
} = {}) =>
  [
    'begin model',
    'begin parameters',
    params,
    'end parameters',
    'begin molecule types',
    mols,
    'end molecule types',
    extra,
    'begin seed species',
    seeds,
    'end seed species',
    'begin observables',
    obs,
    'end observables',
    'begin reaction rules',
    rule,
    'end reaction rules',
    'end model',
    actions,
  ].join('\n');

function extractDefinedSbmlSymbols(xml: string): Set<string> {
  const ids = new Set<string>();
  const re = /<(?:compartment|species|parameter)\b[^>]*\bid="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    ids.add(m[1]);
  }
  return ids;
}

function extractMathCiSymbols(xml: string): string[] {
  const symbols: string[] = [];
  const re = /<ci>\s*([^<\s]+)\s*<\/ci>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    symbols.push(m[1]);
  }
  return symbols;
}

describe('SBML and BNGL serialization correctness (audit findings 16-19)', () => {
  it('SBML export preserves species compartments, initialAmount/substance units, and fixed boundary conditions', async () => {
    const compartments = build({
      extra: 'begin compartments\n c 3 2\n d 3 5\nend compartments',
      seeds: '@c:A() 10\n @d:B() 20',
      rule: '@c:A() -> @d:B() k',
      obs: 'Molecules nA @c:A()\n Molecules nB @d:B()',
    });
    const compXml = (await bnglToExportWithBng3({ bnglSource: compartments, format: 'sbml', options: { networks_export: true } })).text;
    expect(compXml).toMatch(/<species\b[^>]*name="A\(\)"[^>]*compartment="c"[^>]*initialAmount="10"[^>]*hasOnlySubstanceUnits="true"/);
    expect(compXml).toMatch(/<species\b[^>]*name="B\(\)"[^>]*compartment="d"[^>]*initialAmount="20"[^>]*hasOnlySubstanceUnits="true"/);

    const reservoir = build({
      seeds: '$A() 10',
      rule: 'A() -> B() k\n B() -> 0 k',
    });
    const resXml = (await bnglToExportWithBng3({ bnglSource: reservoir, format: 'sbml', options: { networks_export: true } })).text;
    expect(resXml).toMatch(/<species\b[^>]*name="A\(\)"[^>]*constant="true"/);
    expect(resXml).toMatch(/<species\b[^>]*name="A\(\)"[^>]*boundaryCondition="true"/);
    expect(resXml).toMatch(/<species\b[^>]*name="B\(\)"[^>]*constant="false"/);
    expect(resXml).toMatch(/<species\b[^>]*name="B\(\)"[^>]*boundaryCondition="false"/);
  });

  it('SBML export allocates unique IDs for species that sanitize to the same base string', async () => {
    const aliases = build({
      mols: 'A(x~u)\n A_x(u)',
      seeds: 'A(x~u) 12\n A_x(u) 7',
      rule: 'A(x~u) -> A_x(u) k',
      obs: 'Molecules nA A(x~u)\n Molecules nB A_x(u)',
    });
    const xml = (await bnglToExportWithBng3({ bnglSource: aliases, format: 'sbml', options: { networks_export: true } })).text;
    const speciesIdMatches = Array.from(xml.matchAll(/<species\b[^>]*\bid="([^"]+)"/g)).map((m) => m[1]);
    expect(speciesIdMatches).toHaveLength(2);
    expect(new Set(speciesIdMatches).size).toBe(2);

    const reactantMatch = xml.match(/<listOfReactants>[\s\S]*?<speciesReference\b[^>]*species="([^"]+)"/);
    const productMatch = xml.match(/<listOfProducts>[\s\S]*?<speciesReference\b[^>]*species="([^"]+)"/);
    expect(reactantMatch?.[1]).toBe(speciesIdMatches[0]);
    expect(productMatch?.[1]).toBe(speciesIdMatches[1]);
    expect(reactantMatch?.[1]).not.toBe(productMatch?.[1]);
  });

  it('SBML export defines observable symbols via assignment rules so all MathML <ci> references are closed', async () => {
    const feedback = build({
      mols: 'A()',
      seeds: 'A() 1',
      obs: 'Molecules nA A()',
      rule: '0 -> A() 110/(1+nA)\n A() -> 0 k',
    });
    const xml = (await bnglToExportWithBng3({ bnglSource: feedback, format: 'sbml', options: { networks_export: true } })).text;
    expect(xml).toMatch(/<parameter\b[^>]*id="nA"[^>]*constant="false"/);
    expect(xml).toMatch(/<assignmentRule\b[^>]*variable="nA"/);

    const defined = extractDefinedSbmlSymbols(xml);
    const referenced = extractMathCiSymbols(xml);
    expect(referenced).toContain('nA');
    for (const sym of referenced) {
      expect(defined.has(sym)).toBe(true);
    }
  });

  it('BNGLWriter round-trips fixed species, decay rules, authored actions, and derived parameter expressions', async () => {
    // 1. Fixed species ($A) preserved through parseBNGL -> writeBNGL -> BNG3 simulation
    const fixedCode = build({ seeds: '$A() 10' });
    const writtenFixed = writeBNGL({ ...parseBNGL(fixedCode), reactions: [] });
    expect(writtenFixed).toMatch(/\$A\(\)\s+10/);
    const fixedSim = await runFiniteActionsWithBng3({
      bnglSource: writtenFixed,
      mode: 'one_phase',
      phaseOptions: { method: 'ode', t_end: 1, n_steps: 4 },
    });
    for (const row of fixedSim.data) {
      expect(row.nA).toBeCloseTo(10, 8);
    }
    expect(fixedSim.data.at(-1)!.nB).toBeCloseTo(10, 4);

    // 2. Decay rule (A() -> 0 k) and synthesis rule (0 -> A() k)
    const decayCode = build({ rule: 'A() -> 0 k\n 0 -> B() k' });
    const decayParsed = parseBNGL(writeBNGL(parseBNGL(decayCode)));
    expect(decayParsed.reactionRules).toHaveLength(2);
    expect(decayParsed.reactionRules[0].products).toEqual([]);
    expect(decayParsed.reactionRules[1].reactants).toEqual([]);

    // 3. Authored simulate action with includeActions: true
    const actionModel = {
      ...parseBNGL(build()),
      reactions: [],
      actions: [{ type: 'simulate', args: { method: 'ode', t_end: 1, n_steps: 5 } }],
    };
    const writtenAction = writeBNGL(actionModel, { includeActions: true });
    expect(writtenAction).toContain('simulate({method=>"ode", t_end=>1, n_steps=>5})');
    const actionSim = await runFiniteActionsWithBng3({
      bnglSource: writtenAction,
      mode: 'authored',
    });
    expect(actionSim.data).toHaveLength(6);
    expect(actionSim.data.at(-1)!.time).toBeCloseTo(1, 12);

    // 4. Derived parameter expression (q = 2*k) remains live when k is edited
    const derivedCode = build({ params: 'k 1\n q 2*k', rule: 'A() -> B() q' });
    const writtenDerived = writeBNGL({
      ...parseBNGL(derivedCode),
      reactions: [],
      paramExpressions: { q: '2*k' },
    });
    expect(writtenDerived).toMatch(/^\s*q\s+2\*k\s*$/m);

    // Editing k from 1 to 3 in the written BNGL must change q from 2 to 6 and update simulation output
    const editedDerived = writtenDerived.replace(/^\s*k\s+1\s*$/m, '  k 3');
    const simRes = await runFiniteActionsWithBng3({
      bnglSource: editedDerived,
      mode: 'one_phase',
      phaseOptions: { method: 'ode', t_end: 0.5, n_steps: 5 },
    });
    expect(simRes.data.at(-1)!.nA).toBeCloseTo(10 * Math.exp(-3), 4);
  });
});
