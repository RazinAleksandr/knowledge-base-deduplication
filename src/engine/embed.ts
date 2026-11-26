/**
 * createEmbedder — local sentence embeddings with transformers.js, no API key.
 * Browser: the model runs in a Web Worker (embed.worker.ts). Node: in-process, cached under .cache/models.
 */
import type { Device, EmbedStatus } from './embed-core.ts';
import { DEFAULT_MODEL } from './models.ts';

export type { Device, EmbedStatus } from './embed-core.ts';

export type Embedder = {
  id: string;
  dim: number;
  /** L2-normalised vectors, one per input text, in input order */
  embed(texts: string[], onProgress?: (done: number, total: number) => void): Promise<Float32Array[]>;
  /** free the model / terminate the worker */
  dispose?(): void;
};

export interface CreateEmbedderOptions {
  model?: string;
  device?: Device;
  dtype?: 'q8' | 'fp16' | 'fp32';
  onStatus?(s: EmbedStatus): void;
  /** browser only: set false to run on the main thread (debugging) */
  worker?: boolean;
  /** Node only: model cache directory (default: <cwd>/.cache/models or $HELPLINT_CACHE_DIR) */
  cacheDir?: string;
}

// ---- worker protocol (shared with embed.worker.ts)
export type WorkerRequest =
  | { type: 'init'; model: string; device: Device; dtype?: 'q8' | 'fp16' | 'fp32' }
  | { type: 'embed'; reqId: number; texts: string[] };
export type WorkerResponse =
  | { type: 'status'; status: EmbedStatus }
  | { type: 'ready'; id: string; dim: number }
  | { type: 'progress'; reqId: number; done: number; total: number }
  | { type: 'result'; reqId: number; dim: number; data: Float32Array }
  | { type: 'error'; reqId?: number; message: string };

const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

function nodeCacheDir(): string | undefined {
  const p = (globalThis as { process?: { env?: Record<string, string | undefined>; cwd?: () => string } }).process;
  if (!p?.cwd) return undefined;
  return p.env?.HELPLINT_CACHE_DIR || `${p.cwd()}/.cache/models`;
}

export async function createEmbedder(opts: CreateEmbedderOptions = {}): Promise<Embedder> {
  const model = opts.model ?? DEFAULT_MODEL;
  if (isBrowser && opts.worker !== false && typeof Worker !== 'undefined') {
    return createWorkerEmbedder(model, opts);
  }
  const { loadCoreEmbedder } = await import('./embed-core.ts');
  const core = await loadCoreEmbedder({
    model,
    device: opts.device ?? (isBrowser ? 'wasm' : 'cpu'),
    dtype: opts.dtype,
    cacheDir: isBrowser ? undefined : (opts.cacheDir ?? nodeCacheDir()),
    onStatus: opts.onStatus,
  });
  return {
    id: core.id,
    dim: core.dim,
    embed: (texts, onProgress) => core.embed(texts, onProgress),
    dispose: () => void core.dispose(),
  };
}

function createWorkerEmbedder(model: string, opts: CreateEmbedderOptions): Promise<Embedder> {
  const worker = new Worker(new URL('./embed.worker.ts', import.meta.url), { type: 'module' });
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (v: Float32Array[]) => void; reject: (e: Error) => void; onProgress?: (d: number, t: number) => void }
  >();

  return new Promise<Embedder>((resolveInit, rejectInit) => {
    let ready = false;
    worker.onerror = (e) => {
      const err = new Error(e.message || 'Embedding worker crashed');
      if (!ready) rejectInit(err);
      for (const p of pending.values()) p.reject(err);
      pending.clear();
    };
    worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
      const msg = ev.data;
      switch (msg.type) {
        case 'status':
          opts.onStatus?.(msg.status);
          break;
        case 'ready':
          ready = true;
          resolveInit({
            id: msg.id,
            dim: msg.dim,
            embed(texts, onProgress) {
              if (texts.length === 0) return Promise.resolve([]);
              const reqId = nextId++;
              return new Promise<Float32Array[]>((resolve, reject) => {
                pending.set(reqId, { resolve, reject, onProgress });
                worker.postMessage({ type: 'embed', reqId, texts } satisfies WorkerRequest);
              });
            },
            dispose() {
              worker.terminate();
              for (const p of pending.values()) p.reject(new Error('Embedder disposed'));
              pending.clear();
            },
          });
          break;
        case 'progress':
          pending.get(msg.reqId)?.onProgress?.(msg.done, msg.total);
          break;
        case 'result': {
          const p = pending.get(msg.reqId);
          if (!p) break;
          pending.delete(msg.reqId);
          const n = msg.dim > 0 ? msg.data.length / msg.dim : 0;
          const out: Float32Array[] = [];
          for (let i = 0; i < n; i++) out.push(msg.data.subarray(i * msg.dim, (i + 1) * msg.dim));
          p.resolve(out);
          break;
        }
        case 'error': {
          const err = new Error(msg.message);
          if (msg.reqId === undefined) {
            if (!ready) {
              worker.terminate();
              rejectInit(err);
            }
            break;
          }
          const p = pending.get(msg.reqId);
          pending.delete(msg.reqId);
          p?.reject(err);
          break;
        }
      }
    };
    worker.postMessage({
      type: 'init',
      model,
      device: opts.device ?? 'wasm',
      dtype: opts.dtype,
    } satisfies WorkerRequest);
  });
}
