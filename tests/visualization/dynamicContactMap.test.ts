/**
 * Tests for buildContactMapSnapshots — verifies time-varying species
 * concentrations are correctly aggregated to contact map elements.
 */
import { describe, it, expect } from 'vitest';
import { buildContactMapSnapshots } from '../../services/visualization/dynamicContactMap';
import type { SimulationResults } from '../../types';

describe('buildContactMapSnapshots', () => {
    it('returns empty array when no species data', () => {
        const results: SimulationResults = { headers: ['time'], data: [] };
        expect(buildContactMapSnapshots(results)).toEqual([]);
    });

    it('aggregates molecule abundance from species concentrations', () => {
        const results: SimulationResults = {
            headers: ['time', 'A_free', 'AB_complex'],
            data: [],
            speciesHeaders: ['A(b)', 'A(b!1).B(b!1)'],
            speciesData: [
                { time: 0, 'A(b)': 100, 'A(b!1).B(b!1)': 0 },
                { time: 1, 'A(b)': 50, 'A(b!1).B(b!1)': 50 },
            ],
        };

        const snapshots = buildContactMapSnapshots(results);
        expect(snapshots).toHaveLength(2);

        // At t=0: A has 100 from A(b), B has 0
        expect(snapshots[0].moleculeAbundance.get('A')).toBe(100);
        expect(snapshots[0].moleculeAbundance.has('B')).toBe(false);

        // At t=1: A has 50 + 50 = 100, B has 50
        expect(snapshots[1].moleculeAbundance.get('A')).toBe(100);
        expect(snapshots[1].moleculeAbundance.get('B')).toBe(50);
    });

    it('computes bond occupancy fraction', () => {
        const results: SimulationResults = {
            headers: ['time'],
            data: [],
            speciesHeaders: ['A(b)', 'A(b!1).B(b!1)'],
            speciesData: [
                { time: 1, 'A(b)': 50, 'A(b!1).B(b!1)': 50 },
            ],
        };

        const snapshots = buildContactMapSnapshots(results);
        expect(snapshots).toHaveLength(1);

        // Bond A.b--B.b should exist with occupancy fraction
        const bonds = snapshots[0].bondOccupancy;
        expect(bonds.size).toBeGreaterThan(0);
        // Bond is present in 50 out of 50 species that contain A.b
        const bondKey = Array.from(bonds.keys())[0];
        expect(bonds.get(bondKey)).toBeGreaterThan(0);
        expect(bonds.get(bondKey)).toBeLessThanOrEqual(1);
    });

    it('computes state fractions', () => {
        const results: SimulationResults = {
            headers: ['time'],
            data: [],
            speciesHeaders: ['A(s~U)', 'A(s~P)'],
            speciesData: [
                { time: 0, 'A(s~U)': 100, 'A(s~P)': 0 },
                { time: 1, 'A(s~U)': 25, 'A(s~P)': 75 },
            ],
        };

        const snapshots = buildContactMapSnapshots(results);
        expect(snapshots).toHaveLength(2);

        // At t=0: 100% U, 0% P
        expect(snapshots[0].stateFractions.get('A.s~U')).toBe(1.0);
        // At t=1: 25/(25+75) = 0.25 U, 75/(25+75) = 0.75 P
        expect(snapshots[1].stateFractions.get('A.s~U')).toBeCloseTo(0.25);
        expect(snapshots[1].stateFractions.get('A.s~P')).toBeCloseTo(0.75);
    });

    it('normalizes bond occupancy against total bound + unbound site abundance', () => {
        const results: SimulationResults = {
            headers: ['time'],
            data: [],
            speciesHeaders: ['A(b)', 'B(a)', 'A(b!1).B(a!1)'],
            speciesData: [
                { time: 1, 'A(b)': 90, 'B(a)': 90, 'A(b!1).B(a!1)': 10 },
            ],
        };

        const snapshots = buildContactMapSnapshots(results);
        expect(snapshots[0].bondOccupancy.get('A.b--B.a')).toBeCloseTo(0.1, 8);
    });

    it('normalizes homotypic homodimer bond occupancy across both bound sites', () => {
        const results: SimulationResults = {
            headers: ['time'],
            data: [],
            speciesHeaders: ['A(d)', 'A(d!1).A(d!1)'],
            speciesData: [
                { time: 0, 'A(d)': 0, 'A(d!1).A(d!1)': 50 },
                { time: 1, 'A(d)': 50, 'A(d!1).A(d!1)': 25 },
            ],
        };

        const snapshots = buildContactMapSnapshots(results);
        // t=0: all 100 A molecules are in 50 dimers -> 100% occupancy
        expect(snapshots[0].bondOccupancy.get('A.d--A.d')).toBeCloseTo(1.0, 8);
        // t=1: 50 free A + 25 dimers (50 bound A) = 100 total A -> 50% occupancy
        expect(snapshots[1].bondOccupancy.get('A.d--A.d')).toBeCloseTo(0.5, 8);
    });

    it('normalizes state fractions independently per component on multi-site molecules', () => {
        const results: SimulationResults = {
            headers: ['time'],
            data: [],
            speciesHeaders: ['EGFR(y1~u,y2~u)', 'EGFR(y1~p,y2~p)'],
            speciesData: [
                { time: 0, 'EGFR(y1~u,y2~u)': 0, 'EGFR(y1~p,y2~p)': 100 },
                { time: 1, 'EGFR(y1~u,y2~u)': 90, 'EGFR(y1~p,y2~p)': 10 },
            ],
        };

        const snapshots = buildContactMapSnapshots(results);
        // t=0: 100% phosphorylated at BOTH y1 and y2 (not 0.5 each)
        expect(snapshots[0].stateFractions.get('EGFR.y1~p')).toBeCloseTo(1.0, 8);
        expect(snapshots[0].stateFractions.get('EGFR.y2~p')).toBeCloseTo(1.0, 8);
        // t=1: 90% u, 10% p at each site
        expect(snapshots[1].stateFractions.get('EGFR.y1~u')).toBeCloseTo(0.9, 8);
        expect(snapshots[1].stateFractions.get('EGFR.y1~p')).toBeCloseTo(0.1, 8);
        expect(snapshots[1].stateFractions.get('EGFR.y2~u')).toBeCloseTo(0.9, 8);
        expect(snapshots[1].stateFractions.get('EGFR.y2~p')).toBeCloseTo(0.1, 8);
    });
});
