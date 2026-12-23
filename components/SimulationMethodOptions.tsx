import React from 'react';
import type { SavedSimulationControls } from '../services/workspace/types';

export interface SimulationMethodOptionsProps {
  method: 'ode' | 'ssa' | 'pla' | 'psa' | 'nf';
  includeInfluence: boolean;
  setIncludeInfluence: (value: boolean) => void;
  ssaSeed: string;
  setSsaSeed: (value: string) => void;
  plaSeed: string;
  setPlaSeed: (value: string) => void;
  poplevel: string;
  setPoplevel: (value: string) => void;
  psaSeed: string;
  setPsaSeed: (value: string) => void;
  solver: string;
  setSolver: (value: string) => void;
  atol: string;
  setAtol: (value: string) => void;
  rtol: string;
  setRtol: (value: string) => void;
  utl: string;
  setUtl: (value: string) => void;
  gml: string;
  setGml: (value: string) => void;
  equilibrate: string;
  setEquilibrate: (value: string) => void;
  nfsimSeed: string;
  setNfsimSeed: (value: string) => void;
  emitControlsUpdate: (patch: Partial<SavedSimulationControls>) => void;
}

const SimulationMethodOptions: React.FC<SimulationMethodOptionsProps> = ({
  method,
  includeInfluence,
  setIncludeInfluence,
  ssaSeed,
  setSsaSeed,
  plaSeed,
  setPlaSeed,
  poplevel,
  setPoplevel,
  psaSeed,
  setPsaSeed,
  solver,
  setSolver,
  atol,
  setAtol,
  rtol,
  setRtol,
  utl,
  setUtl,
  gml,
  setGml,
  equilibrate,
  setEquilibrate,
  nfsimSeed,
  setNfsimSeed,
  emitControlsUpdate,
}) => {
  if (method === 'ssa') {
    return (
      <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
        <div className="flex items-center justify-between gap-3">
          <label htmlFor="sim-influence" className="text-xs font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1 min-w-0">
            <span className="truncate">Track Rule Influence</span>
            <span
              className="cursor-help text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              title="Enables Dynamic Influence Network (DIN) visualization. Disabling this makes SSA significantly faster."
            >
              ⓘ
            </span>
          </label>
          <input
            id="sim-influence"
            type="checkbox"
            checked={includeInfluence}
            onChange={(e) => {
              setIncludeInfluence(e.target.checked);
              emitControlsUpdate({ includeInfluence: e.target.checked });
            }}
            className="w-3.5 h-3.5 shrink-0 text-indigo-600 border-slate-300 dark:border-slate-600 rounded focus:ring-indigo-500"
          />
        </div>
        <div className="text-[10px] text-slate-500 dark:text-slate-400 italic">
          Required for the &quot;Dynamics Graph&quot; visualization.
        </div>
        <div>
          <label
            htmlFor="sim-ssa-seed"
            className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
            title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
          >
            Seed
          </label>
          <input
            id="sim-ssa-seed"
            type="number"
            inputMode="numeric"
            value={ssaSeed}
            onChange={(e) => setSsaSeed(e.target.value)}
            placeholder="Random"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
      </div>
    );
  }

  if (method === 'pla') {
    return (
      <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
        <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">
          <strong>PLA Parameters</strong> - Partitioned-leaping algorithm
        </div>
        <div>
          <label
            htmlFor="sim-pla-seed"
            className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
            title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
          >
            Seed
          </label>
          <input
            id="sim-pla-seed"
            type="number"
            inputMode="numeric"
            value={plaSeed}
            onChange={(e) => setPlaSeed(e.target.value)}
            placeholder="Random"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
        <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 p-2 rounded">
          <strong>Note:</strong> PLA uses partitioned tau-leaping for efficient stochastic simulation.
          It adaptively partitions reactions into exact (SSA) and approximate (tau-leap) groups.
        </div>
      </div>
    );
  }

  if (method === 'psa') {
    return (
      <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
        <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">
          <strong>PSA Parameters</strong> - Hybrid ODE/SSA with adaptive scaling
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="sim-poplevel"
              className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
              title="Population threshold: Species with counts above this value are simulated with scaled propensities (ODE-like), while species below are simulated with exact SSA. Default: 100."
            >
              Pop Level
            </label>
            <input
              id="sim-poplevel"
              type="number"
              inputMode="numeric"
              value={poplevel}
              onChange={(e) => {
                setPoplevel(e.target.value);
                emitControlsUpdate({ poplevel: e.target.value });
              }}
              placeholder="100"
              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>
          <div>
            <label
              htmlFor="sim-psa-seed"
              className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
              title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
            >
              Seed
            </label>
            <input
              id="sim-psa-seed"
              type="number"
              inputMode="numeric"
              value={psaSeed}
              onChange={(e) => setPsaSeed(e.target.value)}
              placeholder="Random"
              className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>
        </div>

        <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 p-2 rounded">
          <strong>Note:</strong> PSA is ideal for models with both high-copy and low-copy species.
          High-copy species are simulated with scaled propensities for efficiency,
          while low-copy species use exact stochastic simulation.
        </div>
      </div>
    );
  }

  if (method === 'ode') {
    return (
      <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
        <div>
          <label htmlFor="sim-solver" className="text-xs font-medium text-slate-700 dark:text-slate-300 mb-1 block">
            Solver Algorithm
          </label>
          <select
            id="sim-solver"
            value={solver}
            onChange={(e) => {
              setSolver(e.target.value);
              emitControlsUpdate({ solver: e.target.value });
            }}
            aria-label="Select solver algorithm"
            className="w-full px-2 py-1.5 text-xs border rounded bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-slate-700 dark:text-slate-200"
          >
            <option value="auto">Auto (recommended)</option>
            <option value="cvode">CVODE (Stiff)</option>
            <option value="cvode_sparse">CVODE Sparse</option>
            <option value="rk4">RK4 (Fixed-step)</option>
          </select>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label htmlFor="sim-atol" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block">atol</label>
            <input
              id="sim-atol"
              type="text"
              value={atol}
              onChange={(e) => {
                setAtol(e.target.value);
                emitControlsUpdate({ atol: e.target.value });
              }}
              placeholder="1e-6"
              className="w-full px-2 py-1 text-xs border rounded bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>
          <div>
            <label htmlFor="sim-rtol" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block">rtol</label>
            <input
              id="sim-rtol"
              type="text"
              value={rtol}
              onChange={(e) => {
                setRtol(e.target.value);
                emitControlsUpdate({ rtol: e.target.value });
              }}
              placeholder="1e-3"
              className="w-full px-2 py-1 text-xs border rounded bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-700 animate-in fade-in slide-in-from-top-2 duration-200">
      <div className="text-xs text-slate-500 dark:text-slate-400 mb-2">
        <strong>NFsim Parameters</strong> - Network-free stochastic simulation
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label
            htmlFor="sim-utl"
            className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
            title="Universal Traversal Limit: Controls pattern matching depth. Higher values allow more complex patterns but may slow simulation. Leave empty for auto-optimization."
          >
            UTL
          </label>
          <input
            id="sim-utl"
            type="number"
            inputMode="numeric"
            value={utl}
            onChange={(e) => {
              setUtl(e.target.value);
              emitControlsUpdate({ utl: e.target.value });
            }}
            placeholder="Auto"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
        <div>
          <label htmlFor="sim-gml" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block flex items-center gap-1 min-w-0">
            GML
            <span
              className="cursor-help text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              title="Global Molecule Limit: Maximum number of molecules in the simulation. Prevents memory exhaustion. Leave empty for default (1,000,000)."
            >
              ⓘ
            </span>
          </label>
          <input
            id="sim-gml"
            type="number"
            inputMode="numeric"
            value={gml}
            onChange={(e) => {
              setGml(e.target.value);
              emitControlsUpdate({ gml: e.target.value });
            }}
            placeholder="1000000"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="sim-equilibrate" className="text-xs text-slate-600 dark:text-slate-400 mb-1 block flex items-center gap-1 min-w-0">
            Equilibrate
            <span
              className="cursor-help text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
              title="Equilibration time: Run simulation for this duration before recording data. Useful for reaching steady state."
            >
              ⓘ
            </span>
          </label>
          <input
            id="sim-equilibrate"
            type="number"
            inputMode="decimal"
            value={equilibrate}
            onChange={(e) => {
              setEquilibrate(e.target.value);
              emitControlsUpdate({ equilibrate: e.target.value });
            }}
            placeholder="0"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
        <div>
          <label
            htmlFor="sim-nfsim-seed"
            className="text-xs text-slate-600 dark:text-slate-400 mb-1 block min-w-0 cursor-help"
            title="Random seed for reproducible stochastic simulations. Leave empty to choose a new random seed for each run."
          >
            Seed
          </label>
          <input
            id="sim-nfsim-seed"
            type="number"
            inputMode="numeric"
            value={nfsimSeed}
            onChange={(e) => setNfsimSeed(e.target.value)}
            placeholder="Random"
            className="w-full rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2 py-1 text-sm text-center text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
          />
        </div>
      </div>

      <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-900/50 p-2 rounded">
        <strong>Note:</strong> NFsim is ideal for models with large or infinite state spaces.
        For small models, ODE or SSA methods may be faster.
      </div>
    </div>
  );
};

export default SimulationMethodOptions;
