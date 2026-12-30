// Browser hints are deliberately coarse. Limit both simultaneous workers and
// the plot-window pixels they may hold at once. Decoded tiles, geometry copies,
// previews and the map also use memory.
export const MIN_PARALLEL_PLOTS = 16;

export function plotLanes(plotCount: number, windowPixels: number, cores?: number, memory?: number) {
  if (!Number.isFinite(cores) || (cores as number) < 4 || (memory !== undefined && memory <= 4)) return 1;
  if (plotCount < MIN_PARALLEL_PLOTS) return 1;
  const budget = memory === undefined ? 5_000_000 : 10_000_000;
  const limit = Math.min(Math.floor((cores as number) / 2), memory === undefined ? 2 : 4);
  const byPixels = Math.max(1, Math.floor(budget / Math.max(1, windowPixels)));
  return Math.max(1, Math.min(limit, byPixels, plotCount));
}
