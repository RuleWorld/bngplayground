/**
 * Dynamic Contact Map — maps simulation results back to contact map elements.
 *
 * Ported from RuleBender's MoleculeCounter.java / SmallMultiple.java:
 * For each time point, parse species concentrations and aggregate to
 * molecule-level abundances and bond occupancy fractions.
 *
 * Uses the actual SimulationResults type:
 *   - speciesHeaders: string[] (species pattern names like "A(b!1,s~U).B(b!1)")
 *   - speciesData: Record<string, number>[] (rows with "time" + species cols)
 */

import type { SimulationResults } from '../../types';
import { parseSpeciesGraphs } from './speciesGraphUtils';

/** Snapshot of contact map element annotations at a single time point */
export interface ContactMapSnapshot {
  time: number;
  /** Molecule name -> total abundance (sum of species containing it) */
  moleculeAbundance: Map<string, number>;
  /** "Mol.Comp~State" -> fractional occupancy [0,1] */
  stateFractions: Map<string, number>;
  /** "Mol1.Comp1--Mol2.Comp2" -> fraction of molecules with bond [0,1] */
  bondOccupancy: Map<string, number>;
}

/**
 * Build time-indexed snapshots from simulation results.
 *
 * We parse each species header into a graph to identify which molecules,
 * states, and bonds it contains, then weight by concentration at each
 * time point.
 */
export function buildContactMapSnapshots(
  results: SimulationResults,
): ContactMapSnapshot[] {
  const speciesHeaders = results.speciesHeaders;
  const speciesData = results.speciesData;

  if (!speciesHeaders || !speciesData || speciesData.length === 0) {
    return [];
  }

  // Pre-parse species: for each header, extract molecules, components, states, bonds
  const speciesInfo = parseSpeciesInfo(speciesHeaders);

  return speciesData.map(row => {
    const time = row['time'] ?? 0;
    const moleculeAbundance = new Map<string, number>();
    const componentAbundance = new Map<string, number>();
    const stateCounters = new Map<string, number>();
    const compTotalForState = new Map<string, number>();
    const bondCounters = new Map<string, number>();

    for (let i = 0; i < speciesHeaders.length; i++) {
      const header = speciesHeaders[i];
      const concentration = row[header] ?? 0;
      if (concentration === 0) continue;

      const info = speciesInfo[i];
      if (!info) continue;

      // Molecule abundances
      for (const [mol, count] of info.moleculeCounts) {
        moleculeAbundance.set(
          mol,
          (moleculeAbundance.get(mol) ?? 0) + concentration * count,
        );
      }

      // Component site abundances (includes both bound and unbound instances)
      for (const [compKey, count] of info.componentCounts) {
        componentAbundance.set(
          compKey,
          (componentAbundance.get(compKey) ?? 0) + concentration * count,
        );
      }

      // State occupancy: normalize per component ("Mol.Comp"), not across all sites of "Mol"
      for (const stateKey of info.states) {
        const tildeIdx = stateKey.indexOf('~');
        const compKey = tildeIdx === -1 ? stateKey : stateKey.slice(0, tildeIdx);
        stateCounters.set(
          stateKey,
          (stateCounters.get(stateKey) ?? 0) + concentration,
        );
        compTotalForState.set(
          compKey,
          (compTotalForState.get(compKey) ?? 0) + concentration,
        );
      }

      // Bond counts (preserving multiplicity for complexes with multiple bonds of the same type)
      for (const [bondKey, count] of info.bondCounts) {
        bondCounters.set(
          bondKey,
          (bondCounters.get(bondKey) ?? 0) + concentration * count,
        );
      }
    }

    // Normalize state fractions per component site
    const stateFractions = new Map<string, number>();
    for (const [key, count] of stateCounters) {
      const tildeIdx = key.indexOf('~');
      const compKey = tildeIdx === -1 ? key : key.slice(0, tildeIdx);
      const total = compTotalForState.get(compKey) ?? 0;
      stateFractions.set(key, total > 0 ? Math.min(1, count / total) : 0);
    }

    // Normalize bond occupancy against total bound + unbound endpoint site abundance
    const bondOccupancy = new Map<string, number>();
    for (const [key, count] of bondCounters) {
      const dashIdx = key.indexOf('--');
      const siteA = dashIdx === -1 ? key : key.slice(0, dashIdx);
      const siteB = dashIdx === -1 ? key : key.slice(dashIdx + 2);
      const molA = siteA.includes('.') ? siteA.slice(0, siteA.indexOf('.')) : siteA;
      const molB = siteB.includes('.') ? siteB.slice(0, siteB.indexOf('.')) : siteB;

      const totalA = componentAbundance.get(siteA) ?? moleculeAbundance.get(molA) ?? 0;
      const totalB = componentAbundance.get(siteB) ?? moleculeAbundance.get(molB) ?? 0;

      // Homotypic bonds (A.b--A.b) occupy two identical sites per bond
      const occupiedSites = siteA === siteB ? count * 2 : count;
      const denominator = siteA === siteB ? totalA : Math.max(totalA, totalB);
      bondOccupancy.set(key, denominator > 0 ? Math.min(1, occupiedSites / denominator) : 0);
    }

    return { time, moleculeAbundance, stateFractions, bondOccupancy };
  });
}

