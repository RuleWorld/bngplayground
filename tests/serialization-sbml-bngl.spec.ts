import { describe, expect, it } from 'vitest';
import {
  parseBNGLStrict,
  writeBNGL,
  loadEvaluator,
  generateExpandedNetwork,
  simulate,
} from '@bngplayground/engine';
import { handleExportSbml } from '../packages/mcp-server/src/handlers/exportSbml';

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
    const compXml = (await handleExportSbml({ code: compartments, annotate: false })).structuredContent?.xml as string;
    expect(compXml).toMatch(/<species\b[^>]*name="@c::A\(\)"[^>]*compartment="c"[^>]*initialAmount="10"[^>]*hasOnlySubstanceUnits="true"/);
    expect(compXml).toMatch(/<species\b[^>]*name="@d::B\(\)"[^>]*compartment="d"[^>]*initialAmount="20"[^>]*hasOnlySubstanceUnits="true"/);

    const reservoir = build({
      seeds: '$A() 10',
      rule: 'A() -> B() k\n B() -> 0 k',
    });
    const resXml = (await handleExportSbml({ code: reservoir, annotate: false })).structuredContent?.xml as string;
    expect(resXml).toMatch(/<species\b[^>]*name="A\(\)"[^>]*boundaryCondition="true"[^>]*constant="true"/);
    expect(resXml).toMatch(/<species\b[^>]*name="B\(\)"[^>]*boundaryCondition="false"[^>]*constant="false"/);
  });

  it('SBML export allocates unique IDs for species that sanitize to the same base string', async () => {
    const aliases = build({
      mols: 'A(x~u)\n A_x(u)',
      seeds: 'A(x~u) 12\n A_x(u) 7',
      rule: 'A(x~u) -> A_x(u) k',
      obs: 'Molecules nA A(x~u)\n Molecules nB A_x(u)',
    });
    const xml = (await handleExportSbml({ code: aliases, annotate: false })).structuredContent?.xml as string;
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
    const xml = (await handleExportSbml({ code: feedback, annotate: false })).structuredContent?.xml as string;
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
    await loadEvaluator();

    // 1. Fixed species ($A)
    const fixedCode = build({ seeds: '$A() 10' });
    const fixedParsed = parseBNGLStrict(writeBNGL(parseBNGLStrict(fixedCode)));
    expect(fixedParsed.species[0].isConstant).toBe(true);
    expect(fixedParsed.species[0].initialConcentration).toBe(10);

    // 2. Decay rule (A() -> 0 k) and synthesis rule (0 -> A() k)
    const decayCode = build({ rule: 'A() -> 0 k\n 0 -> B() k' });
    const decayParsed = parseBNGLStrict(writeBNGL(parseBNGLStrict(decayCode)));
    expect(decayParsed.reactionRules).toHaveLength(2);
    expect(decayParsed.reactionRules[0].products).toEqual([]);
    expect(decayParsed.reactionRules[1].reactants).toEqual([]);

    // 3. Authored simulate action with includeActions: true
    const actionCode = build({ actions: 'simulate({method=>"ode",t_end=>1,n_steps=>5})' });
    const actionParsed = parseBNGLStrict(writeBNGL(parseBNGLStrict(actionCode), { includeActions: true }));
    expect(actionParsed.simulationPhases?.[0].method).toBe('ode');
    expect(actionParsed.simulationPhases?.[0].t_end).toBe(1);
    expect(actionParsed.simulationPhases?.[0].n_steps).toBe(5);

    // 4. Derived parameter expression (q = 2*k) remains live when k is edited
    const derivedCode = build({ params: 'k 1\n q 2*k', rule: 'A() -> B() q' });
    const writtenDerived = writeBNGL(parseBNGLStrict(derivedCode));
    const reparsedDerived = parseBNGLStrict(writtenDerived);
    expect(reparsedDerived.paramExpressions?.q).toBe('2*k');

    // Editing k from 1 to 3 in the written BNGL must change q from 2 to 6 and update simulation output
    const editedDerived = writtenDerived.replace(/^\s*k\s+1\s*$/m, '  k 3');
    const editedModel = await generateExpandedNetwork(parseBNGLStrict(editedDerived), () => {}, () => {});
    expect(editedModel.parameters.q).toBeCloseTo(6, 12);
    const simRes = await simulate(
      1,
      editedModel,
      { method: 'ode', t_end: 0.5, n_steps: 5 },
      { checkCancelled() {}, postMessage() {} }
    );
    expect(simRes.data.at(-1)!.nA).toBeCloseTo(10 * Math.exp(-3), 4);
  });
});
