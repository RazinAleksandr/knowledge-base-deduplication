/// <reference lib="webworker" />
/**
 * Web Worker that hosts the embedding model so the UI thread never blocks.
 * Protocol: see WorkerRequest / WorkerResponse in embed.ts.
 */
import { loadCoreEmbedder, type CoreEmbedder, type EmbedStatus } from './embed-core.ts';
import type { WorkerRequest, WorkerResponse } from './embed.ts';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let embedder: CoreEmbedder | null = null;

function post(msg: WorkerResponse, transfer: Transferable[] = []) {
  ctx.postMessage(msg, transfer);
}

ctx.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    try {
      const onStatus = (status: EmbedStatus) => post({ type: 'status', status });
      try {
        embedder = await loadCoreEmbedder({ model: msg.model, device: msg.device, dtype: msg.dtype, onStatus });
      } catch (err) {
        if (msg.device !== 'webgpu') throw err;
        // WebGPU unavailable or failed to initialise → fall back to WASM
        embedder = await loadCoreEmbedder({ model: msg.model, device: 'wasm', onStatus });
      }
      post({ type: 'ready', id: embedder.id, dim: embedder.dim });
    } catch (err) {
      post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (msg.type === 'embed') {
    if (!embedder) {
      post({ type: 'error', reqId: msg.reqId, message: 'Embedder is not initialised' });
      return;
    }
    try {
      const vecs = await embedder.embed(msg.texts, (done, total) => post({ type: 'progress', reqId: msg.reqId, done, total }));
      const dim = embedder.dim;
      const flat = new Float32Array(vecs.length * dim);
      vecs.forEach((v, i) => flat.set(v, i * dim));
      post({ type: 'result', reqId: msg.reqId, dim, data: flat }, [flat.buffer]);
    } catch (err) {
      post({ type: 'error', reqId: msg.reqId, message: err instanceof Error ? err.message : String(err) });
    }
  }
};
