import {
  generatePKModel,
  type PKModelType,
} from '../../../../services/analysis/pkpd/PKTemplates.ts';
import {
  generateDosingSchedule,
  dosingToSimulationPhases,
  type StandardDosingConfig,
} from '../../../../services/analysis/pkpd/DosingSchedule.ts';
import {
  generatePopulation,
  populationSimulation,
  summarizePopulationParameters,
} from '../../../../services/analysis/pkpd/VirtualPopulation.ts';
import type { ToolArgs, ToolResult } from '../types/index.js';
import {
  createToolResult,
  parseArgs,
  parseModelOrThrow,
} from '../services/engine.js';
import { pkpdArgsSchema } from '../schemas/index.js';
import { structureError } from '../services/errors.js';
import { bng3NodeAnalyze, bng3NodeSimulate } from '../bng3NodeClient.js';

function normalizePKModelType(type?: string): PKModelType {
  if (!type) return 'one_compartment_iv';
  switch (type.toLowerCase()) {
    case '1cmt':
    case '1cmt_iv':
    case 'one_compartment':
    case 'one_compartment_iv':
      return 'one_compartment_iv';
    case '1cmt_oral':
    case 'one_compartment_oral':
      return 'one_compartment_oral';
    case '2cmt':
    case '2cmt_iv':
    case 'two_compartment':
    case 'two_compartment_iv':
      return 'two_compartment_iv';
    case '2cmt_oral':
    case 'two_compartment_oral':
      return 'two_compartment_oral';
    case '3cmt':
    case 'three_compartment':
      return 'three_compartment';
    case 'tmdd':
      return 'tmdd';
    case 'pbpk':
    case 'pbpk_minimal':
      return 'pbpk_minimal';
    default:
      return type as PKModelType;
  }
}

function normalizeRoute(route?: string): StandardDosingConfig['route'] {
  if (!route) return 'iv_bolus';
  switch (route.toLowerCase()) {
    case 'iv':
    case 'iv_bolus':
    case 'bolus':
      return 'iv_bolus';
    case 'infusion':
    case 'iv_infusion':
      return 'iv_infusion';
    case 'oral':
    case 'po':
      return 'oral';
    case 'sc':
    case 'subcut':
    case 'subcutaneous':
      return 'subcutaneous';
    default:
      return route as StandardDosingConfig['route'];
  }
}

