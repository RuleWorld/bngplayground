import { ToolArgs, ToolResult, ValidateModelResult, MCPErrorResult } from '../types/index.js';
import { validateModelArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, parseModelOrThrow, validateModel } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeValidate, getBng3NodeProvenance } from '../bng3NodeClient.js';

export async function handleValidateModel(args: ToolArgs): Promise<ToolResult<ValidateModelResult | MCPErrorResult>> {
    try {
        const parsedArgs = parseArgs('validate_model', validateModelArgsSchema, args);
        let bng3Val;
        try {
            bng3Val = await bng3NodeValidate(parsedArgs.code);
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const result: ValidateModelResult = {
                valid: false,
                parseSuccess: false,
                parseErrors: [{ line: 1, column: 0, message: msg }],
                errors: [{
                    source: 'parse',
                    code: 'PARSE_ERROR',
                    severity: 'error',
                    message: msg,
                }],
                warnings: [],
                info: [],
                summary: { errors: 1, warnings: 0, info: 0 },
                nfsim: null,
            };
            return createToolResult(result);
        }

        const model = parseModelOrThrow(parsedArgs.code);
        const baseValidation = validateModel(model, parsedArgs.include_nfsim ?? true);
        if (!bng3Val.valid) {
            for (const diag of bng3Val.diagnostics ?? []) {
                if (diag.severity === 'error') {
                    baseValidation.errors.push({
                        source: 'model',
                        code: diag.code || 'BNG3_VALIDATION_ERROR',
                        severity: 'error',
                        message: diag.message,
                    });
                } else if (diag.severity === 'warning') {
                    baseValidation.warnings.push({
                        source: 'model',
                        code: diag.code || 'BNG3_VALIDATION_WARNING',
                        severity: 'warning',
                        message: diag.message,
                    });
                }
            }
            baseValidation.valid = baseValidation.errors.length === 0;
            baseValidation.summary.errors = baseValidation.errors.length;
            baseValidation.summary.warnings = baseValidation.warnings.length;
        }
        return createToolResult({
            ...baseValidation,
            nfBackendSupported: bng3Val.nf_backend_supported,
            networkBackendSupported: bng3Val.network_backend_supported,
            provenance: await getBng3NodeProvenance(),
        } as ValidateModelResult);
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
