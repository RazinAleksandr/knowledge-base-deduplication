/**
 * The part of the embedder that touches transformers.js. Used in-process by Node (scripts, CLI)
 * and inside the browser Web Worker (embed.worker.ts). Never import this from UI code directly —
 * go through `createEmbedder` in embed.ts so the model stays off the main thread.
 */
import { pipeline, env } from '@huggingface/transformers';
import { MODELS } from './models.ts';

export type Device = 'webgpu' | 'wasm' | 'cpu';

export interface EmbedStatus {
  phase: 'download' | 'load' | 'ready';
  /** percent, 0..100 */
  progress?: number;
  file?: string;
}

export interface CoreOptions {
  model: string;
  device: Device;
  dtype?: 'q8' | 'fp16' | 'fp32';
  cacheDir?: string;
  onStatus?: (s: EmbedStatus) => void;
}

type Extractor = (texts: string[], opts: { pooling: 'mean' | 'cls'; normalize: boolean }) => Promise<{
  data: Float32Array;
  dims: number[];
}>;

export interface CoreEmbedder {
  id: string;
  dim: number;
  embed(texts: string[], onProgress?: (done: number, total: number) => void): Promise<Float32Array[]>;
  dispose(): Promise<void>;
}

export async function loadCoreEmbedder(opts: CoreOptions): Promise<CoreEmbedder> {
  const info = MODELS[opts.model];
  const pooling = info?.pooling ?? 'mean';
  const prefix = info?.prefix ?? (/\be5\b|-e5-/i.test(opts.model) ? 'query: ' : '');
  if (opts.cacheDir) env.cacheDir = opts.cacheDir;
  const dtype = opts.dtype ?? (opts.device === 'webgpu' ? 'fp32' : 'q8');

  let downloading = false;
  opts.onStatus?.({ phase: 'load', progress: 0 });
  const extractor = (await pipeline('feature-extraction', opts.model, {
    device: opts.device,
    dtype,
    progress_callback: (p: { status: string; file?: string; progress?: number }) => {
      if (p.status === 'progress_total' || p.status === 'progress') {
        downloading = true;
        if (p.status === 'progress_total') opts.onStatus?.({ phase: 'download', progress: p.progress ?? 0 });
        else opts.onStatus?.({ phase: 'download', progress: p.progress ?? 0, file: p.file });
      } else if (p.status === 'initiate') {
        opts.onStatus?.({ phase: 'download', progress: 0, file: p.file });
      }
    },
  })) as unknown as Extractor & { dispose?: () => Promise<void> };
  if (downloading) opts.onStatus?.({ phase: 'load', progress: 100 });

  // probe the dimension once
  const probe = await extractor([prefix + 'dimension probe'], { pooling, normalize: true });
  const dim = probe.dims[probe.dims.length - 1];
  opts.onStatus?.({ phase: 'ready', progress: 100 });

  const batchSize = opts.device === 'webgpu' ? 32 : 16;

  return {
    id: opts.model,
    dim,
    async embed(texts, onProgress) {
      const out: Float32Array[] = new Array(texts.length);
      // sort by length so batches pad less; restore order at the end
      const order = texts.map((_, i) => i).sort((a, b) => texts[a].length - texts[b].length);
      let done = 0;
      onProgress?.(0, texts.length);
      for (let s = 0; s < order.length; s += batchSize) {
        const idx = order.slice(s, s + batchSize);
        const batch = idx.map((i) => prefix + (texts[i] || ' '));
        const t = await extractor(batch, { pooling, normalize: true });
        const d = t.dims[t.dims.length - 1];
        idx.forEach((i, r) => {
          out[i] = t.data.slice(r * d, (r + 1) * d);
        });
        done += idx.length;
        onProgress?.(done, texts.length);
      }
      return out;
    },
    async dispose() {
      await extractor.dispose?.();
    },
  };
}
