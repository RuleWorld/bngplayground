import { BNGLParser as CoreBNGLParser } from '../services/graph/core/BNGLParser.ts';
/**
 * ANTLR4 BNGL Visitor
 * 
 * Converts ANTLR4 parse tree to BNGLModel type.
 */
import { AbstractParseTreeVisitor } from 'antlr4ts/tree/AbstractParseTreeVisitor.js';

const getRuleIndex = (node: unknown): number | undefined => {
  if (!node || typeof node !== 'object') return undefined;
  const maybeRuleIndex = (node as { ruleIndex?: unknown }).ruleIndex;
  return typeof maybeRuleIndex === 'number' ? maybeRuleIndex : undefined;
};

const getBaseComponentName = (comp: string): string => {
  let len = comp.length;
  const tildeIdx = comp.indexOf('~');
  if (tildeIdx !== -1) {
    len = tildeIdx;
  }
  const bangIdx = comp.indexOf('!');
  if (bangIdx !== -1 && bangIdx < len) {
    len = bangIdx;
  }
  return comp.substring(0, len).trim();
};

const getBaseCompDef = (compDef: string): string => {
  const tildeIdx = compDef.indexOf('~');
  if (tildeIdx !== -1) {
    return compDef.substring(0, tildeIdx);
  }
  return compDef;
};

const buildWildcardComponent = (compDef: string): string => {
  const tildeIdx = compDef.indexOf('~');
  if (tildeIdx !== -1) {
    return compDef.substring(0, tildeIdx) + '~?!?__SYN__';
  }
  return compDef + '!?__SYN__';
};
import type { BNGParserVisitor } from './generated/BNGParserVisitor.ts';
import * as Parser from './generated/BNGParser.ts';
import type {
  BNGLModel,
  BNGLMoleculeType,
  BNGLSpecies,
  BNGLObservable,
  BNGLCompartment,
  BNGLFunction,
  ReactionRule,
  SimulationOptions,
  SimulationPhase,
  ConcentrationChange,
  ParameterChange,
  BNGLEnergyPattern,
  BNGLAction,
  BNGLPopulationMap,
  BNGLPopulationType
} from '../types';

const BNGL_VISITOR_DEBUG =
  typeof process !== 'undefined' && !!process?.env && process.env.BNGL_VISITOR_DEBUG === '1';
const visitorDebugLog = (...args: unknown[]): void => {
  if (!BNGL_VISITOR_DEBUG) return;
  console.log(...args);
};

/**
 * A parse-tree node (or token) whose text can be read without recursion.
 *
 * Terminals expose `text` as a plain property; rule contexts expose `children`.
 */
type TextBearingNode = {
  text: string;
  children?: readonly TextBearingNode[];
};

/**
 * Text of a parse-tree node, identical to antlr4ts's `RuleContext.text` but
 * computed with an explicit stack instead of by recursion.
 *
 * antlr4ts implements that getter as `builder += this.getChild(i).text`, i.e. one
 * JavaScript frame per parse-tree level. Reading the text of a deeply nested
 * `expression` therefore consumes stack proportional to the expression's nesting
 * depth: NYC and Phoenix each nest ~3 270 levels inside a single parameter
 * definition, which exhausts a browser worker's ~1 MB stack and surfaces as
 * `Maximum call stack size exceeded` while the visitor is building the model.
 *
 * The substitution is exact — same nodes, same order, same terminals — it only
 * replaces the call stack with a heap-allocated work list.
 */
export function nodeText(node: TextBearingNode | undefined | null): string {
  if (!node) return '';

  let out = '';
  const pending: TextBearingNode[] = [node];
  while (pending.length > 0) {
    const current = pending.pop()!;
    const children = current.children;
    if (children && children.length > 0) {
      for (let i = children.length - 1; i >= 0; i--) {
        pending.push(children[i]!);
      }
      continue;
    }
    // A terminal, or a rule context with no children: `RuleContext.text`
    // returns "" for the latter, and so does this read of its own `text`.
    out += current.text;
  }
  return out;
}

export class BNGLVisitor extends AbstractParseTreeVisitor<BNGLModel> implements BNGParserVisitor<unknown> {
  public hasCompartments: boolean = true;
  private moleculeTypesMap: Map<string, BNGLMoleculeType> = new Map();

  private getMoleculeType(name: string): BNGLMoleculeType | undefined {
    return this.moleculeTypesMap.get(name);
  }

  private parameters: Record<string, number> = {};
  private moleculeTypes: BNGLMoleculeType[] = [];
  private species: BNGLSpecies[] = [];
  private observables: BNGLObservable[] = [];
  private reactionRules: ReactionRule[] = [];
  private compartments: BNGLCompartment[] = [];
  private functions: BNGLFunction[] = [];
  private networkOptions: BNGLModel['networkOptions'] = {};
  private simulationOptions: Partial<SimulationOptions> = {};
  private paramExpressions: Record<string, string> = {};
  // Multi-phase simulation support
  private simulationPhases: SimulationPhase[] = [];
  private concentrationChanges: ConcentrationChange[] = [];
  private parameterChanges: ParameterChange[] = [];
  private actions: BNGLAction[] = [];
  private speciesExpressions: string[] = [];
  private energyPatterns: BNGLEnergyPattern[] = [];
  private populationMaps: BNGLPopulationMap[] = [];
  private populationTypes: BNGLPopulationType[] = [];

  protected defaultResult(): BNGLModel {
    return {
      parameters: this.parameters,
      moleculeTypes: this.moleculeTypes,
      species: this.species,
      observables: this.observables,
      reactions: [],
      reactionRules: this.reactionRules,
      compartments: this.compartments,
      functions: this.functions,
      networkOptions: this.networkOptions,
      simulationOptions: this.simulationOptions,
      simulationPhases: this.simulationPhases,
      concentrationChanges: this.concentrationChanges,
      parameterChanges: this.parameterChanges,
      actions: this.actions,
      paramExpressions: { ...this.paramExpressions },  // Export for setParameter recalculation
      energyPatterns: this.energyPatterns,
      populationMaps: this.populationMaps.length > 0 ? this.populationMaps : undefined,
      populationTypes: this.populationTypes.length > 0 ? this.populationTypes : undefined,
    };
  }

  // Visit the root program
  visitProg(ctx: Parser.ProgContext): BNGLModel {
    // `prog` is `LB* (header_block | action_command)* (model | program_block*)
    // (actions_block | wrapped_actions_block | protocol_block)* EOF`, so action
    // commands appear as direct children of `prog` as well as inside a block —
    // before and after the model. Visiting only `program_block()` silently
    // dropped the direct ones, which is how loose top-level
    // `generate_network(...)` / `simulate(...)` ended up with an empty
    // `model.actions`.
    for (const header of ctx.header_block()) {
      try {
        this.visit(header);
      } catch (e: unknown) {
        console.error('Error visiting header block:', (e as Error).message);
        throw e;
      }
    }

    for (const command of ctx.action_command()) {
      try {
        this.visit(command);
      } catch (e: unknown) {
        console.error('Error visiting action command:', (e as Error).message);
        throw e;
      }
    }

    // Everything else is a program_block: the model body, a wrapped actions
    // block, a protocol block, or a loose action command. visitProgram_block
    // routes each of those to its visitor, so visiting them in source order
    // covers the whole file.
    for (const block of ctx.program_block()) {
      try {
        this.visitProgram_block(block);
      } catch (e: unknown) {
        console.error('Error visiting program block:', (e as Error).message);
        console.error((e as Error).stack);
        throw e;
      }
    }

    for (const block of ctx.actions_block()) {
      try {
        this.visitActions_block(block);
      } catch (e: unknown) {
        console.error('Error visiting actions block:', (e as Error).message);
        throw e;
      }
    }

    for (const block of ctx.wrapped_actions_block()) {
      try {
        this.visitWrapped_actions_block(block);
      } catch (e: unknown) {
        console.error('Error visiting wrapped actions block:', (e as Error).message);
        throw e;
      }
    }

    for (const block of ctx.protocol_block()) {
      try {
        this.visit(block);
      } catch (e: unknown) {
        console.error('Error visiting protocol block:', (e as Error).message);
        throw e;
      }
    }

    // Resolve parameter expressions
    this.resolveParameters();

    // Re-evaluate species concentrations after parameters are resolved
    this.resolveSpeciesConcentrations();

    return this.defaultResult();
  }

