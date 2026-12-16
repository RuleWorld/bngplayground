import type { BNGLModel, BNGLSpecies } from '../../types';
import type { ExpandedNetwork } from '../../interfaces/SimulationEngine';
import { inferReactionSBO, SBO } from './SBOAnnotations';
import { generateMIRIAMBlock, suggestMIRIAMAnnotations } from './MIRIAMAnnotation';
import { escapeXml } from '../../utils/xmlUtils';
import { infixToContentMathML } from '../../utils/infixToMathML';
import { countPatternMatches, getCompartment } from '../parity/PatternMatcher';

/**
 * Configuration options dictating SBML file generation behavior.
 */
export interface SBMLWriterOptions {
  modelName?: string;
  includeAnnotations?: boolean;
  includeSBO?: boolean;
}

/**
 * Service responsible for exporting a BioNetGen reaction network to SBML Level 3 Version 2 format.
 *
 * Supports optionally enriching the generated SBML XML with standard SBO (Systems Biology Ontology)
 * terms and MIRIAM annotations for better interoperability with other systems biology tools.
 */
export class SBMLWriter {
  /**
   * Generates an SBML XML string representing the model.
   *
   * If an `ExpandedNetwork` is provided, it outputs concrete species and reactions with mass-action kinetics.
   * If only the abstract `BNGLModel` is provided, it outputs skeleton reactions corresponding to the rules.
   *
   * @param model - The abstract BNGL model definition.
   * @param network - (Optional) The expanded reaction network.
   * @param options - Output formatting and annotation options.
   * @returns A valid SBML XML string.
   */
  static write(
    model: BNGLModel,
    network?: ExpandedNetwork,
    options: SBMLWriterOptions = {},
  ): string {
    const id = options.modelName || model.name || 'model';
    const sboAttr = (term: string) => options.includeSBO ? ` sboTerm="${term}"` : '';

    // Single namespace for all SBML SIds to guarantee uniqueness across compartments,
    // species, parameters, observables, and reactions.
    const usedIds = new Set<string>();
    const allocateId = (rawName: string, fallbackPrefix: string): string => {
      let base = this.toSBMLId(rawName);
      if (!base || /^_+$/.test(base)) {
        base = fallbackPrefix;
      }
      if (!usedIds.has(base)) {
        usedIds.add(base);
        return base;
      }
      let suffix = 2;
      while (usedIds.has(`${base}_${suffix}`)) {
        suffix++;
      }
      const unique = `${base}_${suffix}`;
      usedIds.add(unique);
      return unique;
    };

    // 1. Compartments
    const hasExplicitCompartments = (model.compartments?.length ?? 0) > 0;
    const compartmentIdMap = new Map<string, string>();
    const compartmentDefs: Array<{ id: string; name: string; size: number; spatialDimensions: number }> = [];
    for (const c of model.compartments || []) {
      const compId = allocateId(c.name, 'comp');
      compartmentIdMap.set(c.name, compId);
      compartmentDefs.push({
        id: compId,
        name: c.name,
        size: c.size !== undefined && c.size !== null ? c.size : 1,
        spatialDimensions: c.dimension ?? 3,
      });
    }
    const defaultCompartmentName = compartmentDefs[0]?.name || 'default';
    if (!compartmentIdMap.has(defaultCompartmentName)) {
      const defId = allocateId(defaultCompartmentName, 'default');
      compartmentIdMap.set(defaultCompartmentName, defId);
      compartmentDefs.push({ id: defId, name: defaultCompartmentName, size: 1, spatialDimensions: 3 });
    }

    // 2. Parameters (constant model parameters)
    const parameterIdMap = new Map<string, string>();
    const parameterEntries: string[] = [];
    for (const [name, val] of Object.entries(model.parameters || {})) {
      const paramId = allocateId(name, 'p');
      parameterIdMap.set(name, paramId);
      parameterEntries.push(
        `      <parameter id="${paramId}" name="${escapeXml(name)}" value="${val}" constant="true"${sboAttr('SBO:0000002')}/>`
      );
    }

    // 3. Species (allocate unique SId per distinct species name, preserve compartment,
    //    substance units / initialAmount for compartmentalized models, and boundaryCondition/constant for fixed species)
    const speciesList: BNGLSpecies[] = network ? network.species : model.species || [];
    const speciesIdMap = new Map<string, string>();
    const speciesXml = speciesList.map((s, idx) => {
      const name = s.name;
      const cleanId = allocateId(name, `s${idx}`);
      speciesIdMap.set(name, cleanId);

      // Resolve species compartment from explicit field or @comp: / @comp:: prefix
      const rawComp = s.compartment || getCompartment(name) || defaultCompartmentName;
      let compId = compartmentIdMap.get(rawComp);
      if (!compId) {
        compId = allocateId(rawComp, 'comp');
        compartmentIdMap.set(rawComp, compId);
        compartmentDefs.push({ id: compId, name: rawComp, size: 1, spatialDimensions: 3 });
      }

      const initVal = s.initialConcentration ?? 0;
      const isFixed = s.isConstant === true;
      const quantityAttr = hasExplicitCompartments
        ? `initialAmount="${initVal}" hasOnlySubstanceUnits="true"`
        : `initialConcentration="${initVal}" hasOnlySubstanceUnits="false"`;
      const boundaryAttr = isFixed
        ? 'boundaryCondition="true" constant="true"'
        : 'boundaryCondition="false" constant="false"';

      // Infer SBO based on name/context: defaulting to protein if not small chem
      const sbo = name.toUpperCase().includes('ATP') || name.toUpperCase().includes('CA') ? SBO.SIMPLE_CHEMICAL : SBO.PROTEIN;
      const annotations = options.includeAnnotations ? generateMIRIAMBlock(cleanId, suggestMIRIAMAnnotations(name)) : '';

      return `      <species id="${cleanId}" name="${escapeXml(name)}" compartment="${compId}" ${quantityAttr} ${boundaryAttr}${sboAttr(sbo)}>\n${annotations}\n      </species>`;
    }).join('\n');

    // 4. Observables -> non-constant SBML parameters + assignmentRules so any MathML
    //    referencing an observable symbol (e.g. `nA`) is closed and defined in SBML.
    const observableIdMap = new Map<string, string>();
    const assignmentRulesXml: string[] = [];
    for (const obs of model.observables || []) {
      const obsId = allocateId(obs.name, 'obs');
      observableIdMap.set(obs.name, obsId);
      parameterEntries.push(
        `      <parameter id="${obsId}" name="${escapeXml(obs.name)}" constant="false"${sboAttr('SBO:0000002')}/>`
      );

      const patterns = obs.pattern
        .split(/[,\s]+/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      const isSpeciesType = (obs.type ?? '').toLowerCase() === 'species';
      const terms: string[] = [];
      for (const sp of speciesList) {
        let coeff = 0;
        for (const pat of patterns) {
          const c = countPatternMatches(sp.name, pat);
          if (isSpeciesType) {
            if (c > 0) {
              coeff = 1;
              break;
            }
          } else {
            coeff += c;
          }
        }
        if (coeff > 0) {
          const spId = speciesIdMap.get(sp.name)!;
          terms.push(coeff === 1 ? spId : `${coeff} * ${spId}`);
        }
      }
      const obsExpr = terms.length > 0 ? terms.join(' + ') : '0';
      const obsMath = this.exprToMathML(obsExpr) ?? '<cn>0</cn>';
      assignmentRulesXml.push(
        `      <assignmentRule variable="${obsId}">\n        <math xmlns="http://www.w3.org/1998/Math/MathML">\n          ${obsMath}\n        </math>\n      </assignmentRule>`
      );
    }

    const compartmentsXml = compartmentDefs
      .map(c => `      <compartment id="${c.id}" name="${escapeXml(c.name)}" spatialDimensions="${c.spatialDimensions}" size="${c.size}" constant="true"${sboAttr('SBO:0000290')}/>`)
      .join('\n');

    const parametersXml = parameterEntries.join('\n');
    const symbolIdMap = new Map<string, string>([
      ...parameterIdMap.entries(),
      ...observableIdMap.entries(),
      ...compartmentIdMap.entries(),
    ]);

    const reactionsXml = this.generateReactions(model, network, options, speciesIdMap, symbolIdMap, allocateId);

    const rulesBlock = assignmentRulesXml.length > 0
      ? `\n    <listOfRules>\n${assignmentRulesXml.join('\n')}\n    </listOfRules>`
      : '';

    return `<?xml version="1.0" encoding="UTF-8"?>
<sbml xmlns="http://www.sbml.org/sbml/level3/version2/core" level="3" version="2">
  <model id="${this.toSBMLId(id)}" name="${escapeXml(id)}">
    <listOfCompartments>
${compartmentsXml}
    </listOfCompartments>
    <listOfSpecies>
${speciesXml}
    </listOfSpecies>
    <listOfParameters>
${parametersXml}
    </listOfParameters>${rulesBlock}
    <listOfReactions>
${reactionsXml}
    </listOfReactions>
  </model>
</sbml>`;
  }

  private static generateReactions(
    model: BNGLModel,
    network: ExpandedNetwork | undefined,
    options: SBMLWriterOptions,
    speciesIdMap: Map<string, string>,
    symbolIdMap: Map<string, string>,
    allocateId: (rawName: string, fallbackPrefix: string) => string,
  ): string {
    const sboAttr = (term: string) => options.includeSBO ? ` sboTerm="${term}"` : '';

    // Rewrite symbol identifiers in a rate expression to their allocated SBML SIds
    const rewriteSymbols = (expr: string): string => {
      let rewritten = expr;
      const entries = Array.from(symbolIdMap.entries()).sort((a, b) => b[0].length - a[0].length);
      for (const [orig, sbmlId] of entries) {
        if (orig === sbmlId || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(orig)) continue;
        rewritten = rewritten.replace(new RegExp(`\\b${orig.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), sbmlId);
      }
      return rewritten;
    };

    const resolveSpeciesId = (name: string): string => {
      const mapped = speciesIdMap.get(name);
      if (!mapped) {
        throw new Error(`SBMLWriter: reaction references unknown species "${name}"`);
      }
      return mapped;
    };

    // If we have an expanded network, use the reactions from it
    if (network) {
      return network.reactions.map((r, i) => {
        const id = allocateId(`R${i + 1}`, `R${i + 1}`);
        const sbo = SBO.MASS_ACTION; // Network level reactions are mass action

        const reactants = r.reactants
          .map(name => `          <speciesReference species="${resolveSpeciesId(name)}" stoichiometry="1" constant="true"/>`)
          .join('\n');
        const products = r.products
          .map(name => `          <speciesReference species="${resolveSpeciesId(name)}" stoichiometry="1" constant="true"/>`)
          .join('\n');

        const functional = r.isFunctionalRate === true
          && typeof r.rateExpression === 'string' && r.rateExpression.trim().length > 0;
        const rawRateToken = functional
          ? r.rateExpression!.trim()
          : (r.rate !== undefined && r.rate !== null && String(r.rate).trim().length > 0)
            ? String(r.rate).trim()
            : String(r.rateConstant ?? 0);
        const rateToken = rewriteSymbols(rawRateToken);
        const rNames = r.reactants.map(resolveSpeciesId);
        const fullFlux = [`(${rateToken})`, ...rNames].join(' * ');
        let mathBody = this.exprToMathML(fullFlux);
        if (mathBody === null) mathBody = `<cn>${String(r.rateConstant ?? 0)}</cn>`; // last resort: valid MathML

        return `      <reaction id="${id}" reversible="false" fast="false"${sboAttr(sbo)}>
        <listOfReactants>
${reactants}
        </listOfReactants>
        <listOfProducts>
${products}
        </listOfProducts>
        <kineticLaw>
          <math xmlns="http://www.w3.org/1998/Math/MathML">
            ${mathBody}
          </math>
        </kineticLaw>
      </reaction>`;
      }).join('\n');
    }

    // Otherwise, generate skeleton reactions from rules (simplified)
    return (model.reactionRules || []).map((r, i) => {
      const id = allocateId(r.name || `RR${i + 1}`, `RR${i + 1}`);
      const sbo = inferReactionSBO(r);
      return `      <reaction id="${id}" reversible="${r.isBidirectional}" fast="false"${sboAttr(sbo)}/>`;
    }).join('\n');
  }

  private static toSBMLId(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_').replace(/^([0-9])/, '_$1');
  }

  /** Content-MathML for an infix rate expression, or null if it cannot be parsed (never throws). */
  private static exprToMathML(expr: string): string | null {
    try {
      const body = infixToContentMathML(expr);
      return body && body.length > 0 ? body : null;
    } catch {
      return null;
    }
  }
}
