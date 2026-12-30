/// <reference lib="webworker" />
import { preparePair, type PairSetup } from "@/lib/pair";
import type { MeasuredPlot } from "@/lib/measure";

export type HelperInit = PairSetup;
export type HelperJob =
  | { type: "first"; index: number; init?: HelperInit }
  | { type: "retry"; index: number; clipped?: [number, { left: boolean; right: boolean }][]; first: MeasuredPlot; init?: HelperInit };
export type HelperReply = { index: number; result: MeasuredPlot; touched?: { left: boolean; right: boolean } } | null;

let prepared: Awaited<ReturnType<typeof preparePair>> | null = null;

self.onmessage = async ({ data }: MessageEvent<HelperJob>) => {
  try {
    if (data.init) prepared = await preparePair(data.init);
    if (!prepared) throw new Error("helper not ready");
    if (data.type === "first") {
      await prepared.measureFirst(data.index);
      const reply: HelperReply = { index: data.index, result: prepared.results[data.index], touched: prepared.clipped.get(data.index) };
      self.postMessage(reply);
    } else {
      if (data.clipped) {
        prepared.clipped.clear();
        for (const [index, touched] of data.clipped) prepared.clipped.set(index, touched);
      }
      prepared.results[data.index] = data.first;
      await prepared.retryPlot(data.index);
      const reply: HelperReply = { index: data.index, result: prepared.results[data.index] };
      self.postMessage(reply);
    }
  } catch {
    // Let the original worker retry this plot and report any file errors.
    self.postMessage(null);
  }
};
