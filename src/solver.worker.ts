import type { PublicState } from './model';
import { PRESETS } from './presets';

type Request = {
  id: number;
  op: 'recommend' | 'sample';
  presetId: string;
  state?: PublicState;
  backend: 'netwasm' | 'dotnet';
  runtimeUrl: string;
};
type Bridge = { Request: (op: string, json: string) => Promise<string> | string };
type Runtime = {
  bridge: Bridge;
  mount: (path: string, book: Blob) => Promise<void>;
  unmount: (path: string) => void;
};

async function loadRuntime(backend: Request['backend'], url: string): Promise<Runtime> {
  const module = await import(/* @vite-ignore */ url);
  if (backend === 'netwasm') {
    return { bridge: await module.open(), mount: module.mount, unmount: module.unmount };
  }
  const { getAssemblyExports, Module } = await module.dotnet.create();
  const exports = await getAssemblyExports('RunnerBridge');
  const fs = Module.FS;
  fs.mkdirTree('/opening-books');
  return {
    bridge: exports.Program,
    mount: async (path, book) => fs.writeFile(path, new Uint8Array(await book.arrayBuffer())),
    unmount: (path) => fs.unlink(path),
  };
}

let runtime: Runtime | undefined;
const books = new Map<string, 'mounted' | 'validated' | 'retry'>();

async function handle({ id, op, presetId, state, backend, runtimeUrl }: Request): Promise<void> {
  let bookPath: string | undefined;
  let userDetail = '計算に必要なデータを読み込めませんでした。';
  try {
    runtime ??= await loadRuntime(backend, runtimeUrl);
    const preset = op === 'recommend' && PRESETS.find((candidate) => candidate.id === presetId);
    if (preset) {
      bookPath = `/opening-books/${preset.id}-${preset.strategy}-d4.book.json`;
      if (books.get(bookPath) === 'retry') {
        runtime.unmount(bookPath);
        books.delete(bookPath);
      }
      if (!books.has(bookPath)) {
        const response = await fetch(new URL(`..${bookPath}`, runtimeUrl));
        if (!response.ok) {
          userDetail = `計算に必要なデータを取得できませんでした（HTTP ${response.status}）。`;
          throw Error(`Opening book fetch failed: ${presetId} (${response.status})`);
        }
        await runtime.mount(bookPath, await response.blob());
        books.set(bookPath, 'mounted');
      }
    }
    userDetail = '';
    const result = JSON.parse(await runtime.bridge.Request(op, JSON.stringify({ presetId, state })));
    // Complete and inconsistent boards can return without opening the book.
    if (bookPath && result.cell !== null) books.set(bookPath, 'validated');
    self.postMessage({ id, result });
  } catch (error) {
    if (bookPath && books.get(bookPath) === 'mounted') books.set(bookPath, 'retry');
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
      userDetail,
      startupFailed: !runtime,
    });
  }
}

// A single runner processes public states in arrival order.
let queue = Promise.resolve();
// The .NET loader treats a worker with onmessage set as its own internal worker.
self.addEventListener('message', ({ data }: MessageEvent<Request>) => {
  queue = queue.then(() => handle(data));
});
