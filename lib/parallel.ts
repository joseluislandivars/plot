import { measureSerially, type MeasuredPlot, type PreparedMeasurement } from "@/lib/measure";
import { preparePair, type PairSetup } from "@/lib/pair";
import { plotLanes } from "@/lib/plot-plan";
import type { HelperJob, HelperReply } from "@/workers/plot-helper";

type Progress = (done: number, total: number, retry: boolean) => void;
type Prepared = PreparedMeasurement & { crs: Awaited<ReturnType<typeof preparePair>>["crs"] };

/**
 * Measures one pair. With one lane this is the original serial order. With more
 * lanes, helpers each open the same files and run the same per-plot calculation.
 * Every result is stored by its plot index, so completion order cannot change
 * the output. A plot whose helper fails is measured again by this worker.
 */
export async function measurePair(setup: PairSetup, onPlot?: Progress, onHeight?: () => void): Promise<{ crs: Prepared["crs"]; plots: MeasuredPlot[] }> {
  const prepared = await preparePair(setup, onHeight);
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const lanes = plotLanes(setup.plots.length, prepared.windowPixels, navigator.hardwareConcurrency, memory);
  const helpers: Worker[] = [];
  if (lanes > 1) {
    for (let i = 1; i < lanes; i++) {
      try {
        helpers.push(new Worker(new URL("../workers/plot-helper.ts", import.meta.url)));
      } catch {
        break; // Nested workers unavailable. This worker can run alone.
      }
    }
  }
  console.info("Plot: " + (1 + helpers.length) + " processing lane(s)");
  try {
    if (!helpers.length) {
      await measureSerially(prepared, onPlot);
    } else {
      await measureWithHelpers(prepared, helpers, setup, onPlot);
    }
  } finally {
    for (const worker of helpers) worker.terminate();
  }
  return { crs: prepared.crs, plots: prepared.results };
}

/** A helper that never answers is treated as failed, so the run cannot stall. */
export const HELPER_TIMEOUT_MS = 120_000;

function request(worker: Worker, job: HelperJob) {
  return new Promise<HelperReply>((resolve) => {
    const timer = setTimeout(() => resolve(null), HELPER_TIMEOUT_MS);
    worker.onmessage = (e: MessageEvent<HelperReply>) => {
      clearTimeout(timer);
      resolve(e.data);
    };
    worker.onmessageerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    worker.onerror = (e) => {
      e.preventDefault();
      clearTimeout(timer);
      resolve(null);
    };
    try {
      worker.postMessage(job);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

async function measureWithHelpers(prepared: Prepared, helpers: Worker[], setup: PairSetup, onPlot?: Progress) {
  const total = prepared.plots.length;
  const pendingInit = new Set(helpers);
  const active = new Set(helpers);

  async function phase(indices: number[], retry: boolean) {
    let next = 0;
    let done = 0;
    const failed: number[] = [];
    const clipped = retry ? [...prepared.clipped] : undefined;
    const sent = new Set<Worker>();
    const take = () => (next < indices.length ? indices[next++] : undefined);

    async function local(index: number) {
      if (retry) await prepared.retryPlot(index);
      else await prepared.measureFirst(index);
    }

    async function lane(worker?: Worker) {
      for (let index = take(); index !== undefined; index = take()) {
        if (!worker) {
          await local(index);
        } else {
          const init = pendingInit.has(worker) ? setup : undefined;
          pendingInit.delete(worker);
          const job: HelperJob = retry
            ? { type: "retry", index, clipped: sent.has(worker) ? undefined : clipped, first: prepared.results[index], init }
            : { type: "first", index, init };
          sent.add(worker);
          const reply = await request(worker, job);
          if (!reply || reply.index !== index) {
            // Retire this helper. Another lane picks up its plot.
            active.delete(worker);
            worker.terminate();
            failed.push(index);
            return;
          }
          prepared.results[index] = reply.result;
          if (!retry && reply.touched) prepared.clipped.set(index, reply.touched);
        }
        onPlot?.(++done, retry ? indices.length : total, retry);
      }
    }

    await Promise.all([lane(), ...Array.from(active, worker => lane(worker))]);
    // Plots left by retired helpers, in plot order, on this worker.
    const remaining: number[] = [];
    for (let i = next; i < indices.length; i++) remaining.push(indices[i]);
    for (const index of [...failed, ...remaining].sort((a, b) => a - b)) {
      await local(index);
      onPlot?.(++done, retry ? indices.length : total, retry);
    }
  }

  await phase(Array.from({ length: total }, (_, i) => i), false);
  const clipped = [...prepared.clipped.keys()].sort((a, b) => a - b);
  if (clipped.length) await phase(clipped, true);
}
