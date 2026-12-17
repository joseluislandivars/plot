/// <reference lib="webworker" />
import { runMeasurement, type PairInput, type RunInput } from "@/lib/run";
import type { MeasureParams } from "@/lib/measure";

type Request = {
  boundaryName: string;
  boundary: ArrayBuffer;
  idField: string | null;
  fieldName: string;
  params: MeasureParams;
  pairs: PairInput[];
};

self.onmessage = async (event: MessageEvent<Request>) => {
  const input: RunInput = event.data;
  try {
    const result = await runMeasurement(input, (pct, template, values) => {
      self.postMessage({ type: "progress", pct, template, values });
    });
    self.postMessage({ type: "result", result });
  } catch (error) {
    self.postMessage({
      type: "error",
      message: error instanceof Error ? error.message : "The run failed.",
    });
  }
};
