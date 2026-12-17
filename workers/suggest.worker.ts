/// <reference lib="webworker" />
import { suggestFromFiles, type SuggestInput } from "@/lib/suggest";

self.onmessage = async ({ data }: MessageEvent<SuggestInput>) => {
  try {
    self.postMessage(await suggestFromFiles(data));
  } catch {
    // Keep manual measurements available. The main run reports file errors in the user's language.
    self.postMessage(null);
  }
};
