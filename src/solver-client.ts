import type { Item, PublicState } from './model';
import { SolverError } from './solver-error';

export type Recommendation = {
  cell: number | null;
  valid: boolean;
};

type Operation = 'recommend' | 'sample';
let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();

export function resetSolver(reason: Error = Error('計算を取り消しました。')): void {
  if (worker) {
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  }
  worker = undefined;
  for (const entry of pending.values()) entry.reject(reason);
  pending.clear();
}

function request<T>(op: Operation, presetId: string, state?: PublicState): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' });
    const createdWorker = worker;
    worker.onmessage = ({
      data,
    }: MessageEvent<{ id: number; result?: T; error?: string; userDetail?: string; startupFailed?: boolean }>) => {
      if (worker !== createdWorker) return;
      const entry = pending.get(data.id);
      if (!entry) return;
      if (data.error !== undefined) {
        const error = new SolverError(data.error, data.userDetail ?? '');
        if (data.startupFailed) return resetSolver(error);
        entry.reject(error);
      } else entry.resolve(data.result);
      pending.delete(data.id);
    };
    worker.onerror = (event) => {
      if (worker !== createdWorker) return;
      resetSolver(Error(event.message || 'Solver worker failed'));
    };
  }
  const activeWorker = worker;
  return new Promise<T>((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    const backend = import.meta.env.VITE_RUNNER_BACKEND === 'dotnet' ? 'dotnet' : 'netwasm';
    const runtimePath = backend === 'dotnet' ? '_framework/dotnet.js' : 'browser/NetWasmBridge.mjs';
    const runtimeUrl = new URL(`${import.meta.env.BASE_URL}runner/${runtimePath}`, location.href).href;
    activeWorker.postMessage({ id, op, presetId, state, backend, runtimeUrl });
  });
}

export const recommend = (state: PublicState, presetId: string): Promise<Recommendation> =>
  request('recommend', presetId, state);
export const sample = (presetId: string): Promise<Item[]> => request('sample', presetId);
