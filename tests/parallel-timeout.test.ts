import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MeasuredPlot, PreparedMeasurement } from "@/lib/measure";
import type { PairSetup } from "@/lib/pair";
import type { HelperJob, HelperReply } from "@/workers/plot-helper";

const state = vi.hoisted(() => ({ make: (() => null) as () => unknown }));
vi.mock("@/lib/pair", () => ({ preparePair: async () => state.make() }));

import { HELPER_TIMEOUT_MS, measurePair } from "@/lib/parallel";

type Mode = "silent" | "reply" | "error" | "messageerror" | "throw";
let mode: Mode;
let silentType: HelperJob["type"];
let workers: FakeWorker[];
let prepared: PreparedMeasurement & { crs: unknown };

const result = (index: number, retried = false) => ({ index, retried }) as unknown as MeasuredPlot;

class FakeWorker {
  onmessage: ((e: MessageEvent<HelperReply>) => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  terminated = false;
  jobs: HelperJob[] = [];
  constructor() { workers.push(this); }
  terminate() { this.terminated = true; }
  postMessage(job: HelperJob) {
    this.jobs.push(job);
    // Only the first helper misbehaves, and only in the selected phase.
    const m = workers[0] === this && job.type === silentType ? mode : "reply";
    if (m === "throw") throw new Error("cannot post");
    if (m === "silent") return;
    queueMicrotask(() => {
      if (m === "error") this.onerror?.({ preventDefault() {} } as Event);
      else if (m === "messageerror") this.onmessageerror?.();
      else this.onmessage?.({
        data: {
          index: job.index,
          result: result(job.index, job.type === "retry"),
          touched: job.type === "first" ? { left: true, right: false } : undefined,
        },
      } as MessageEvent<HelperReply>);
    });
  }
}

function createPrepared() {
  const local: string[] = [];
  const p = {
    crs: "test",
    plots: Array.from({ length: 16 }, () => ({})),
    results: [] as MeasuredPlot[],
    clipped: new Map<number, { left: boolean; right: boolean }>(),
    windowPixels: 10_000,
    async measureFirst(index: number) {
      local.push("first:" + index);
      p.results[index] = result(index);
      p.clipped.set(index, { left: true, right: false });
    },
    async retryPlot(index: number) {
      local.push("retry:" + index);
      p.results[index] = result(index, true);
    },
  } as unknown as PreparedMeasurement & { crs: unknown };
  return { p, local };
}

let local: string[];

beforeEach(() => {
  vi.useFakeTimers();
  workers = [];
  mode = "silent";
  silentType = "first";
  const made = createPrepared();
  prepared = made.p;
  local = made.local;
  state.make = () => prepared;
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 4, deviceMemory: 8 });
  vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const setup = () => ({ plots: prepared.plots }) as unknown as PairSetup;

for (const phase of ["first", "retry"] as const) {
  it(`recovers a helper that never answers during the ${phase} pass after 120 seconds`, async () => {
    expect(HELPER_TIMEOUT_MS).toBe(120_000);
    silentType = phase;
    let finished = false;
    const run = measurePair(setup()).then((value) => { finished = true; return value; });
    await vi.advanceTimersByTimeAsync(119_999);
    expect(workers).toHaveLength(1);
    expect(finished).toBe(false);
    const unanswered = workers[0].jobs.find((job) => job.type === phase)!;
    expect(unanswered).toBeDefined();

    await vi.advanceTimersByTimeAsync(1);
    const value = await run;
    expect(local).toContain(phase + ":" + unanswered.index);
    expect(value.plots).toEqual(Array.from({ length: 16 }, (_, i) => result(i, true)));
    expect(workers.every((worker) => worker.terminated)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
}

for (const m of ["reply", "error", "messageerror", "throw"] as const) {
  it(`clears helper timers and keeps results in plot order when the helper gives: ${m}`, async () => {
    mode = m;
    const value = await measurePair(setup());
    expect(value.plots).toEqual(Array.from({ length: 16 }, (_, i) => result(i, true)));
    expect(workers.every((worker) => worker.terminated)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
}