  // Multi-pass parameter resolution
  private resolveParameters(): void {
    const maxPasses = 10;
    const resolvedParams: Record<string, number> = {};
    const paramMap = new Map<string, number>();

    for (let pass = 0; pass < maxPasses; pass++) {
      let allResolved = true;
      for (const [name, expr] of Object.entries(this.paramExpressions)) {
        if (name in resolvedParams) continue;

        // Evaluate using current resolved params
        const val = CoreBNGLParser.evaluateExpression(expr, paramMap);

        if (!isNaN(val)) {
          resolvedParams[name] = val;
          paramMap.set(name, val);
        } else {
          allResolved = false;
        }
      }
      if (allResolved) break;
    }

    // Assign resolved values to model
    Object.assign(this.parameters, resolvedParams);

    // PARITY FIX: Remove truly constant parameters from paramExpressions.
    // If a parameter doesn't depend on other parameters (evaluates with empty map),
    // it shouldn't be in paramExpressions because SimulationLoop.ts uses that list
    // to "revert" parameter changes back to their original BNGL definitions.
    // This ensures that setParameter("K", 200) works for parameters defined as constants (e.g. "K 0.1").
    for (const [name, expr] of Object.entries(this.paramExpressions)) {
      try {
        if (!isNaN(CoreBNGLParser.evaluateExpression(expr, new Map()))) {
          delete this.paramExpressions[name];
        }
      } catch {
        // If it fails with empty map, it's likely dependent or complex; keep it.
      }
    }

    // Ensure all params have at least a default value (e.g. 0) if resolution failed
    const unresolved = Object.keys(this.paramExpressions).filter(name => !(name in this.parameters));
    if (unresolved.length > 0) {
      console.warn(`[BNGLVisitor] Failed to resolve ${unresolved.length} parameters: ${unresolved.join(', ')}. Using default value 0 for these.`);
      for (const name of unresolved) {
        this.parameters[name] = 0;
      }
    } else {
      // console.log(`[BNGLVisitor] All ${Object.keys(this.paramExpressions).length} parameters resolved successfully.`);
    }
  }

  private resolveSpeciesConcentrations(): void {
    const paramMap = new Map(Object.entries(this.parameters));
    const funcMap = new Map<string, { args: string[]; expr: string }>();
    for (const f of this.functions) {
      funcMap.set(f.name, { args: f.args, expr: f.expression });
    }

    for (let i = 0; i < this.species.length; i++) {
      const expr = this.speciesExpressions[i];
      if (expr) {
        const val = CoreBNGLParser.evaluateExpression(expr, paramMap, undefined, funcMap);
        if (!isNaN(val)) {
          this.species[i].initialConcentration = val;
        }
      }
    }
  }

  // Route program_block to specific block visitors
  visitProgram_block(ctx: Parser.Program_blockContext): void {
    const paramsBlock = ctx.parameters_block();
    if (paramsBlock) { this.visitParameters_block(paramsBlock); return; }

    const molTypesBlock = ctx.molecule_types_block();
    if (molTypesBlock) { this.visitMolecule_types_block(molTypesBlock); return; }

    const seedBlock = ctx.seed_species_block();
    if (seedBlock) { this.visitSeed_species_block(seedBlock); return; }

    const obsBlock = ctx.observables_block();
    if (obsBlock) { this.visitObservables_block(obsBlock); return; }

    const rulesBlock = ctx.reaction_rules_block();
    if (rulesBlock) { this.visitReaction_rules_block(rulesBlock); return; }

    const funcsBlock = ctx.functions_block();
    if (funcsBlock) { this.visitFunctions_block(funcsBlock); return; }

    const compBlock = ctx.compartments_block();
    if (compBlock) { this.visitCompartments_block(compBlock); return; }

    // Actions blocks (BEGIN ACTIONS ... END ACTIONS)
    const wrappedActionsBlock = ctx.wrapped_actions_block();
    if (wrappedActionsBlock) {
      this.visitWrapped_actions_block(wrappedActionsBlock);
      return;
    }

    const beginActionsBlock = ctx.begin_actions_block();
    if (beginActionsBlock) {
      this.visitBegin_actions_block(beginActionsBlock);
      return;
    }

    // energy_patterns_block and population_maps_block
    const energyPatternsBlock = ctx.energy_patterns_block();
    if (energyPatternsBlock) {
      this.visitEnergy_patterns_block(energyPatternsBlock);
      return;
    }

    const popMapsBlock = ctx.population_maps_block();
    if (popMapsBlock) {
      this.visitPopulation_maps_block(popMapsBlock);
      return;
    }

    const popTypesBlock = ctx.population_types_block();
    if (popTypesBlock) {
      this.visitPopulation_types_block(popTypesBlock);
      return;
    }

    // Loose action commands between blocks (BNG2 parity)
    const actionCmd = ctx.action_command();
    if (actionCmd) {
      this.visit(actionCmd);
      return;
    }
  }

  private splitTopLevelCommaList(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let current = '';

    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);