export async function handlePKPD(args: ToolArgs): Promise<ToolResult<any>> {
  try {
    const parsedArgs = parseArgs('pkpd', pkpdArgsSchema, args);

    switch (parsedArgs.action) {
      case 'generate_model': {
        const modelType = normalizePKModelType(parsedArgs.model_type);
        const route = normalizeRoute(parsedArgs.route);
        const result = generatePKModel({
          type: modelType,
          drugName: parsedArgs.drug_name || 'Drug',
          route,
          parameters: parsedArgs.dose ? { Dose: parsedArgs.dose } : undefined,
        });
        return createToolResult({
          bnglCode: result.bnglCode,
          parameterDescriptions: result.parameterDescriptions,
          observableDescriptions: result.observableDescriptions,
          suggestedDosing: result.suggestedDosing,
          technical: `Generated ${modelType} PK model for ${parsedArgs.drug_name || 'Drug'} via ${route}.`,
          biological: 'BNGL model generated with compartmental PK. Drug disposition modeled as rule-based molecular interactions.',
          strategic: 'Use the generated BNGL code directly in the editor. Modify parameters or add PD components as needed.',
        });
      }

      case 'simulate_dosing': {
        if (!parsedArgs.code) throw new Error('code is required for simulate_dosing');
        const model = parseModelOrThrow(parsedArgs.code);

        const route = normalizeRoute(parsedArgs.route);
        const dose = parsedArgs.dose || 100;
        const regimen = generateDosingSchedule({
          route,
          dose,
          interval: parsedArgs.dosing_interval,
          nDoses: parsedArgs.n_doses || 1,
        });

        const tEnd = regimen.events.length > 1
          ? regimen.events[regimen.events.length - 1].time + (parsedArgs.dosing_interval || 24) * 2
          : 48;

        const { phases, concentrationChanges } = dosingToSimulationPhases(regimen, tEnd, 500, 'ode');
        const targetSpecies = (
          route === 'oral'
            ? model.species.find((s) => /gut|depot|absorption/i.test(s.name))?.name
            : model.species.find((s) => /central|plasma|drug/i.test(s.name))?.name
        ) ?? model.species[0]?.name ?? 'Drug()';

        const strippedSource = parsedArgs.code
          .replace(/begin\s+actions[\s\S]*?end\s+actions/gi, '')
          .replace(/^\s*(?:generate_network|simulate(?:_ode|_ssa|_nf)?|setConcentration|addConcentration|setParameter)\s*\([^\n]*\)\s*$/gim, '')
          .trim();

        const actionLines: string[] = ['begin actions', '  generate_network({overwrite=>1})'];
        for (let idx = 0; idx < phases.length; idx++) {
          const ph = phases[idx];
          const contPart = ph.continue ? ',continue=>1' : '';
          actionLines.push(
            `  simulate({method=>"ode",t_end=>${ph.t_end},n_steps=>${ph.n_steps ?? 500}${contPart}})`,
          );
          const changesAfter = concentrationChanges.filter((c) => c.afterPhaseIndex === idx);
          for (const ch of changesAfter) {
            actionLines.push(`  addConcentration("${targetSpecies}", ${ch.value})`);
          }
        }
        actionLines.push('end actions');
        const dosedBngl = `${strippedSource}\n${actionLines.join('\n')}\n`;

        const simResults = await bng3NodeSimulate(dosedBngl, { authoredActions: true });
        const obsName = parsedArgs.observable || simResults.headers.find((h) => h !== 'time') || '';
        const times = simResults.data.map((r) => r.time);
        const concentrations = simResults.data.map((r) => Number(r[obsName] ?? 0));
        const ncaRes = await bng3NodeAnalyze<{
          cmax: number;
          tmax: number;
          auc0Last: number;
          auc0Inf: number;
          lambdaZ: number;
          tHalf: number;
          mrt: number;
          clF: number;
        }>('nca', parsedArgs.code, {
          times,
          concentrations,
          dose,
          observable: obsName,
        });
        const metrics = {
          Cmax: Number(ncaRes.cmax ?? 0),
          Tmax: Number(ncaRes.tmax ?? 0),
          AUC_0_t: Number(ncaRes.auc0Last ?? 0),
          AUC_0_inf: Number(ncaRes.auc0Inf ?? 0),
          halfLife: Number(ncaRes.tHalf ?? 0),
          clearance: Number(ncaRes.clF ?? 0),
          Vss: 0,
          MRT: Number(ncaRes.mrt ?? 0),
        };

        return createToolResult({
          results: { headers: simResults.headers, nTimePoints: simResults.data.length },
          metrics,
          dosing: regimen,
          provenance: simResults.provenance,
          technical: `Simulated ${regimen.events.length} dose(s) over ${tEnd} hours. Cmax=${metrics.Cmax.toPrecision(4)}, t\u00BD=${metrics.halfLife.toPrecision(4)} hr.`,
          biological: `Peak concentration ${metrics.Cmax.toPrecision(4)} reached at ${metrics.Tmax.toPrecision(3)} hr. AUC=${metrics.AUC_0_inf.toPrecision(4)} mg\u00B7hr/L.`,
          strategic: 'Adjust dosing schedule parameters (interval, number of doses) to optimize the PK profile.',
        });
      }

      case 'compute_metrics': {
        if (!parsedArgs.code) throw new Error('code is required for compute_metrics');
        const simResults = await bng3NodeSimulate(parsedArgs.code, {
          method: 'ode',
          t_end: 200,
          n_steps: 500,
        });
        const obsName = parsedArgs.observable || simResults.headers.find((h) => h !== 'time') || '';
        const times = simResults.data.map((r) => r.time);
        const concentrations = simResults.data.map((r) => Number(r[obsName] ?? 0));
        const dose = parsedArgs.dose || 100;
        const ncaRes = await bng3NodeAnalyze<{
          cmax: number;
          tmax: number;
          auc0Last: number;
          auc0Inf: number;
          lambdaZ: number;
          tHalf: number;
          mrt: number;
          clF: number;
          vzF: number;
          vss: number;
          timeAboveMic: number;
          terminalPhaseValid: boolean;
        }>('nca', parsedArgs.code, {
          times,
          concentrations,
          dose,
          observable: obsName,
        });
        const metrics = {
          Cmax: Number(ncaRes.cmax ?? 0),
          Tmax: Number(ncaRes.tmax ?? 0),
          AUC_0_t: Number(ncaRes.auc0Last ?? 0),
          AUC_0_inf: Number(ncaRes.auc0Inf ?? 0),
          halfLife: Number(ncaRes.tHalf ?? 0),
          clearance: Number(ncaRes.clF ?? 0),
          Vss: Number(ncaRes.vss ?? 0),
          MRT: Number(ncaRes.mrt ?? 0),
        };
        const nca = {
          ...metrics,
          lambda_z: Number(ncaRes.lambdaZ ?? 0),
          AUC_0_last: Number(ncaRes.auc0Last ?? 0),
          CL: Number(ncaRes.clF ?? 0),
          Vz: Number(ncaRes.vzF ?? 0),
          terminalPhaseValid: Boolean(ncaRes.terminalPhaseValid),
        };

        return createToolResult({
          metrics,
          nca,
          technical: 'NCA analysis complete via BNG3.',
          biological: `t½=${metrics.halfLife.toPrecision(4)} hr, CL=${metrics.clearance.toPrecision(4)} L/hr.`,
        });
      }

      case 'population_simulation': {
        if (!parsedArgs.code) throw new Error('code is required for population_simulation');
        const nPatients = parsedArgs.n_patients || 100;
        const popModel = parseModelOrThrow(parsedArgs.code);
        const population = generatePopulation({
          nPatients,
          parameters: Object.keys(popModel.parameters || {}).map((name) => ({
            name,
            distribution: 'log_normal' as const,
            mean: popModel.parameters[name],
            cv: 0.3,
          })),
        });

        const obsName = parsedArgs.observable || popModel.observables?.[0]?.name || popModel.species?.[0]?.name || 'time';

        const popSimResult = await populationSimulation(
          parsedArgs.code,
          population,
          obsName,
          async (code: string, paramOverrides: Record<string, number>) => {
            const sim = await bng3NodeSimulate(code, {
              method: 'ode',
              t_end: 200,
              n_steps: 100,
              parameterOverrides: paramOverrides,
              includeSpeciesData: false,
              includeExpandedNetwork: false,
            });
            return { headers: sim.headers, data: sim.data };
          },
        );

        return createToolResult({
          nPatients: population.length,
          parameterSummary: summarizePopulationParameters(population),
          simulationSummary: popSimResult.summary,
          technical: `Generated and simulated ${nPatients} virtual patients with log-normal PK parameter distributions (CV=30%).`,
          biological: 'Virtual patient population captures inter-individual variability in drug disposition.',
          strategic: 'Run population simulation to predict the range of PK exposures across a patient population.',
        });
      }

      default:
        throw new Error(`Unknown action: ${(parsedArgs as { action: string }).action}`);
    }
  } catch (error: unknown) {
    return createToolResult(structureError(error instanceof Error ? error : new Error(String(error), { cause: error })));
  }
}
