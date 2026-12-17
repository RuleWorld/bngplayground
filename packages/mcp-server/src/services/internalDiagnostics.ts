import { z } from 'zod';
import type { ToolArgs, ToolResult } from '../types/index.js';
import { diagnoseArgsSchema, suggestAnnotationsArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow, validateModel } from './engine.js';
import { structureError } from './errors.js';
import { bng3NodeAnalyze, bng3NodeSimulate, getBng3NodeProvenance } from '../bng3NodeClient.js';
import { analyzeResiduals } from '../../../../services/analysis/AnalyzeResiduals.ts';
import { assessModelMaturity } from '../../../../services/analysis/ModelMaturity.ts';
import { resolveAnnotations, createUniProtResolver } from '../../../../services/bngl/MIRIAMAnnotation.ts';

const analyzeResidualsArgsSchema = z.object({
    code: z.string().describe('BNGL model code'),
    experimental_data: z.array(z.object({
        time: z.number(),
        observables: z.record(z.string(), z.number()),
    })).describe('Experimental data points'),
    parameters: z.record(z.string(), z.number()).optional().describe('Model parameters to use (default: from model)'),
    method: z.enum(['ode', 'ssa']).default('ode').describe('Simulation method'),
    t_end: z.number().positive().optional().describe('End time (default: max experimental time)'),
}).strict();

const assessModelMaturityArgsSchema = z.object({
    code: z.string().describe('BNGL model code'),
    validation_history: z.array(z.object({
        dataset: z.string().describe('Dataset name or identifier'),
        source: z.string().describe('Citation or source'),
        date: z.string().optional().describe('Date of validation'),
        fit_quality: z.enum(['good', 'moderate', 'poor']).optional().describe('Quality of fit'),
    })).optional().describe('History of experimental validations'),
    parameter_sources: z.record(z.string(), z.object({
        source: z.string().describe('Source: "literature", "fit", "assumption", "measurement"'),
        citation: z.string().optional().describe('Citation if from literature'),
        value: z.number().describe('Parameter value'),
        uncertainty: z.number().optional().describe('Uncertainty if measured/fitted'),
    })).optional().describe('Per-parameter provenance information'),
    n_observables: z.number().int().positive().optional().describe('Number of measured observables'),
}).strict();

export async function runQuickDiagnostics(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('diagnose_model', diagnoseArgsSchema, args);
        const model = parseModelOrThrow(parsedArgs.code);
        const validation = validateModel(model, false);
        const [stiffness, provenance] = await Promise.all([
            bng3NodeAnalyze('stiffness', parsedArgs.code),
            getBng3NodeProvenance(),
        ]);

        const totalFactor = (model.reactionRules?.length ?? 0) * model.species.length;
        const potentialComplexity =
            totalFactor > 50000 ? 'very_high' : totalFactor > 5000 ? 'high' : 'normal';

        return createToolResult({
            validation: {
                errors: validation.summary.errors,
                warnings: validation.summary.warnings,
            },
            stiffness,
            estimation: {
                seeds: model.species.length,
                rules: model.reactionRules?.length ?? 0,
                parameters: Object.keys(model.parameters).length,
                potentialComplexity,
            },
            provenance,
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}

export async function runResidualAnalysis(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('diagnose_model', analyzeResidualsArgsSchema, args);
        const tEnd = parsedArgs.t_end ?? Math.max(...parsedArgs.experimental_data.map((d) => d.time));

        const simResult = await bng3NodeSimulate(parsedArgs.code, {
            method: parsedArgs.method ?? 'ode',
            t_end: tEnd,
            n_steps: Math.max(100, parsedArgs.experimental_data.length * 2),
            parameterOverrides: parsedArgs.parameters,
            includeSpeciesData: false,
            includeExpandedNetwork: false,
        });

        const result = analyzeResiduals(
            { headers: simResult.headers ?? [], data: simResult.data },
            parsedArgs.experimental_data,
            tEnd,
        );
        return createToolResult({ ...result, provenance: simResult.provenance });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}

export async function runModelMaturity(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('diagnose_model', assessModelMaturityArgsSchema, args);
        const model = parseModelOrThrow(parsedArgs.code);
        let stiffnessCategory: 'mild' | 'moderate' | 'severe' | 'extreme' = 'mild';
        if ((model.reactionRules?.length ?? 0) > 0 || (model.reactions?.length ?? 0) > 0) {
            const stiff = await bng3NodeAnalyze<{ category?: 'mild' | 'moderate' | 'severe' | 'extreme' }>(
                'stiffness',
                parsedArgs.code,
            );
            if (stiff.category) stiffnessCategory = stiff.category;
        }

        const result = assessModelMaturity(model, {
            validationHistory: parsedArgs.validation_history,
            parameterSources: parsedArgs.parameter_sources,
            nObservables: parsedArgs.n_observables,
            stiffnessCategory,
        });
        return createToolResult(result);
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}

export async function runSuggestAnnotations(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('export_model', suggestAnnotationsArgsSchema, args);
        const model = parseModelOrThrow(parsedArgs.code);

        const moleculeNames = new Set<string>();
        model.moleculeTypes?.forEach((mt) => moleculeNames.add(mt.name));
        model.species?.forEach((s) => {
            const matches = s.name.match(/[A-Za-z_][A-Za-z0-9_]*(?=\(|\.|$)/g);
            matches?.forEach((m) => moleculeNames.add(m));
        });

        const resolver = createUniProtResolver(fetch);
        const annotations = await resolveAnnotations(
            Array.from(moleculeNames),
            resolver,
            parsedArgs.organism ?? 'Homo sapiens',
        );

        return createToolResult({
            annotations,
            count: Object.keys(annotations).length,
            note: 'Annotations found via built-in dictionary and UniProt REST API.',
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