      if (ch === ',' && depth === 0) {
        parts.push(current.trim());
        current = '';
        continue;
      }
      current += ch;
    }

    if (current.trim()) parts.push(current.trim());
    return parts;
  }

  // Parameters block
  visitParameters_block(ctx: Parser.Parameters_blockContext): void {
    for (const paramDef of ctx.parameter_def()) {
      this.visitParameter_def(paramDef);
    }
    // Resolve immediately so subsequent blocks (seed species) can use them
    this.resolveParameters();
  }

  // Actions block visitors
  visitActions_block(ctx: Parser.Actions_blockContext): void {
    for (const cmd of ctx.action_command()) {
      this.visit(cmd);
    }
  }

  visitWrapped_actions_block(ctx: Parser.Wrapped_actions_blockContext): void {
    for (const cmd of ctx.action_command()) {
      this.visit(cmd);
    }
  }

  visitBegin_actions_block(ctx: Parser.Begin_actions_blockContext): void {
    for (const cmd of ctx.action_command()) {
      this.visit(cmd);
    }
  }

  // Parameter definition
  visitParameter_def(ctx: Parser.Parameter_defContext): void {
    try {
      // parameter_def uses param_name rules: (param_name COLON)? param_name BECOMES? expression?
      const paramNames = ctx.param_name();
      if (!paramNames || paramNames.length === 0) return;

      // The actual parameter name is the last param_name (first one is optional label)
      const nameCtx = paramNames[paramNames.length > 1 && ctx.COLON() ? 1 : 0];
      const name = nameCtx?.text || '';

      const value = ctx.expression() ? ctx.expression()?.text : undefined;

      if (!name || !value) return;

      // PyBNF / BNG2 __FREE parameter convention:
      // A declaration like "sigma sigma__FREE" means:
      //   - "sigma"       = initial value expression (parsed by grammar as param_name)
      //   - "sigma__FREE" = the actual free parameter name used by PyBNF / adaptive MCMC
      // Without this fix, sigma is registered as the parameter and sigma__FREE becomes
      // an unresolvable expression, causing "Unknown identifier: sigma__FREE" errors.
      if (/^[A-Za-z_][A-Za-z0-9_]*__FREE_*$/.test(value)) {
        // PyBNF / BNG2 __FREE parameter convention:
        // A declaration like "t0 t0__FREE" means:
        //   - "t0"           = the parameter being defined
        //   - "t0__FREE"      = the value expression (which is just an identifier here)
        // If the value expression is a __FREE identifier, we should ensure that:
        // 1. "t0" depends on "t0__FREE" (normal behavior)
        // 2. "t0__FREE" is implicitly defined as a default value (e.g. 0) to avoid "Unknown identifier" errors.

        // Register the parameter as depending on the __FREE identifier
        this.paramExpressions[name] = value;
        this.parameters[name] = 0;

        // Ensure the __FREE identifier itself is defined as a constant (defaulting to 0)
        // if it’s not already defined elsewhere in the model.
        if (!(value in this.parameters) && !this.paramExpressions[value]) {
          this.parameters[value] = 0;
          // By NOT adding it to paramExpressions, it remains a constant 0.
        }
        return;
      }

      // Scan expression for __FREE identifiers used inside compound expressions
      // (e.g., "koff__FREE*T", "kp_Syk__FREE*T/(NA*Vcyt)").
      // Register any missing __FREE params with default 0 so the expression
      // evaluator can resolve them. Actual values come from setParameter actions
      // at runtime (PyBNF / BNG2 fitting convention).
      const freeParamRegex = /\b([A-Za-z_][A-Za-z0-9_]*__FREE_*)\b/g;
      let freeMatch: RegExpExecArray | null;
      while ((freeMatch = freeParamRegex.exec(value)) !== null) {
        const freeParam = freeMatch[1];
        if (!(freeParam in this.parameters) && !this.paramExpressions[freeParam]) {
          this.parameters[freeParam] = 0;
        }
      }

      // Store raw expression for resolution
      this.paramExpressions[name] = value;
      // Initialize with 0
      this.parameters[name] = 0;

    } catch (e: unknown) {
      console.error('Error in visitParameter_def:', (e as Error).message);
    }
  }

  // Molecule types block
  visitMolecule_types_block(ctx: Parser.Molecule_types_blockContext): void {
    for (const molTypeDef of ctx.molecule_type_def()) {
      this.visitMolecule_type_def(molTypeDef);
    }
  }

  visitMolecule_type_def(ctx: Parser.Molecule_type_defContext): void {
    const molDef = ctx.molecule_def();
    if (!molDef) return;

    const nameNode = molDef.STRING() || ("keyword_as_mol_name" in molDef && typeof (molDef as unknown as Record<string, unknown>).keyword_as_mol_name === "function" ? (molDef as unknown as {keyword_as_mol_name: () => import("antlr4ts").ParserRuleContext}).keyword_as_mol_name() : undefined);
    if (!nameNode) return;
    const name = nameNode.text;
    const components: string[] = [];

    const compListCtx = molDef.component_def_list();
    if (compListCtx) {
      for (const compDef of compListCtx.component_def()) {
        const compNameNode = compDef.STRING() || compDef.INT() || compDef.keyword_as_component_name();
        if (!compNameNode) continue;
        const compName = compNameNode.text;
        const stateList = compDef.state_list();
        if (stateList) {
          // state_list now uses state_name rules: state_name (TILDE state_name)*
          // state_name can be STRING | INT STRING?
          const stateNames = stateList.state_name();
          const states = stateNames.map(sn => sn.text);
          components.push(`${compName}~${states.join('~')}`);
        } else {
          components.push(compName);
        }
      }
    }

    const mt = { name, components };
    this.moleculeTypes.push(mt);
    this.moleculeTypesMap.set(name, mt);
  }

  // Seed species block
  visitSeed_species_block(ctx: Parser.Seed_species_blockContext): void {
    const seenLines = new Set<number>();
    for (const speciesDef of ctx.seed_species_def()) {
      const line = "start" in speciesDef && (speciesDef as unknown as {start?: {line?: number}}).start ? (speciesDef as unknown as {start?: {line?: number}}).start?.line : undefined;
      if (typeof line === 'number') {
        if (seenLines.has(line)) {
          continue;
        }
        seenLines.add(line);
      }
      this.visitSeed_species_def(speciesDef);
    }
  }

  visitSeed_species_def(ctx: Parser.Seed_species_defContext): void {
    const speciesDefCtx = ctx.species_def();
    if (!speciesDefCtx) return;

    let name = this.getSpeciesString(speciesDefCtx, { completeMissingComponents: false });
    let isConstant = false;

    // Check all children for $ prefix (constant/source species)
    if (ctx.children) {
      for (const child of ctx.children) {
        if (nodeText(child) === '$') {
          isConstant = true;
          break;
        }
      }
    }

    // Handle compartment prefix (AT STRING COLON)
    if (ctx.AT()) {
      let foundAt = false;
      if (!ctx.children) return;
      for (let i = 0; i < ctx.children.length; i++) {
        const child = ctx.children?.[i];
        if (nodeText(child) === '@') {
          foundAt = true;
          continue;
        }
        if (foundAt) {
          if (child.payload) {
            const tokenText = nodeText(child);
            if (tokenText && tokenText !== ':' && tokenText !== '$') {
              name = `@${tokenText}:${name}`;
              break;
            }
          }
        }
      }
    }

    const exprCtx = ctx.expression();
    const concentration = exprCtx ? this.evaluateExpression(exprCtx) : 0;

    this.species.push({
      name,
      initialConcentration: concentration,
      isConstant,
      initialExpression: exprCtx ? nodeText(exprCtx) : '0',
      line: ctx.start?.line,
      column: ctx.start?.charPositionInLine
    });
    this.speciesExpressions.push(exprCtx ? nodeText(exprCtx) : '0');
  }

  // Observables block
  visitObservables_block(ctx: Parser.Observables_blockContext): void {
    for (const obsDef of ctx.observable_def()) {
      this.visitObservable_def(obsDef);
    }
  }

  visitObservable_def(ctx: Parser.Observable_defContext): void {
    const typeCtx = ctx.observable_type();
    const strings = ctx.STRING();
    const patternListCtx = ctx.observable_pattern_list();

    if (!typeCtx || strings.length === 0 || !patternListCtx) return;

    // Check for MOLECULES or SPECIES tokens first, then fall back to STRING
    // Use lowercase to match BNGLModel interface and simulation expectations
    let type: 'molecules' | 'species' | 'counter' | string = 'molecules';
    if (typeCtx.SPECIES()) {
      type = 'species';
    } else if (typeCtx.MOLECULES()) {
      type = 'molecules';
    } else if (("COUNTER" in typeCtx && typeof (typeCtx as unknown as Record<string, unknown>).COUNTER === "function" && (typeCtx as unknown as {COUNTER: () => unknown}).COUNTER())) {
      type = 'counter';
    } else if (typeCtx.STRING()) {
      const text = typeCtx.STRING()?.text.toLowerCase();
      if (text === 'species' || text === 'molecules' || text === 'counter') {
        type = text;
      }
    }

    // Get observable name - skip label if present
    const name = ctx.COLON() && strings.length >= 2 ? strings[1].text : strings[0].text;

    // Get patterns - observable_pattern wraps species_def
    const patterns = patternListCtx.observable_pattern().map(op => {
      const speciesDef = op.species_def();
      if (speciesDef) {
        return this.getSpeciesString(speciesDef, { completeMissingComponents: false });
      }
      // For stoichiometry comparisons like R==1, just return the text
      return op.text;
    }).map((p) => p?.trim() ?? '').filter((p) => p.length > 0 && p !== ',');

    // Check for count filter (>N syntax) in the first pattern (NFsim limitation: typically per-species observable)
    let countFilter: number | undefined;
    let countRelation: string | undefined;

    if (patternListCtx.observable_pattern().length > 0) {
      const firstOp = patternListCtx.observable_pattern()[0];
      const intToken = firstOp.INT();

      if (intToken) {
        const token = Array.isArray(intToken) ? intToken[0] : intToken;
        countFilter = parseInt(token.text);

        if (firstOp.GT()) countRelation = '>';
        else if (firstOp.GTE()) countRelation = '>=';
        else if (firstOp.LT()) countRelation = '<';
        else if (firstOp.LTE()) countRelation = '<=';
        else if (firstOp.EQUALS()) countRelation = '==';
      }
    }

    this.observables.push({ type, name, pattern: patterns.join(', '), countFilter, countRelation });
  }

  // Reaction rules block
  visitReaction_rules_block(ctx: Parser.Reaction_rules_blockContext): void {
    if (!ctx) return;
    try {
      const rules = ctx.reaction_rule_def();
      if (!rules) return;
      for (const ruleDef of rules) {
        if (ruleDef) this.visitReaction_rule_def(ruleDef);
      }
    } catch (e: unknown) {
      console.error('Error in visitReaction_rules_block:', (e as Error).message);
      throw e;
    }
  }

  // Reaction rule definition
  visitReaction_rule_def(ctx: Parser.Reaction_rule_defContext): void {
    const labelCtx = ctx.label_def();
    const reactantCtx = ctx.reactant_patterns();
    const productCtx = ctx.product_patterns();
    const reactionSignCtx = ctx.reaction_sign();
    const rateLawCtx = ctx.rate_law();


    if (!reactantCtx || !productCtx || !reactionSignCtx || !rateLawCtx) return;

    // label_def can have STRING or INT, handle both single nodes and arrays
    const labelStr = labelCtx?.STRING();
    const labelInt = labelCtx?.INT();
    const strNode = Array.isArray(labelStr) ? labelStr[0] : labelStr;
    const intNode = Array.isArray(labelInt) ? labelInt[0] : labelInt;
    const name = labelCtx ? (strNode?.text || intNode?.text) : undefined;

    // Get reactants - collect all species and skip '0'
    const reactantSpecies = reactantCtx.species_def();

    // Original logic: "0 -> Product" meant reactants = []
    // New logic: collect all species. If only '0' is present, results in [] anyway.
    // completeMissingComponents: true adds any absent components as synthetic `!?` wildcards.
    // Components added this way are flagged syntheticWildcard=true in buildWildcardComponent so
    // that matchRespectsProductImpliedFreeConstraints can distinguish them from explicitly-written
    // !? wildcards (e.g. CD40(l!?) in cd40-signaling). Synthetic wildcards are treated as absent
    // in the product-implied-free filter (GPCR fix), while explicit !? wildcards are carry-through.
    const reactants: string[] = reactantSpecies.map(sd => this.getSpeciesString(sd, { completeMissingComponents: true }));
    const literalReactants: string[] = reactantSpecies.map(sd => this.getSpeciesString(sd, { completeMissingComponents: false }));

    // Get products - collect all species and skip '0'
    const productSpecies = productCtx.species_def();

    // Mixed products like "A + 0" should result in ["A"]
    const products: string[] = productSpecies.map(sd => this.getSpeciesString(sd, { completeMissingComponents: true }));
    const literalProducts: string[] = productSpecies.map(sd => this.getSpeciesString(sd, { completeMissingComponents: false }));

    // Get rate(s)
    const rateExpressions = rateLawCtx.expression();
    const isBidirectional = !!reactionSignCtx.BI_REACTION_SIGN();

    // Enforce BNGL arrow/rate consistency:
    // - Unidirectional rules (-> or <-) must provide exactly one rate.
    // - Bidirectional rules (<->) can provide one (forward only) or two (forward, reverse) rates.
    if (!isBidirectional && rateExpressions.length !== 1) {
      const line = ctx.start?.line ?? 0;
      throw new Error(
        `Line ${line}: Unidirectional reaction rules must define exactly one rate constant, but found ${rateExpressions.length}. Use "<->" for reversible rules.`
      );
    }
    if (isBidirectional && (rateExpressions.length < 1 || rateExpressions.length > 2)) {
      const line = ctx.start?.line ?? 0;
      throw new Error(
        `Line ${line}: Bidirectional reaction rules must define one or two rate constants, but found ${rateExpressions.length}.`
      );
    }

    const rate = rateExpressions.length > 0 ? this.getExpressionText(rateExpressions[0]) : '0';
    const reverseRate = rateExpressions.length > 1 ? this.getExpressionText(rateExpressions[1]) : undefined;

    let isArrhenius = false;
    let arrheniusPhi: string | undefined;
    let arrheniusEact: string | undefined;
    let arrheniusA: string | undefined;

    let isReverseArrhenius = false;
    let reverseArrheniusPhi: string | undefined;
    let reverseArrheniusEact: string | undefined;
    let reverseArrheniusA: string | undefined;

    if (rateExpressions.length > 0) {
      if (rate.toLowerCase().startsWith('arrhenius(')) {
        isArrhenius = true;
        const openParen = rate.indexOf('(');
        const closeParen = rate.lastIndexOf(')');
        if (openParen !== -1 && closeParen !== -1) {
          const argStr = rate.substring(openParen + 1, closeParen);
          const args = this.splitTopLevelCommaList(argStr);
          if (args.length === 1) {
            arrheniusPhi = "0.5";
            arrheniusEact = args[0].trim();
          } else if (args.length === 2) {
            arrheniusPhi = args[0].trim();    // phi is FIRST argument
            arrheniusEact = args[1].trim();   // Ea is SECOND argument
          } else if (args.length >= 3) {
            arrheniusPhi = args[0].trim();
            arrheniusEact = args[1].trim();
            arrheniusA = args[2].trim();
          }
        }
      }
    }

    if (rateExpressions.length > 1 && reverseRate) {
      if (reverseRate.toLowerCase().startsWith('arrhenius(')) {
        isReverseArrhenius = true;
        const openParen = reverseRate.indexOf('(');
        const closeParen = reverseRate.lastIndexOf(')');
        if (openParen !== -1 && closeParen !== -1) {
          const argStr = reverseRate.substring(openParen + 1, closeParen);
          const args = this.splitTopLevelCommaList(argStr);
          if (args.length === 1) {
            reverseArrheniusPhi = "0.5";
            reverseArrheniusEact = args[0].trim();
          } else if (args.length === 2) {
            reverseArrheniusPhi = args[0].trim();    // phi is FIRST argument
            reverseArrheniusEact = args[1].trim();   // Ea is SECOND argument
          } else if (args.length >= 3) {
            reverseArrheniusPhi = args[0].trim();
            reverseArrheniusEact = args[1].trim();
            reverseArrheniusA = args[2].trim();
          }
        }
      }
    }

    // Check modifiers (can be prefix or suffix, so we get an array)
    let deleteMolecules = false;
    let moveConnected = false;
    let matchOnce = false;
    let totalRate = false;
    const constraints: string[] = [];

    // rule_modifiers() returns an array in the new grammar
    const modifiersList = ctx.rule_modifiers();

    const processModifiers = (modifiersCtx: Parser.Rule_modifiersContext) => {
      if (modifiersCtx.DELETEMOLECULES()) {
        deleteMolecules = true;
      }
      if (modifiersCtx.MOVECONNECTED()) {
        moveConnected = true;
      }
      if (modifiersCtx.MATCHONCE()) {
        matchOnce = true;
      }
      if (modifiersCtx.TOTALRATE()) {
        totalRate = true;
      }

      const getPatternListStr = (pl?: Parser.Pattern_listContext) => {
        return pl ? pl.species_def().map(sd => this.getSpeciesString(sd, { completeMissingComponents: false })).join(',') : '';
      };

      if (modifiersCtx.INCLUDE_REACTANTS()) {
        const idx = modifiersCtx.INT()?.text;
        const patterns = getPatternListStr(modifiersCtx.pattern_list());
        constraints.push(`include_reactants(${idx},${patterns})`);
      }
      if (modifiersCtx.EXCLUDE_REACTANTS()) {
        const idx = modifiersCtx.INT()?.text;
        const patterns = getPatternListStr(modifiersCtx.pattern_list());
        constraints.push(`exclude_reactants(${idx},${patterns})`);
      }
      if (modifiersCtx.INCLUDE_PRODUCTS()) {
        const idx = modifiersCtx.INT()?.text;
        const patterns = getPatternListStr(modifiersCtx.pattern_list());
        constraints.push(`include_products(${idx},${patterns})`);
      }
      if (modifiersCtx.EXCLUDE_PRODUCTS()) {
        const idx = modifiersCtx.INT()?.text;
        const patterns = getPatternListStr(modifiersCtx.pattern_list());
        constraints.push(`exclude_products(${idx},${patterns})`);
      }
    };

    if (modifiersList && modifiersList.length > 0) {
      modifiersList.forEach(m => processModifiers(m));
    }

    // BNG2 parity: TotalRate is incompatible with typed non-elementary rate laws.
    // Reference: bionetgen/bng2/Perl2/RateLaw.pm (newRateLaw).
    const detectTypedRateLaw = (expr?: string): 'Sat' | 'MM' | 'Hill' | 'Arrhenius' | null => {
      if (!expr) return null;
      const trimmed = expr.trim();
      if (/^Sat\s*\(/i.test(trimmed)) return 'Sat';
      if (/^MM\s*\(/i.test(trimmed)) return 'MM';
      if (/^Hill\s*\(/i.test(trimmed)) return 'Hill';
      if (/^Arrhenius\s*\(/i.test(trimmed)) return 'Arrhenius';
      return null;
    };
    if (totalRate) {
      const forwardType = detectTypedRateLaw(rate);
      if (forwardType) {
        throw new Error(`TotalRate keyword is not compatible with ${forwardType} type RateLaw.`);
      }
      const reverseType = detectTypedRateLaw(reverseRate);
      if (reverseType) {
        throw new Error(`TotalRate keyword is not compatible with ${reverseType} type RateLaw.`);
      }
    }

    this.reactionRules.push({
      name: name || `_R${this.reactionRules.length + 1}`,
      reactants,
      products,
      literalReactants,
      literalProducts,
      rate,
      rateExpression: rate, // Always preserve the rate expression string
      reactionString: nodeText(reactantCtx) + (isBidirectional ? ' <-> ' : ' -> ') + nodeText(productCtx),
      reverseRate,
      isBidirectional,
      deleteMolecules,
      moveConnected,
      matchOnce,
      constraints,
      totalRate,
      isArrhenius,
      arrheniusPhi,
      arrheniusEact,
      arrheniusA,
      isReverseArrhenius,
      reverseArrheniusPhi,
      reverseArrheniusEact,
      reverseArrheniusA,
      line: ctx.start?.line,
      column: ctx.start?.charPositionInLine,
    });
  }

  // Functions block
  visitFunctions_block(ctx: Parser.Functions_blockContext): void {
    for (const funcDef of ctx.function_def()) {
      this.visitFunction_def(funcDef);
    }
  }

  visitFunction_def(ctx: Parser.Function_defContext): void {
    const strings = ctx.STRING();
    if (strings.length === 0) return;

    // Get function name (skip label if present)
    const name = ctx.COLON() && strings.length >= 2 ? strings[1].text : strings[0].text;

    // Get arguments
    const args: string[] = [];
    const paramListCtx = ctx.param_list();
    if (paramListCtx) {
      for (const s of paramListCtx.STRING()) {
        args.push(s.text);
      }
    }

    // Get expression
    const exprCtx = ctx.expression();
    const expression = exprCtx ? this.getExpressionText(exprCtx) : '';

    this.functions.push({ name, args, expression });
  }

  // Compartments block
  visitCompartments_block(ctx: Parser.Compartments_blockContext): void {
    for (const compDef of ctx.compartment_def()) {
      this.visitCompartment_def(compDef);
    }
  }

  visitCompartment_def(ctx: Parser.Compartment_defContext): void {
    const strings = ctx.STRING();
    if (strings.length === 0) return;

    const name = ctx.COLON() && strings.length >= 2 ? strings[1].text : strings[0].text;
    const dimension = ctx.INT() ? parseInt(ctx.INT()?.text) : 3;

    const exprCtx = ctx.expression();
    const size = exprCtx ? this.evaluateExpression(exprCtx) : 1;


    // Parent is the last STRING if there are multiple
    const parent = strings.length >= (ctx.COLON() ? 3 : 2)
      ? strings[strings.length - 1].text
      : undefined;

    this.compartments.push({ name, dimension, size, parent });
    console.log(`[BNGLVisitor] Compartment parsed: ${name} (dim: ${dimension}, parent: ${parent})`);
  }

  // Energy patterns block
  visitEnergy_patterns_block(ctx: Parser.Energy_patterns_blockContext): void {
    for (const def of ctx.energy_pattern_def()) {
      this.visitEnergy_pattern_def(def);
    }
  }

  visitEnergy_pattern_def(ctx: Parser.Energy_pattern_defContext): void {
    const speciesDef = ctx.species_def();
    const expr = ctx.expression();
    if (!speciesDef || !expr) return;

    const pattern = this.getSpeciesString(speciesDef, { completeMissingComponents: false });
    const expression = expr.text;

    // Optional label
    const labelNode = ctx.STRING();
    const label = (ctx.COLON() && labelNode) ? labelNode.text : undefined;

    // Initial value evaluation
    const value = this.evaluateExpression(expr);

    this.energyPatterns.push({
      name: label,
      pattern,
      expression,
      value
    });
  }


  // Population maps block
  visitPopulation_maps_block(ctx: Parser.Population_maps_blockContext): void {
    for (const mapDef of ctx.population_map_def()) {
      this.visitPopulation_map_def(mapDef);
    }
  }

  visitPopulation_map_def(ctx: Parser.Population_map_defContext): void {
    const speciesDef = ctx.species_def();
    if (!speciesDef) return;

    const pattern = this.getSpeciesString(speciesDef, { completeMissingComponents: false });

    // After "->" arrow: STRING LPAREN param_list? RPAREN
    const strings = ctx.STRING();
    let populationName = 'P0000';
    let lumpingRate = '0';

    if (ctx.COLON() && strings.length >= 2) {
      populationName = strings[1].text;
    } else if (strings.length >= 1) {
      populationName = strings[0].text;
    }

    const paramListCtx = ctx.param_list();
    if (paramListCtx) {
      const paramStrings = paramListCtx.STRING();
      if (paramStrings.length > 0) {
        lumpingRate = paramStrings[0].text;
      }
    }

    this.populationMaps.push({
      pattern,
      populationName,
      lumpingRate
    });
  }

  visitPopulation_types_block(ctx: Parser.Population_types_blockContext): void {
    for (const typeDef of ctx.population_type_def()) {
      this.visitPopulation_type_def(typeDef);
    }
  }

  visitPopulation_type_def(ctx: Parser.Population_type_defContext): void {
    const molDef = ctx.molecule_def();
    if (!molDef) return;

    const nameNode = molDef.STRING() || ("keyword_as_mol_name" in molDef && typeof (molDef as unknown as Record<string, unknown>).keyword_as_mol_name === "function" ? (molDef as unknown as {keyword_as_mol_name: () => import("antlr4ts").ParserRuleContext}).keyword_as_mol_name() : undefined);
    if (!nameNode) return;
    const name = nameNode.text;
    const components: string[] = [];

    const compListCtx = molDef.component_def_list();
    if (compListCtx) {
      for (const compDef of compListCtx.component_def()) {
        const compNameNode = compDef.STRING() || compDef.INT() || ("keyword_as_component_name" in compDef && typeof (compDef as unknown as Record<string, unknown>).keyword_as_component_name === "function" ? (compDef as unknown as {keyword_as_component_name: () => import("antlr4ts").ParserRuleContext}).keyword_as_component_name() : undefined);
        if (!compNameNode) continue;
        const compName = compNameNode.text;
        const stateList = compDef.state_list();
        if (stateList) {
          const stateNames = stateList.state_name();
          const states = stateNames.map(sn => sn.text);
          components.push(`${compName}~${states.join('~')}`);
        } else {
          components.push(compName);
        }
      }
    }

    // EXTRA PARITY FIX: If we have an extra STRING token after molecule_def,
    // treat it as a component definition for the population type (e.g. A TypeA)
    const extraTypeToken = ctx.STRING();
    if (extraTypeToken) {
      components.push(extraTypeToken.text);
    }

    this.populationTypes.push({ name, components });
  }

  visitGenerate_hybrid_model_cmd(ctx: Parser.Generate_hybrid_model_cmdContext): void {
    const argsCtx = ctx.action_args();
    const args = argsCtx ? this.parseActionArgs(argsCtx) : {};
    this.actions.push({ type: 'generate_hybrid_model', args });
  }

  visitGenerate_network_cmd(ctx: Parser.Generate_network_cmdContext): void {
    const argsCtx = ctx.action_args();
    if (!argsCtx) return;

    const args = this.parseActionArgs(argsCtx);
    this.actions.push({ type: 'generate_network', args });

    if (args.max_agg !== undefined) {
      if (this.networkOptions) this.networkOptions.maxAgg = parseInt(args.max_agg);
    }
    if (args.max_iter !== undefined && this.networkOptions) this.networkOptions.maxIter = parseInt(args.max_iter);
    if (args.overwrite !== undefined && this.networkOptions) this.networkOptions.overwrite = args.overwrite === '1';
    if (args.max_stoich !== undefined) {
      if (args.max_stoich.startsWith('{')) {
        if (this.networkOptions) this.networkOptions.maxStoich = this.parseBNGLMap(args.max_stoich);
      } else {
        if (this.networkOptions) this.networkOptions.maxStoich = parseInt(args.max_stoich);
      }
    }
  }

  // Helper: Parse BNGL map string "{Key=>Val, ...}"
  private parseBNGLMap(text: string): Record<string, number> {
    const map: Record<string, number> = {};
    const content = text.trim().replace(/^\{|\}$/g, '');
    if (!content) return map;

    const parts = content.split(',');
    for (const part of parts) {
      // ⚡ Bolt Optimization: Use zero-allocation index scanning instead of .split('=>')
      // Reduces intermediate array allocations inside hot map-parsing loops
      const arrowIdx = part.indexOf('=>');
      if (arrowIdx !== -1) {
        const key = part.substring(0, arrowIdx);
        const valStr = part.substring(arrowIdx + 2);
        if (key && valStr) {
          const val = parseFloat(valStr.trim());
          if (!isNaN(val)) {
            map[key.trim()] = val;
          }
        }
      }
    }
    return map;
  }

  visitSimulate_cmd(ctx: Parser.Simulate_cmdContext): void {
    const argsCtx = ctx.action_args();
    if (!argsCtx) return;

    const args = this.parseActionArgs(argsCtx);

    // Helper to evaluate numeric expression arguments (e.g., "14*24*60*60")
    const evalNumericArg = (val: string | undefined, defaultVal: number): number => {
      if (val === undefined) return defaultVal;
      // Try simple number first
      const num = parseFloat(val);
      if (!isNaN(num) && !val.includes('*') && !val.includes('/') && !val.includes('+') && !val.includes('-') && !val.includes('^')) {
        return num;
      }
      // Evaluate as expression
      try {
        const paramMap = new Map(Object.entries(this.parameters));
        const result = CoreBNGLParser.evaluateExpression(val, paramMap);
        return isNaN(result) ? defaultVal : result;
      } catch (e) {
        return num; // Fall back to simple parse
      }
    };

    const evalIntArg = (val: string | undefined, defaultVal: number): number => {
      const n = evalNumericArg(val, defaultVal);
      if (!Number.isFinite(n)) return defaultVal;
      return Math.trunc(n);
    };

    // Determine method from command name or args
    let method: 'ode' | 'ssa' | 'nf' | 'pla' | 'psa' = 'ode';
    const cmdText = nodeText(ctx).toLowerCase();
    if (cmdText.includes('simulate_nf')) method = 'nf';
    else if (cmdText.includes('simulate_psa')) method = 'psa';
    else if (cmdText.includes('simulate_pla')) method = 'pla';
    else if (cmdText.includes('simulate_ssa') || args.method === 'ssa' || args.method === '"ssa"') method = 'ssa';
    else if (args.method) {
      // Remove quotes if present
      const methodValue = String(args.method).replace(/['"]/g, '').toLowerCase();
      if (methodValue === 'nf' || methodValue === 'nfsim') method = 'nf';
      else if (methodValue === 'psa') method = 'psa';
      else if (methodValue === 'pla') method = 'pla';
      else if (methodValue === 'ssa') method = 'ssa';
      else method = 'ode';
    }


    // Build simulation phase
    visitorDebugLog(`[BNGLVisitor] visitSimulate_cmd: ${cmdText}, raw args:`, args);
    // PARITY FIX: BNG2 treats any non-zero continue value as truthy (Perl: `if ($continue)`)
    // continue=>0 means start fresh, continue=>1 means continue+append, continue=>2 means continue+no-append-header
    const parsedContinue = args.continue !== undefined
      ? (Number(String(args.continue).trim()) !== 0 || String(args.continue).trim().toLowerCase() === 'true')
      : undefined;
    const parsedStopIf = args.stop_if !== undefined
      ? String(args.stop_if).trim().replace(/^["']|["']$/g, '').trim()
      : undefined;
    let parsedSampleTimes: number[] | undefined;
    if (args.sample_times !== undefined) {
      const raw = String(args.sample_times).trim().replace(/^["']|["']$/g, '').trim();
      const inner = raw.replace(/^\[|\]$/g, '').trim();
      if (inner.length === 0) {
        throw new Error('Invalid sample_times argument: list must not be empty');
      }
      const nums = inner.split(',').map((tok) => evalNumericArg(tok.trim(), NaN));
      if (nums.some((v) => !Number.isFinite(v))) {
        throw new Error(`Invalid sample_times argument: ${args.sample_times}`);
      }
      for (let i = 1; i < nums.length; i++) {
        if (nums[i] < nums[i - 1]) {
          throw new Error(`Invalid sample_times argument: times must be non-decreasing (${args.sample_times})`);
        }
      }
      parsedSampleTimes = nums;
    }
    const phase: SimulationPhase = {
      method,
      t_start: args.t_start !== undefined ? evalNumericArg(args.t_start, 0) : undefined,
      t_end: evalNumericArg(args.t_end, parsedSampleTimes ? parsedSampleTimes[parsedSampleTimes.length - 1] : 100),
      n_steps: args.n_steps !== undefined ? evalIntArg(args.n_steps, 100) : (parsedSampleTimes ? Math.max(1, parsedSampleTimes.length - 1) : 100),
      continue: parsedContinue,
      atol: args.atol !== undefined ? evalNumericArg(args.atol, 1e-8) : (args.atoll !== undefined ? evalNumericArg(args.atoll, 1e-8) : undefined),
      rtol: args.rtol !== undefined ? evalNumericArg(args.rtol, 1e-8) : undefined,
      suffix: args.suffix?.replace(/["']/g, ''),
      // Preserve tri-state sparse flag:
      sparse: args.sparse !== undefined
        ? (args.sparse === '1' || args.sparse === 'true')
        : undefined,
      steady_state: args.steady_state === '1' || args.steady_state === 'true',
      stop_if: parsedStopIf || undefined,
      sample_times: parsedSampleTimes,
      print_functions: args.print_functions !== undefined
        ? (String(args.print_functions).trim() === '1' || String(args.print_functions).trim().toLowerCase() === 'true')
        : undefined,
      poplevel: args.poplevel !== undefined ? evalNumericArg(args.poplevel, 100) : undefined,
      seed: args.seed !== undefined ? evalIntArg(args.seed, 1) : undefined,
    };
    visitorDebugLog(`[BNGLVisitor] evaluated phase:`, phase);

    // Add to standardized actions list
    this.actions.push({
      type: 'simulate',
      args: { ...args, ...phase } // Include parsed phase props for convenience
    });

    this.simulationPhases.push(phase);

    // Also update global simulationOptions for backward compatibility (uses last phase)
    if (args.method) {
      if (args.method === 'ssa') this.simulationOptions.method = 'ssa';
      else if (args.method === 'psa') this.simulationOptions.method = 'psa';
      else if (args.method === 'pla') this.simulationOptions.method = 'pla';
      else this.simulationOptions.method = 'ode';
    }
    if (args.t_end !== undefined) this.simulationOptions.t_end = evalNumericArg(args.t_end, this.simulationOptions.t_end ?? 100);
    if (args.n_steps !== undefined) this.simulationOptions.n_steps = evalIntArg(args.n_steps, this.simulationOptions.n_steps ?? 100);
    if (args.atol !== undefined) this.simulationOptions.atol = evalNumericArg(args.atol, this.simulationOptions.atol ?? 1e-8);
    if (args.atoll !== undefined) this.simulationOptions.atol = evalNumericArg(args.atoll, this.simulationOptions.atol ?? 1e-8);
    if (args.rtol !== undefined) this.simulationOptions.rtol = evalNumericArg(args.rtol, this.simulationOptions.rtol ?? 1e-8);
  }



  // Explicitly ignore write commands (writeXML, writeSBML, etc)
  visitWrite_cmd(_ctx: Parser.Write_cmdContext): void {
    return;
  }

  private findClosingParen(text: string, openIdx: number): number {
    let depth = 0;
    for (let i = openIdx; i < text.length; i++) {
      const ch = text[i];
      if (ch === '(') depth++;
      if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  private parseNamedValueCall(text: string, command: string): { name: string; rawValue: string } | null {
    const lower = text.toLowerCase();
    const cmd = command.toLowerCase();
    if (!lower.startsWith(cmd)) return null;

    const openIdx = text.indexOf('(');
    if (openIdx < 0) return null;
    const closeIdx = this.findClosingParen(text, openIdx);
    if (closeIdx <= openIdx) return null;

    const args = text.slice(openIdx + 1, closeIdx).trim();
    if (!args.startsWith('"')) return null;

    let quoteEnd = -1;
    for (let i = 1; i < args.length; i++) {
      if (args[i] === '"' && args[i - 1] !== '\\') {
        quoteEnd = i;
        break;
      }
    }
    if (quoteEnd < 1) return null;

    const name = args.slice(1, quoteEnd);
    let cursor = quoteEnd + 1;
    while (cursor < args.length && /\s/.test(args[cursor])) cursor++;
    if (args[cursor] !== ',') return null;
    const rawValue = args.slice(cursor + 1).trim();
    return { name, rawValue };
  }

  private parseOptionalLabelAction(text: string, command: string): string | undefined {
    const lower = text.toLowerCase();
    const cmd = command.toLowerCase();
    if (!lower.startsWith(cmd)) return undefined;
    const openIdx = text.indexOf('(');
    if (openIdx < 0) return undefined;
    const closeIdx = this.findClosingParen(text, openIdx);
    if (closeIdx <= openIdx) return undefined;

    const args = text.slice(openIdx + 1, closeIdx).trim();
    if (!args) return undefined;

    // saveX("label")
    if ((args.startsWith('"') && args.endsWith('"')) || (args.startsWith("'") && args.endsWith("'"))) {
      return args.slice(1, -1).trim() || undefined;
    }

    // saveX({label=>"label"}) or saveX(label=>"label")
    const labelArrowIdx = args.toLowerCase().indexOf('label=>');
    if (labelArrowIdx < 0) return undefined;
    const after = args.slice(labelArrowIdx + 'label=>'.length).trim();
    if (after.length < 2) return undefined;
    const quote = after[0];
    if (quote !== '"' && quote !== "'") return undefined;
    const end = after.indexOf(quote, 1);
    if (end < 1) return undefined;
    return after.slice(1, end).trim() || undefined;
  }

  // Handle setConcentration/addConcentration/setParameter commands
  visitSet_cmd(ctx: Parser.Set_cmdContext): void {
    // Grammar: SETCONCENTRATION/SETPARAMETER LPAREN DBQUOTES ... DBQUOTES COMMA (expression | DBQUOTES...) RPAREN

    const text = nodeText(ctx);

    // Handle setConcentration("Species", value)
    const concCall = this.parseNamedValueCall(text, 'setConcentration');
    if (concCall) {
      const species = concCall.name;
      let value: string | number = concCall.rawValue;

      // Try to parse as number or evaluate expression
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1); // Keep as parameter reference
      } else {
        const num = parseFloat(value);
        if (!isNaN(num)) {
          value = num;
        } else {
          // Try to evaluate as expression with current parameters
          try {
            const paramsMap = new Map(Object.entries(this.parameters));
            value = CoreBNGLParser.evaluateExpression(value, paramsMap);
          } catch (e) {
            // If evaluation fails, keep as string (might be parameter ref)
            console.warn(`[BNGLVisitor] Could not evaluate setConcentration expression: ${value}`);
          }
        }
      }

      // afterPhaseIndex is the number of simulation phases already parsed - 1
      const afterPhaseIndex = this.simulationPhases.length - 1;

      this.concentrationChanges.push({
        species,
        value,
        mode: 'set',
        afterPhaseIndex
      });
      // Add to standardized actions
      this.actions.push({ type: 'setConcentration', args: { species, value } });
      return;
    }

    // Handle setParameter("ParamName", value)
    const paramCall = this.parseNamedValueCall(text, 'setParameter');
    if (paramCall) {
      const parameter = paramCall.name;
      let value: string | number = paramCall.rawValue;

      // Try to parse as number or expression
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1); // Keep as expression string (e.g., "10*60")
      } else {
        const num = parseFloat(value);
        if (!isNaN(num)) {
          value = num;
        }
      }

      // afterPhaseIndex is the number of simulation phases already parsed - 1
      const afterPhaseIndex = this.simulationPhases.length - 1;

      this.parameterChanges.push({
        parameter,
        value,
        afterPhaseIndex
      });
      // Add to standardized actions
      this.actions.push({ type: 'setParameter', args: { parameter, value } });
      return;
    }

    // Handle addConcentration (similar to setConcentration but additive)
    const addCall = this.parseNamedValueCall(text, 'addConcentration');
    if (addCall) {
      const species = addCall.name;
      let value: string | number = addCall.rawValue;

      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      } else {
        const num = parseFloat(value);
        if (!isNaN(num)) {
          value = num;
        }
      }

      const afterPhaseIndex = this.simulationPhases.length - 1;

      this.concentrationChanges.push({
        species,
        value,
        mode: 'add',
        afterPhaseIndex
      });
      // Add to standardized actions
      this.actions.push({ type: 'addConcentration', args: { species, value } });
    }
  }

  // Handle other action commands
  visitOther_action_cmd(ctx: Parser.Other_action_cmdContext): void {
    // Explicitly ignore visualize commands
    if (ctx.VISUALIZE()) {
      return;
    }

    if (ctx.SAVECONCENTRATIONS()) {
      const afterPhaseIndex = this.simulationPhases.length - 1;
      // Parse optional label: saveConcentrations("label")
      const saveLabel = this.parseOptionalLabelAction(nodeText(ctx), 'saveConcentrations');
      this.concentrationChanges.push({
        species: '',
        value: 0,
        mode: 'save',
        afterPhaseIndex,
        label: saveLabel,
      });
      this.actions.push({ type: 'saveConcentrations', args: { label: saveLabel } });
      return;
    }

    if (ctx.RESETCONCENTRATIONS()) {
      const afterPhaseIndex = this.simulationPhases.length - 1;
      // Parse optional label: resetConcentrations("label")
      const resetLabel = this.parseOptionalLabelAction(nodeText(ctx), 'resetConcentrations');
      this.concentrationChanges.push({
        species: '',
        value: 0,
        mode: 'reset',
        afterPhaseIndex,
        label: resetLabel,
      });
      this.actions.push({ type: 'resetConcentrations', args: { label: resetLabel } });
      return;
    }

    if (ctx.SAVEPARAMETERS()) {
      const afterPhaseIndex = this.simulationPhases.length - 1;
      // Parse optional label: saveParameters("label") or saveParameters({label=>"label"})
      const saveLabel = this.parseOptionalLabelAction(nodeText(ctx), 'saveParameters');
      this.parameterChanges.push({
        parameter: '',
        value: 0,
        mode: 'save',
        afterPhaseIndex,
        label: saveLabel,
      });
      this.actions.push({ type: 'saveParameters', args: { label: saveLabel } });
      return;
    }

    if (ctx.RESETPARAMETERS()) {
      const afterPhaseIndex = this.simulationPhases.length - 1;
      // Parse optional label: resetParameters("label") or resetParameters({label=>"label"})
      const resetLabel = this.parseOptionalLabelAction(nodeText(ctx), 'resetParameters');
      this.parameterChanges.push({
        parameter: '',
        value: 0,
        mode: 'reset',
        afterPhaseIndex,
        label: resetLabel,
      });
      this.actions.push({ type: 'resetParameters', args: { label: resetLabel } });
      return;
    }

    // For other commands, default to visiting children
    this.visitChildren(ctx);
  }

  // Helper: Parse action arguments
  private parseActionArgs(ctx: Parser.Action_argsContext): Record<string, string> {
    const args: Record<string, string> = {};

    const argListCtx = ctx.action_arg_list();
    if (!argListCtx) return args;

    for (const argCtx of argListCtx.action_arg()) {
      // arg_name can be STRING or a keyword like OVERWRITE, METHOD, etc.
      const argNameCtx = argCtx.arg_name();
      const name = argNameCtx?.text;
      if (!name) continue;

      // Get value from action_arg_value rule
      const valueCtx = argCtx.action_arg_value();
      if (valueCtx) {
        // Try expression first
        const exprCtx = valueCtx.expression();
        if (exprCtx) {
          args[name] = this.getExpressionText(exprCtx);
        } else {
          // Fall back to raw text for quoted strings, arrays, or nested hashes
          args[name] = nodeText(valueCtx);
        }
      }
    }

    return args;
  }

  // Helper: Get species pattern as string
  private getSpeciesString(
    ctx: Parser.Species_defContext & { _cachedComplete?: string; _cachedLiteral?: string },
    options: { completeMissingComponents?: boolean } = {}
  ): string {
    const shouldComplete = options.completeMissingComponents === true;
    if (shouldComplete && ctx._cachedComplete !== undefined) {
      return ctx._cachedComplete;
    }
    if (!shouldComplete && ctx._cachedLiteral !== undefined) {
      return ctx._cachedLiteral;
    }

    const molPatterns = ctx.molecule_pattern();
    if (!molPatterns || molPatterns.length === 0) {
      const emptyStr = '';
      if (shouldComplete) ctx._cachedComplete = emptyStr;
      else ctx._cachedLiteral = emptyStr;
      return emptyStr;
    }

    // DEBUG LOGGING


    // Check for compartment prefix
    let prefix = '';
    // If COLON exists, we have @comp: prefix
    if (ctx.COLON()) {
      // The compartment name matches the STRING() rule
      // Accessing the first STRING token at this level
      const strings = ctx.STRING();
      if (strings && strings.length > 0) {
        prefix = `@${strings[0].text}:`;
        // console.log(`[getSpeciesString] Found prefix: ${prefix}`);
      }
    } else {
      // console.log(`[getSpeciesString] No COLON (prefix) found in ${speciesStr}`);
    }


    const moleculeEntries: Array<{ pattern: Parser.Molecule_patternContext; compartment?: string }> = [];
    if (ctx.children) {
      for (const child of ctx.children) {
        const ruleIndex = getRuleIndex(child);
        if (ruleIndex === Parser.BNGParser.RULE_molecule_pattern) {
          moleculeEntries.push({ pattern: child as Parser.Molecule_patternContext });
          continue;
        }
        if (ruleIndex === Parser.BNGParser.RULE_molecule_compartment && moleculeEntries.length > 0) {
          const compNode = (child as Parser.Molecule_compartmentContext).STRING();
          if (compNode) {
            moleculeEntries[moleculeEntries.length - 1].compartment = compNode.text;
          }
        }
      }
    }
    if (moleculeEntries.length === 0) {
      for (const mp of molPatterns) {
        moleculeEntries.push({ pattern: mp });
      }
    }

    const molecules = moleculeEntries.map((entry) => {
      const mp = entry.pattern;
      const nameNode = mp.STRING() || ("keyword_as_mol_name" in mp && typeof (mp as unknown as Record<string, unknown>).keyword_as_mol_name === "function" ? (mp as unknown as {keyword_as_mol_name: () => import("antlr4ts").ParserRuleContext}).keyword_as_mol_name() : undefined);
      if (!nameNode) return '';
      const name = nameNode.text;
      const compListCtx = mp.component_pattern_list();

      const shouldComplete = options.completeMissingComponents === true;
      const molType = this.getMoleculeType(name);

      let molStr = `${name}()`;

      if (!compListCtx) {
        // If no component list, molecule has no components (e.g., "dead" or "I")
        // Normalize to name() to match GraphCanonicalizer and BioNetGen conventions
        if (shouldComplete && molType && molType.components.length > 0) {
          const completed = molType.components.map(buildWildcardComponent);
          molStr = `${name}(${completed.join(',')})`;
        }
      } else {
        // Filter out undefined/empty entries (from double commas ",,")
        const compPatterns = compListCtx.component_pattern();
        const validComps = compPatterns.filter(cp => cp && (cp.STRING() || cp.INT() || cp.keyword_as_component_name()));
        // console.log(`[getSpeciesString] Mol ${name}, total comps: ${compPatterns.length}, valid comps: ${validComps.length}`);

        if (validComps.length > 0) {
          let components = validComps.map(cp => {
            const compNode = cp.STRING() || cp.INT() || cp.keyword_as_component_name();
            let comp = compNode ? compNode.text : '';

            const stateCtxs = cp.state_value();
            if (stateCtxs && stateCtxs.length > 0) {
              for (const stateCtx of stateCtxs) {
                // state_value grammar: STRING | INT STRING? | QMARK
                // For states like "2P", INT()="2" and STRING()="P" — must concatenate both.
                const intPart = stateCtx.INT()?.text ?? '';
                const strPart = stateCtx.STRING()?.text ?? '';
                const stateStr = intPart + strPart;
                const qmark = stateCtx.QMARK();
                comp += `~${stateStr || (qmark ? '?' : '')}`;
              }
            }

            // Handle multiple bond specs (bond_spec* returns array)
            const bondSpecs = cp.bond_spec();
            if (bondSpecs && bondSpecs.length > 0) {
              for (const bondCtx of bondSpecs) {
                const bondIdCtx = bondCtx.bond_id();
                if (bondIdCtx) {
                  comp += `!${bondIdCtx.INT()?.text || bondIdCtx.STRING()?.text || ''}`;
                } else if (bondCtx.PLUS()) {
                  comp += '!+';
                } else if (bondCtx.QMARK()) {
                  comp += '!?';
                }
              }
            }

            return comp;
          }).filter(c => c); // Filter out empty components

          if (shouldComplete && molType && molType.components.length > 0) {
            const byName = new Map<string, string[]>();
            for (const comp of components) {
              const base = getBaseComponentName(comp);
              if (!byName.has(base)) byName.set(base, []);
              byName.get(base)!.push(comp);
            }

            const ordered: string[] = [];
            for (const compDef of molType.components) {
              const base = getBaseCompDef(compDef);
              const queue = byName.get(base);
              if (queue && queue.length > 0) {
                ordered.push(queue.shift()!);
              } else {
                ordered.push(buildWildcardComponent(compDef));
              }
            }

            for (const remaining of byName.values()) {
              ordered.push(...remaining);
            }
            components = ordered;
          }

          // console.log(`[getSpeciesString] Mol ${name}, components:`, components);
          molStr = `${name}(${components.join(',')})`;
        }
      }

      // Support molecule-level wildcards (!+, !?)
      const wildcardCtx = mp.pattern_bond_wildcard();
      if (wildcardCtx) molStr += nodeText(wildcardCtx);

      const tagCtxList = mp.molecule_tag();
      if (tagCtxList && tagCtxList.length > 0) {
        for (const tagCtx of tagCtxList) molStr += nodeText(tagCtx);
      }

      const attrCtx = ("molecule_attributes" in mp && typeof (mp as unknown as Record<string, unknown>).molecule_attributes === "function" ? (mp as unknown as {molecule_attributes: () => import("antlr4ts").ParserRuleContext}).molecule_attributes() : undefined);
      if (attrCtx) molStr += nodeText(attrCtx);

      if (entry.compartment) {
        molStr += `@${entry.compartment}`;
      } else if (this.hasCompartments) {
        // Only run legacy check if we actually have compartments in the file
        const rawPatternText = mp.text?.replace(/\s+/g, '') ?? '';
        const legacyCompBeforeParen = rawPatternText.match(/^([A-Za-z_][A-Za-z0-9_]*)@([A-Za-z0-9_]+)\(([^()]*)\)$/);
        if (legacyCompBeforeParen && legacyCompBeforeParen[1] === name && !/@[A-Za-z0-9_]+$/.test(molStr)) {
          const comp = legacyCompBeforeParen[2];
          molStr += `@${comp}`;
        }
      }

      return molStr;
    }).filter(m => m); // Filter out empty molecules

    let res = prefix + molecules.join('.');

    // Handle species-level suffix compartment (AT STRING at end) - e.g., A.B@PM
    // This is distinct from molecule_compartment contexts (e.g., A@EC.B@PM).
    if (this.hasCompartments && !prefix && ctx.children && ctx.children.length >= 2) {
      const last = ctx.children[ctx.children.length - 1];
      const prev = ctx.children[ctx.children.length - 2];
      const suffixComp = last?.text ?? '';
      if (prev?.text === '@' && /^[A-Za-z0-9_]+$/.test(suffixComp)) {
        res = `${res}@${suffixComp}`;
      }
    }

    // Fallback: recover compartment-before-parentheses syntax when parse-tree
    // compartment nodes are missing in some observable contexts.
    // Example: `B@EC()` should normalize to `B()@EC`.
    if (this.hasCompartments && !prefix && !res.includes('@')) {
      const rawSpeciesText = nodeText(ctx)?.replace(/\s+/g, '') ?? '';
      if (rawSpeciesText.includes('@')) {
        const normalizedRaw = rawSpeciesText.replace(
          /([A-Za-z_][A-Za-z0-9_]*)@([A-Za-z0-9_]+)\(([^()]*)\)/g,
          (_m, mol, comp, args) => `${mol}(${String(args ?? '')})@${comp}`
        );
        if (normalizedRaw.includes('@')) {
          res = normalizedRaw;
        }
      }
    }

    // Workaround for Issue where prefix is sometimes duplicated as suffix in complex patterns
    // e.g. E2F(...)@cell:E2F(...)
    if (this.hasCompartments && res.includes('@') && res.includes(':')) {
      const match = res.match(/^(.+)@([a-zA-Z0-9_]+):(.+)$/);
      if (match) {
        const [_, name1, comp, name2] = match;
        // Check if name2 is duplication of name1 (with or without parens)
        if (name1 === name2 || (name1 + '()' === name2) || (name1 === name2 + '()') || name2.startsWith(name1)) {
          res = `@${comp}:${name1}`;
        }
      }
    }

    if (shouldComplete) {
      ctx._cachedComplete = res;
    } else {
      ctx._cachedLiteral = res;
    }

    return res;
  }

  // Helper: Get expression text (preserving structure)
  private getExpressionText(ctx: Parser.ExpressionContext): string {
    return nodeText(ctx);
  }

  // Helper: Evaluate expression to number
  private evaluateExpression(ctx: Parser.ExpressionContext): number {
    const text = nodeText(ctx);

    // Convert parameters record to Map
    const paramMap = new Map<string, number>(Object.entries(this.parameters));

    // Define Observables Map (if available in this context?)
    // BNGLVisitor collects observables in this.observables [BNGLObservable[]]
    // We can allow observable names as valid identifiers (value 1.0 or 0.0 for initial check)
    // But for rate laws, we usually want to preserve structure?
    // Wait, this method is used for evaluating CONSTANTS (like parameters).
    // If we use it for rates, we might get numbers.
    // But BNGLVisitor collects rate expressions as strings usually.
    // It calls evaluateExpression ONLY for numeric arguments (like t_end, n_steps, parameter values).

    // However, if a parameter depends on a function?
    // e.g. begin parameters; k1 f(); end parameters;
    // Then we need function support here too.

    const funcMap = new Map<string, { args: string[], expr: string }>();
    for (const f of this.functions) {
      funcMap.set(f.name, { args: f.args, expr: f.expression });
    }

    // Also add observables to map so they don't cause errors if referenced in params (though uncommon)
    // If a parameter references an observable, it's usually invalid in BNG unless it's an expression parameter.
    const obsMap = new Map<string, number>();
    for (const obs of this.observables) {
      obsMap.set(obs.name, 1.0);
    }

    return CoreBNGLParser.evaluateExpression(text, paramMap, obsMap, funcMap);
  }
}
