import { BNGLModel } from '../../types';
import { extractMoleculeNames as extractMoleculeNamesRaw } from './patternTokens';

const DEGRADATION_SINKS = new Set(['0', 'null', 'Trash', '∅']);

function extractMoleculeNames(pattern: string): string[] {
    return extractMoleculeNamesRaw(pattern).filter((name) => !DEGRADATION_SINKS.has(name));
}

function isExplicitZeroRate(rate?: string): boolean {
    if (!rate) return false;
    return /^0+(?:\.0+)?(?:[eE][+-]?\d+)?$/.test(rate.trim());
}

function buildInitialMoleculeSet(model: BNGLModel): Set<string> {
    const molecules = new Set<string>();

    model.species.forEach((species) => {
        extractMoleculeNames(species.name).forEach((name) => molecules.add(name));
    });

    return molecules;
}

/**
 * Finds reaction rules that may never trigger because their reactants are not
 * reachable from the initial seed species.
 *
 * @param model - The BNGLModel to analyze.
 * @returns An array of labels (or names) of the unreachable rules.
 */
export function findUnreachableRules(model: BNGLModel): string[] {
    const knownMolecules = buildInitialMoleculeSet(model);
    const reachableIndices = new Set<number>();
    const reactionRules = model.reactionRules ?? [];

    const ruleDescriptors = reactionRules.map((rule, index) => {
        const reactants = rule.reactants.flatMap(extractMoleculeNames);
        const products = rule.products.flatMap(extractMoleculeNames);
        const label = rule.name || `Rule ${index + 1}`;
        const canFireReverse = Boolean(rule.isBidirectional) && !isExplicitZeroRate(rule.reverseRate);
        return { index, label, reactants, products, canFireReverse };
    });

    let progress = true;
    while (progress) {
        progress = false;
        ruleDescriptors.forEach((descriptor) => {
            const forwardReady =
                descriptor.reactants.length === 0 ||
                descriptor.reactants.every((name) => knownMolecules.has(name));

            if (forwardReady) {
                const sizeBefore = knownMolecules.size;
                descriptor.products.forEach((name) => knownMolecules.add(name));
                if (!reachableIndices.has(descriptor.index) || knownMolecules.size > sizeBefore) {
                    reachableIndices.add(descriptor.index);
                    progress = true;
                }
            }

            if (descriptor.canFireReverse) {
                const reverseReady =
                    descriptor.products.length === 0 ||
                    descriptor.products.every((name) => knownMolecules.has(name));
                if (reverseReady) {
                    const sizeBefore = knownMolecules.size;
                    descriptor.reactants.forEach((name) => knownMolecules.add(name));
                    if (!reachableIndices.has(descriptor.index) || knownMolecules.size > sizeBefore) {
                        reachableIndices.add(descriptor.index);
                        progress = true;
                    }
                }
            }
        });
    }

    return ruleDescriptors
        .filter((descriptor) => !reachableIndices.has(descriptor.index))
        .map((descriptor) => descriptor.label);
}
