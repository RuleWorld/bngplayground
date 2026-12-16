import { ToolArgs, ToolResult, ParameterScanResult, MCPErrorResult } from '../types/index.js';
import { parameterScanArgsSchema } from '../schemas/index.js';
import { createToolResult, parseArgs, applyNetworkOptions, parseModelOrThrow, buildSimulationOptions, assertScannableParameter } from '../services/engine.js';
import { structureError } from '../services/errors.js';
import { bng3NodeParameterScan } from '../bng3NodeClient.js';

export async function handleParameterScan(args: ToolArgs): Promise<ToolResult<ParameterScanResult | MCPErrorResult>> {
  try {
    const parsedArgs = parseArgs('parameter_scan', parameterScanArgsSchema, args);

    const baseModel = applyNetworkOptions(parseModelOrThrow(parsedArgs.code), parsedArgs);
    assertScannableParameter(baseModel, parsedArgs.parameter);
    if (parsedArgs.parameter2 !== undefined) {
      assertScannableParameter(baseModel, parsedArgs.parameter2);
    }
    if (!Array.isArray(baseModel.observables) || baseModel.observables.length === 0) {
      throw new Error('Model must define at least one observable for parameter_scan.');
    }

    const simulationOptions = buildSimulationOptions(parsedArgs);

    const scanResult = await bng3NodeParameterScan(parsedArgs.code, {
      parameter: parsedArgs.parameter,
      start: parsedArgs.start,
      end: parsedArgs.end,
      steps: parsedArgs.steps,
      logarithmic: parsedArgs.logarithmic,
      parameter2: parsedArgs.parameter2,
      start2: parsedArgs.start2,
      end2: parsedArgs.end2,
      steps2: parsedArgs.steps2,
      logarithmic2: parsedArgs.logarithmic2,
      method: simulationOptions.method === 'nf' || simulationOptions.method === 'nfsim' ? 'ode' : simulationOptions.method,
      solver: simulationOptions.solver,
      t_end: simulationOptions.t_end,
      n_steps: simulationOptions.n_steps,
    });

    return createToolResult(scanResult);
  } catch (error) {
    const structured = structureError(error instanceof Error ? error : new Error(String(error), { cause: error }));
    return createToolResult(structured);
  }
}