interface SpeciesInfo {
  moleculeCounts: Map<string, number>;
  componentCounts: Map<string, number>; // "Mol.Comp" -> count in species
  states: string[];                     // "Mol.Comp~State" entries
  bondCounts: Map<string, number>;      // "Mol1.Comp1--Mol2.Comp2" -> count in species
}

function parseSpeciesInfo(headers: string[]): Array<SpeciesInfo | null> {
  return headers.map(header => {
    try {
      const sanitize = (name: string) => {
        const dotIdx = name.indexOf('.');
        return dotIdx === -1 ? name : name.slice(0, dotIdx);
      };
      const graphs = parseSpeciesGraphs([header]);
      if (graphs.length === 0) return null;

      const moleculeCounts = new Map<string, number>();
      const componentCounts = new Map<string, number>();
      const states: string[] = [];
      const bondCounts = new Map<string, number>();

      for (const graph of graphs) {
        graph.molecules.forEach((mol, molIdx) => {
          if (mol.name === '0') return;
          const molName = sanitize(mol.name);
          moleculeCounts.set(molName, (moleculeCounts.get(molName) ?? 0) + 1);

          mol.components.forEach((comp, compIdx) => {
            const compKey = `${molName}.${comp.name}`;
            componentCounts.set(compKey, (componentCounts.get(compKey) ?? 0) + 1);

            if (comp.state && comp.state !== '?' && comp.state !== '*') {
              states.push(`${compKey}~${comp.state}`);
            }

            const partnerKeys = graph.adjacency.get(`${molIdx}.${compIdx}`);
            if (!partnerKeys || partnerKeys.length === 0) return;

            for (const partnerKey of partnerKeys) {
              const dotIdx = partnerKey.indexOf('.');
              const partnerMolIdx = Number.parseInt(dotIdx === -1 ? partnerKey : partnerKey.slice(0, dotIdx), 10);
              const partnerCompIdx = Number.parseInt(dotIdx === -1 ? 'NaN' : partnerKey.slice(dotIdx + 1), 10);

              if (
                Number.isNaN(partnerMolIdx) ||
                Number.isNaN(partnerCompIdx) ||
                partnerMolIdx < molIdx ||
                (partnerMolIdx === molIdx && partnerCompIdx <= compIdx)
              ) {
                continue;
              }

              const partnerMol = graph.molecules[partnerMolIdx];
              const partnerComp = partnerMol?.components[partnerCompIdx];
              if (!partnerMol || !partnerComp || partnerMol.name === '0') continue;

              const a = compKey;
              const b = `${sanitize(partnerMol.name)}.${partnerComp.name}`;
              const bondKey = [a, b].sort().join('--');
              bondCounts.set(bondKey, (bondCounts.get(bondKey) ?? 0) + 1);
            }
          });
        });
      }

      return { moleculeCounts, componentCounts, states, bondCounts };
    } catch {
      return null;
    }
  });
}
