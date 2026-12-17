/**
 * Handler for 'parse' and 'atomize' worker messages.
 *
 * Extracted from bnglWorker.ts to keep the main worker file manageable.
 * Each handler receives the message id, payload, and a shared WorkerContext
 * so it never depends on worker-level globals.
 */

import type { BNGLModel, WorkerResponse, SerializedWorkerError } from '../../types';
import { parseBNGL as parseBnglModel } from '../parseBNGL';
import {
  resolveCompartmentVolumes,
  requiresCompartmentResolution,
} from '../bngl/CompartmentResolver';
import { inspectAndValidateWithBng3, sbmlToBnglWithBng3, Bng3UnsupportedSbmlError } from '../bng3Loader';
import type { JobState } from './types';

// ---- Shared context contract ------------------------------------------------


export interface WorkerContext {
  postMessage: (msg: any) => void;
  registerJob: (id: number) => void;
  markJobComplete: (id: number) => void;
  ensureNotCancelled: (id: number) => void;
  serializeError: (error: unknown) => SerializedWorkerError;
  workerVerboseLog: (...args: any[]) => void;
}

// ---- Internal helpers -------------------------------------------------------

async function parseBNGL(
  jobId: number,
  bnglCode: string,
  ctx: WorkerContext,
): Promise<BNGLModel> {
  ctx.ensureNotCancelled(jobId);
  ctx.workerVerboseLog('[Worker-Debug] parseBNGL called for job', jobId);

  const model = parseBnglModel(bnglCode);
  const resolved = requiresCompartmentResolution(model)
    ? await resolveCompartmentVolumes(model)
    : model;

  if (typeof bnglCode === 'string' && bnglCode.trim().length > 0) {
    await inspectAndValidateWithBng3(bnglCode, resolved.name ?? 'inline.bngl');
  }

  return resolved;
}

// ---- Handlers ---------------------------------------------------------------

export async function handleParse(
  id: number,
  payload: unknown,
  _jobStates: Map<number, JobState>,
  ctx: WorkerContext,
): Promise<void> {
  ctx.registerJob(id);
  try {
    const code = typeof payload === 'string' ? payload : '';
    const model = await parseBNGL(id, code, ctx);
    const response: WorkerResponse = { id, type: 'parse_success', payload: model };
    ctx.postMessage(response);
  } catch (error) {
    console.error(`[Worker] Parse error for job ${id}:`, error);
    const response: WorkerResponse = {
      id,
      type: 'parse_error',
      payload: ctx.serializeError(error),
    };
    ctx.postMessage(response);
  } finally {
    ctx.markJobComplete(id);
  }
}

export async function handleAtomize(
  id: number,
  payload: unknown,
  _jobStates: Map<number, JobState>,
  ctx: WorkerContext,
): Promise<void> {
  ctx.workerVerboseLog(`[Worker] Received atomize request ${id}`);
  ctx.registerJob(id);
  try {
    const sbmlXml = typeof payload === 'string' ? payload : '';
    if (!sbmlXml.trim()) {
      throw new Error('SBML XML input is empty');
    }
    const imported = await sbmlToBnglWithBng3({ sbmlXml, atomize: false, sourceName: 'model.sbml' });
    const response: WorkerResponse = {
      id,
      type: 'atomize_success',
      payload: {
        success: true,
        bngl: imported.bnglSource,
        warnings: imported.warnings,
        diagnostics: imported.diagnostics,
        provenance: imported.provenance,
      } as unknown as import('../../types').AtomizerResult,
    };
    ctx.postMessage(response);
  } catch (error) {
    if (error instanceof Bng3UnsupportedSbmlError) {
      const response: WorkerResponse = {
        id,
        type: 'atomize_success',
        payload: {
          success: false,
          bngl: '',
          error: error.message,
          code: error.code,
          status: error.status,
          unsupportedPackages: error.unsupportedPackages,
          nativeRouteHint: error.nativeRouteHint,
          diagnostics: error.diagnostics,
        } as unknown as import('../../types').AtomizerResult,
      };
      ctx.postMessage(response);
    } else {
      console.error(`[Worker] Atomize error for job ${id}:`, error);
      const response: WorkerResponse = {
        id,
        type: 'atomize_error',
        payload: ctx.serializeError(error),
      };
      ctx.postMessage(response);
    }
  } finally {
    ctx.markJobComplete(id);
  }
}
