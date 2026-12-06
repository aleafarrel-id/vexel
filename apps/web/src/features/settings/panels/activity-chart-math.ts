import type { AdminActivityPointDto } from "@vexel/shared/core";

export type ActivityWindowDays = 7 | 14 | 30;
export type ActivityMetric = "bytes" | "files";

export interface ActivitySummary {
  readonly totalBytes: number;
  readonly totalFiles: number;
  readonly peakBytes: number;
  readonly peakFiles: number;
  readonly activeDays: number;
}

export interface ChartPointCoord {
  readonly index: number;
  readonly x: number;
  readonly y: number;
  readonly value: number;
  readonly point: AdminActivityPointDto;
}

export interface ChartYTick {
  readonly value: number;
  readonly y: number;
}

export interface ChartGeometry {
  readonly maxValue: number;
  readonly baselineY: number;
  readonly plotLeft: number;
  readonly plotRight: number;
  readonly plotTop: number;
  readonly plotBottom: number;
  readonly coords: readonly ChartPointCoord[];
  readonly linePath: string;
  readonly areaPath: string;
  readonly yTicks: readonly ChartYTick[];
  readonly xTickIndices: readonly number[];
}

const SHORT_DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

/**
 * Formats an ISO UTC calendar date (`YYYY-MM-DD`) into a short label like `Dec 3`.
 */
export function formatChartDateShort(isoDate: string): string {
  const parsed = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) return isoDate;
  return SHORT_DATE_FORMATTER.format(new Date(parsed));
}

/**
 * Returns the trailing N days from a continuous chronological activity series.
 */
export function sliceActivityWindow(
  activity: readonly AdminActivityPointDto[],
  days: ActivityWindowDays,
): readonly AdminActivityPointDto[] {
  if (activity.length <= days) return activity;
  return activity.slice(activity.length - days);
}

/**
 * Summarizes totals and peaks across an activity window.
 */
export function summarizeActivity(points: readonly AdminActivityPointDto[]): ActivitySummary {
  let totalBytes = 0;
  let totalFiles = 0;
  let peakBytes = 0;
  let peakFiles = 0;
  let activeDays = 0;

  for (const point of points) {
    totalBytes += point.bytesAdded;
    totalFiles += point.filesAdded;
    if (point.bytesAdded > peakBytes) peakBytes = point.bytesAdded;
    if (point.filesAdded > peakFiles) peakFiles = point.filesAdded;
    if (point.filesAdded > 0 || point.bytesAdded > 0) activeDays += 1;
  }

  return { totalBytes, totalFiles, peakBytes, peakFiles, activeDays };
}

function getMetricValue(point: AdminActivityPointDto, metric: ActivityMetric): number {
  return metric === "bytes" ? point.bytesAdded : point.filesAdded;
}

/**
 * Builds a smooth horizontal-tangent cubic curve clamped within [plotTop, plotBottom]
 * so zero baselines stay crisp without negative overshoot.
 */
function buildMonotoneLinePath(
  coords: readonly ChartPointCoord[],
  plotTop: number,
  plotBottom: number,
): string {
  if (coords.length === 0) return "";
  const first = coords[0];
  if (!first) return "";
  if (coords.length === 1) {
    return `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
  }

  let d = `M ${first.x.toFixed(2)} ${first.y.toFixed(2)}`;
  for (let i = 0; i < coords.length - 1; i += 1) {
    const curr = coords[i];
    const next = coords[i + 1];
    if (!curr || !next) continue;
    const midX = (curr.x + next.x) / 2;
    const cy1 = Math.min(plotBottom, Math.max(plotTop, curr.y));
    const cy2 = Math.min(plotBottom, Math.max(plotTop, next.y));
    d += ` C ${midX.toFixed(2)} ${cy1.toFixed(2)}, ${midX.toFixed(2)} ${cy2.toFixed(2)}, ${next.x.toFixed(2)} ${next.y.toFixed(2)}`;
  }
  return d;
}

/**
 * Computes SVG coordinates, smoothed paths, and axis ticks for the time-series activity chart.
 */
export function buildChartGeometry(params: {
  readonly points: readonly AdminActivityPointDto[];
  readonly metric: ActivityMetric;
  readonly width: number;
  readonly height: number;
  readonly padding?: {
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
    readonly left: number;
  };
}): ChartGeometry {
  const padding = params.padding ?? { top: 14, right: 14, bottom: 26, left: 62 };
  const plotLeft = padding.left;
  const plotRight = Math.max(plotLeft + 1, params.width - padding.right);
  const plotTop = padding.top;
  const plotBottom = Math.max(plotTop + 1, params.height - padding.bottom);
  const plotWidth = plotRight - plotLeft;
  const plotHeight = plotBottom - plotTop;

  const rawMax = params.points.reduce(
    (max, point) => Math.max(max, getMetricValue(point, params.metric)),
    0,
  );
  const maxValue = rawMax > 0 ? rawMax : params.metric === "bytes" ? 1024 : 4;

  const count = params.points.length;
  const coords: ChartPointCoord[] = params.points.map((point, index) => {
    const value = getMetricValue(point, params.metric);
    const ratioX = count <= 1 ? 0.5 : index / (count - 1);
    const ratioY = Math.min(1, Math.max(0, value / maxValue));
    return {
      index,
      x: plotLeft + ratioX * plotWidth,
      y: plotBottom - ratioY * plotHeight,
      value,
      point,
    };
  });

  const linePath = buildMonotoneLinePath(coords, plotTop, plotBottom);
  const firstCoord = coords[0];
  const lastCoord = coords[coords.length - 1];
  const areaPath =
    firstCoord && lastCoord && linePath
      ? `${linePath} L ${lastCoord.x.toFixed(2)} ${plotBottom.toFixed(2)} L ${firstCoord.x.toFixed(2)} ${plotBottom.toFixed(2)} Z`
      : "";

  const yTicks: ChartYTick[] = [
    { value: maxValue, y: plotTop },
    { value: maxValue / 2, y: plotTop + plotHeight / 2 },
    { value: 0, y: plotBottom },
  ];

  const xTickIndices: number[] = [];
  if (count === 1) {
    xTickIndices.push(0);
  } else if (count > 1) {
    const desiredTicks = count <= 7 ? 4 : 5;
    const step = (count - 1) / (desiredTicks - 1);
    for (let i = 0; i < desiredTicks; i += 1) {
      const idx = Math.round(i * step);
      if (!xTickIndices.includes(idx)) xTickIndices.push(idx);
    }
  }

  return {
    maxValue,
    baselineY: plotBottom,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    coords,
    linePath,
    areaPath,
    yTicks,
    xTickIndices,
  };
}
