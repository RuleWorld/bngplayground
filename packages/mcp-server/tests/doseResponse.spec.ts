import { describe, expect, it, vi } from 'vitest';
import { handleDoseResponse } from '../src/handlers/doseResponse.js';
import * as bng3Client from '../src/bng3NodeClient.js';

vi.mock('../src/bng3NodeClient.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/bng3NodeClient.js')>();
  return {
    ...original,
    bng3NodeParameterScan: vi.fn(original.bng3NodeParameterScan),
    bng3NodeSimulate: vi.fn(original.bng3NodeSimulate),
  };
});

const SATURATION_MODEL = `begin model
begin parameters
  L_total  10.0
  kf       0.1
  kr       0.5
  R_total  100
end parameters
begin molecule types
  L(r)
  R(l)
end molecule types
begin seed species
  L(r)  L_total
  R(l)  R_total
end seed species
begin observables
  Molecules  Bound   L(r!1).R(l!1)
  Molecules  FreeR   R(l)
end observables
begin reaction rules
  L(r) + R(l) <-> L(r!1).R(l!1)  kf, kr
end reaction rules
end model
`;

describe('dose_response handler', () => {
    it('produces a response curve with at least nPoints entries', async () => {
        const result = await handleDoseResponse({
            code: SATURATION_MODEL,
            input_parameter: 'L_total',
            input_min: 0.1,
            input_max: 1000,
            observables: ['Bound'],
            n_points: 20,
            log_scale: true,
        });

        const body = JSON.parse(result.content[0].text);
        expect(body.inputParameter).toBe('L_total');
        expect(Array.isArray(body.curves)).toBe(true);
        expect(body.curves.length).toBe(1);
        expect(body.curves[0].observable).toBe('Bound');
        expect(body.curves[0].doses.length).toBe(20);
        expect(body.curves[0].responses.length).toBe(20);
    }, 30000);

    it('rejects unknown input_parameter with a structured error', async () => {
        const result = await handleDoseResponse({
            code: SATURATION_MODEL,
            input_parameter: 'NotARealParam',
            input_min: 0.1,
            input_max: 10,
            observables: ['Bound'],
        });

        const body = JSON.parse(result.content[0].text);
        expect(body.error ?? body.message ?? JSON.stringify(body)).toMatch(/not declared|not.*model\.parameters/i);
    });

    it('rejects inverted dose range', async () => {
        const result = await handleDoseResponse({
            code: SATURATION_MODEL,
            input_parameter: 'L_total',
            input_min: 100,
            input_max: 1,
            observables: ['Bound'],
        });

        const body = JSON.parse(result.content[0].text);
        expect(body.error ?? body.message ?? JSON.stringify(body)).toMatch(/input_min.*less than|strictly less/i);
    });

    it('returns monotonically non-decreasing response for saturation binding', async () => {
        const result = await handleDoseResponse({
            code: SATURATION_MODEL,
            input_parameter: 'L_total',
            input_min: 0.1,
            input_max: 1000,
            observables: ['Bound'],
            n_points: 15,
            log_scale: true,
        });

        const body = JSON.parse(result.content[0].text);
        const responses: number[] = body.curves[0].responses;
        for (let i = 1; i < responses.length; i++) {
            expect(responses[i]).toBeGreaterThanOrEqual(responses[i - 1] - 0.1);
        }
        expect(responses.at(-1)!).toBeGreaterThan(responses[0] + 10);
    }, 30000);

    it('matches exact-RHS root finding to long ODE runs across doses', async () => {
        const shared = {
            code: SATURATION_MODEL,
            input_parameter: 'L_total',
            input_min: 0.1,
            input_max: 1000,
            observables: ['Bound'],
            n_points: 3,
            log_scale: true,
        };
        const [rootResult, simulationResult] = await Promise.all([
            handleDoseResponse(shared),
            handleDoseResponse({ ...shared, method: 'simulate', t_end: 5000 }),
        ]);
        const root = JSON.parse(rootResult.content[0].text);
        const simulated = JSON.parse(simulationResult.content[0].text);
        expect(root.curves[0].responses).toHaveLength(3);
        expect(simulated.curves[0].responses).toHaveLength(3);
        for (let index = 0; index < 3; index++) {
            expect(root.curves[0].responses[index]).toBeCloseTo(simulated.curves[0].responses[index], 0);
        }
    }, 30000);

      it('supports simulate method and returns non-empty curves', async () => {
        const result = await handleDoseResponse({
          code: SATURATION_MODEL,
          input_parameter: 'L_total',
          input_min: 0.1,
          input_max: 1000,
          observables: ['Bound'],
          method: 'simulate',
          n_points: 12,
          t_end: 100,
          log_scale: true,
        });

        const body = JSON.parse(result.content[0].text);
        expect(body.methodUsed).toBe('simulate');
        expect(body.curves[0].doses.length).toBeGreaterThan(0);
        expect(body.curves[0].responses.length).toBe(body.curves[0].doses.length);
        expect(body.curves[0].responses.at(-1)!).toBeGreaterThan(body.curves[0].responses[0] + 1);
      }, 30000);

    it('rejects empty or blank code input', async () => {
        const result = await handleDoseResponse({
            code: '   ',
            input_parameter: 'L_total',
            input_min: 0.1,
            input_max: 10,
            observables: ['Bound'],
        });

        const body = JSON.parse(result.content[0].text);
        expect(body.error).toMatch(/must be a non-empty string/i);
    });

    it('returns structured error when both scan and fallback simulation fail to produce points', async () => {
        const spyScan = vi.mocked(bng3Client.bng3NodeParameterScan);
        const spySim = vi.mocked(bng3Client.bng3NodeSimulate);

        spyScan.mockRejectedValueOnce(new Error('Steady-state scan failed'));
        spySim.mockRejectedValue(new Error('Simulation failed'));

        const result = await handleDoseResponse({
            code: SATURATION_MODEL,
            input_parameter: 'L_total',
            input_min: 0.1,
            input_max: 10,
            observables: ['Bound'],
            n_points: 3,
        });

        spySim.mockReset();

        const body = JSON.parse(result.content[0].text);
        expect(body.error).toMatch(/failed to converge/i);
    });
});
