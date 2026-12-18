# Quick Start

Getting started with BioNetGen Playground is quick and easy.

## Live Playground

The easiest way to use the playground is at:
**[ruleworld.github.io/bngplayground](https://ruleworld.github.io/bngplayground)**

## Fast Workflow

1. **Pick a model**: Select one from the **Example Gallery** (top-right).
2. **Edit and Parse**: Modify the BNGL in the editor and click **Parse** or press **Ctrl+S**.
3. **Run Simulation**: Select your simulation method (ODE, SSA, PLA, PSA, or NFsim) and click **Simulate**.
4. **Explore Results**: Switch between the **Time Courses**, **Parameter Scan**, **Regulatory Graph**, and **Contact Map** tabs.

## Running Locally

If you'd like to run or build the playground on your local machine:

1. **Install dependencies**:
   ```bash
   npm install
   ```
2. **Build and Start**:
   ```bash
   npm run build:quick   # Fast production build (or `npm run build` to also regenerate semantic embeddings)
   npm run build:verify  # Verify dist/bng3/ SHA-256 digests against src/config/bng3-wasm-manifest.json
   npm run dev
   ```
3. **Visit local environment**:
   Open your browser to `http://localhost:3000/bngplayground/` (configured by `base: process.env.VITE_BASE_PATH || '/bngplayground/'` in `vite.config.ts`).

### Engine & WASM Architecture
- All scientific computation runs via prebuilt upstream **RuleWorld/BNG3 WebAssembly** modules (`bng3_finite.wasm`, `bng3_nf.wasm`, `bng3_interchange.wasm`) stored in `public/bng3/`.
- The TypeScript bridge and runtime SHA-256 manifest verification live in `services/bng3Loader.ts`, `services/bng3/HostContract.ts`, and `services/bnglWorker.ts`.
- Upstream BNG3 C++ / Emscripten builds are maintained in `RuleWorld/BNG3`; no local Emscripten toolchain is required to run or build the playground.
