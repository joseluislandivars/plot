/// <reference lib="webworker" />
import { runMeasurement, type RunInput } from "@/lib/run";

self.onmessage = async (event: MessageEvent<RunInput>) => {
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
