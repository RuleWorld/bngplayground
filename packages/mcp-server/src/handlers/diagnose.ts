import { ToolArgs, ToolResult } from '../types/index.js';
import { diagnoseArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow, validateModel } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeAnalyze, getBng3NodeProvenance } from '../bng3NodeClient.js';

export async function handleDiagnose(args: ToolArgs): Promise<ToolResult<any>> {
    try {
        const parsedArgs = parseArgs('diagnose', diagnoseArgsSchema, args);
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
