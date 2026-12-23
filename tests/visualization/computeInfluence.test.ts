/**
 * Tests for computeInfluenceGraph — verifies activation/inhibition
 * classification between rules based on center/context overlap.
 */
import { describe, it, expect } from 'vitest';
import { buildRuleOverlays } from '../../services/visualization/buildRuleOverlays';
import { computeInfluenceGraph } from '../../services/visualization/computeInfluence';
import type { ReactionRule } from '../../types';

describe('computeInfluenceGraph', () => {
    it('finds activation when rule1 creates a bond that rule2 requires', () => {
        // Rule 1: A(b) + B(b) -> A(b!1).B(b!1) (creates bond)
        // Rule 2: A(b!1,s~U).B(b!1) -> A(b!1,s~P).B(b!1) (needs bond)
        const rules: ReactionRule[] = [
            {
                reactants: ['A(b)', 'B(b)'],
                products: ['A(b!1).B(b!1)'],
                rate: 'kon',
                isBidirectional: false,
                name: 'Bind',
            },
            {
                reactants: ['A(b!1,s~U).B(b!1)'],
                products: ['A(b!1,s~P).B(b!1)'],
                rate: 'kp',
                isBidirectional: false,
                name: 'Phospho',
            },
        ];

        const overlays = buildRuleOverlays(rules);
        const graph = computeInfluenceGraph(overlays, rules);

        expect(graph.nodes).toHaveLength(2);

        // Rule "Bind" should activate "Phospho"
        const activationEdge = graph.edges.find(
            e => e.sourceRuleIndex === 0 && e.targetRuleIndex === 1,
        );
        expect(activationEdge).toBeDefined();
        expect(activationEdge!.activation).toBeGreaterThanOrEqual(0);
    });

    it('finds inhibition when rule1 removes a bond that rule2 requires', () => {
        // Rule 1: A(b!1).B(b!1) -> A(b) + B(b) (removes bond)
        // Rule 2: A(b!1,s~U).B(b!1) -> A(b!1,s~P).B(b!1) (needs bond)
        const rules: ReactionRule[] = [
            {
                reactants: ['A(b!1).B(b!1)'],
                products: ['A(b)', 'B(b)'],
                rate: 'koff',
                isBidirectional: false,
                name: 'Unbind',
            },
            {
                reactants: ['A(b!1,s~U).B(b!1)'],
                products: ['A(b!1,s~P).B(b!1)'],
                rate: 'kp',
                isBidirectional: false,
                name: 'Phospho',
            },
        ];

        const overlays = buildRuleOverlays(rules);
        const graph = computeInfluenceGraph(overlays, rules);

        // Rule "Unbind" should inhibit "Phospho"
        const inhibitionEdge = graph.edges.find(
            e => e.sourceRuleIndex === 0 && e.targetRuleIndex === 1,
        );
        expect(inhibitionEdge).toBeDefined();
        expect(inhibitionEdge!.inhibition).toBeGreaterThanOrEqual(0);
    });

    it('returns no edges when rules have no structural overlap', () => {
        // Rule 1: A(s~U) -> A(s~P)
        // Rule 2: B(b) -> ... (no connection to A)
        const rules: ReactionRule[] = [
            {
                reactants: ['A(s~U)'],
                products: ['A(s~P)'],
                rate: 'k1',
                isBidirectional: false,
                name: 'R1',
            },
            {
                reactants: ['B(b)'],
                products: ['B(b)'],
                rate: 'k2',
                isBidirectional: false,
                name: 'R2',
            },
        ];

        const overlays = buildRuleOverlays(rules);
        const graph = computeInfluenceGraph(overlays, rules);

        expect(graph.nodes).toHaveLength(2);
        // R2 has no changes (same reactants/products), so it shouldn't influence anyone
        // and R1 changes A but R2 doesn't test A
        const edgesFrom0To1 = graph.edges.filter(
            e => e.sourceRuleIndex === 0 && e.targetRuleIndex === 1,
        );
        expect(edgesFrom0To1).toHaveLength(0);
    });

    it('handles bidirectional rules as separate nodes', () => {
        const rules: ReactionRule[] = [
            {
                reactants: ['A(b)', 'B(b)'],
                products: ['A(b!1).B(b!1)'],
                rate: 'kon',
                isBidirectional: true,
                name: 'Bind',
            },
        ];

        const overlays = buildRuleOverlays(rules);
        const graph = computeInfluenceGraph(overlays, rules);

        // Bidirectional -> 2 nodes (forward + reverse)
        expect(graph.nodes).toHaveLength(2);
        expect(graph.nodes[0].ruleName).toBe('Bind');
        expect(graph.nodes[1].ruleName).toBe('Bind (rev)');
    });

    it('classifies state transitions as definite activation when creating a tested state and definite inhibition when destroying one', () => {
        const rules: ReactionRule[] = [
            {
                reactants: ['A(y~u)'],
                products: ['A(y~p)'],
                rate: 'kp',
                isBidirectional: true,
                name: 'Phos',
            },
            {
                reactants: ['A(y~u)', 'B(a)'],
                products: ['A(y~u!1).B(a!1)'],
                rate: 'kb1',
                isBidirectional: false,
                name: 'BindU',
            },
            {
                reactants: ['A(y~p)', 'C(a)'],
                products: ['A(y~p!1).C(a!1)'],
                rate: 'kb2',
                isBidirectional: false,
                name: 'BindP',
            },
        ];

        const overlays = buildRuleOverlays(rules);
        const graph = computeInfluenceGraph(overlays, rules);

        const idx = (name: string) => graph.nodes.findIndex((n) => n.ruleName === name);
        const edgeBetween = (from: string, to: string) =>
            graph.edges.find(
                (e) => e.sourceRuleIndex === idx(from) && e.targetRuleIndex === idx(to),
            );

        // Phos (u -> p) destroys A(y~u) needed by BindU -> definite inhibition, no activation
        const phosToBindU = edgeBetween('Phos', 'BindU');
        expect(phosToBindU).toBeDefined();
        expect(phosToBindU!.inhibition).toBe(1);
        expect(phosToBindU!.activation).toBe(-1);

        // Phos (u -> p) creates A(y~p) needed by BindP -> definite activation, no inhibition
        const phosToBindP = edgeBetween('Phos', 'BindP');
        expect(phosToBindP).toBeDefined();
        expect(phosToBindP!.activation).toBe(1);
        expect(phosToBindP!.inhibition).toBe(-1);

        // Phos (rev) (p -> u) creates A(y~u) needed by BindU -> definite activation
        const dephosToBindU = edgeBetween('Phos (rev)', 'BindU');
        expect(dephosToBindU).toBeDefined();
        expect(dephosToBindU!.activation).toBe(1);
        expect(dephosToBindU!.inhibition).toBe(-1);

        // Phos (rev) (p -> u) destroys A(y~p) needed by BindP -> definite inhibition
        const dephosToBindP = edgeBetween('Phos (rev)', 'BindP');
        expect(dephosToBindP).toBeDefined();
        expect(dephosToBindP!.inhibition).toBe(1);
        expect(dephosToBindP!.activation).toBe(-1);
    });
});
