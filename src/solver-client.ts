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

export function resetSolver(): void {
  if (worker) {
    worker.onmessage = null;
    worker.onerror = null;
    worker.terminate();
  }
  worker = undefined;
  for (const entry of pending.values()) entry.reject(Error('計算を取り消しました。'));
  pending.clear();
}

function request<T>(op: Operation, presetId: string, state?: PublicState): Promise<T> {
  if (!worker) {
    worker = new Worker(new URL('./solver.worker.ts', import.meta.url), { type: 'module' });
    const createdWorker = worker;
    worker.onmessage = ({ data }: MessageEvent<{ id: number; result?: T; error?: string; userDetail?: string }>) => {
      if (worker !== createdWorker) return;
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      if (data.error !== undefined) entry.reject(new SolverError(data.error, data.userDetail ?? ''));
      else entry.resolve(data.result);
    };
    worker.onerror = (event) => {
      if (worker !== createdWorker) return;
      const error = Error(event.message || 'Solver worker failed');
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
      worker?.terminate();
      worker = undefined;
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
