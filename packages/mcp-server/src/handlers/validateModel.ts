import { parseBNGLWithANTLR } from '@bngplayground/engine';
import { ToolArgs, ToolResult, ValidateModelResult, MCPErrorResult } from '../types/index.js';
import { validateModelArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, validateModel } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeValidate, getBng3NodeProvenance } from '../bng3NodeClient.js';

export async function handleValidateModel(args: ToolArgs): Promise<ToolResult<ValidateModelResult | MCPErrorResult>> {
    try {
        const parsedArgs = parseArgs('validate_model', validateModelArgsSchema, args);
        const parseResult = parseBNGLWithANTLR(parsedArgs.code);
        if (!parseResult.success || !parseResult.model) {
            const result: ValidateModelResult = {
                valid: false,
                parseSuccess: false,
                parseErrors: parseResult.errors,
                errors: parseResult.errors.map((error: any) => ({
                    source: 'parse',
                    code: 'PARSE_ERROR',
                    severity: 'error',
                    message: `line ${error.line}:${error.column} ${error.message}`,
                })),
                warnings: [],
                info: [],
                summary: {
                    errors: parseResult.errors.length,
                    warnings: 0,
                    info: 0,
                },
                nfsim: null,
            };
            return createToolResult(result);
        }

        const baseValidation = validateModel(parseResult.model, parsedArgs.include_nfsim ?? true);
        try {
            const bng3Val = await bng3NodeValidate(parsedArgs.code);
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
        } catch {
            // Keep base validation if BNG3 validation fails on partial model
        }
        return createToolResult({
            ...baseValidation,
            provenance: await getBng3NodeProvenance(),
        });
    } catch (error) {
        const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
        return createToolResult(structured);
    }
}
