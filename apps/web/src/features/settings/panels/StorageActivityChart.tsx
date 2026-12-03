import { SegmentedControl, SegmentedControlItem } from "@astryxdesign/core/SegmentedControl";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { type AdminActivityPointDto, formatBytes } from "@vexel/shared";
import { type PointerEvent, useId, useMemo, useState } from "react";
import { SettingsCard } from "../SettingsPrimitives";
import {
  type ActivityMetric,
  type ActivityWindowDays,
  buildChartGeometry,
  formatChartDateShort,
  sliceActivityWindow,
  summarizeActivity,
} from "./activity-chart-math";

const CHART_WIDTH = 640;
const CHART_HEIGHT = 186;

export interface StorageActivityChartProps {
  readonly activity: readonly AdminActivityPointDto[];
}

function formatAxisValue(value: number, metric: ActivityMetric): string {
  if (metric === "bytes") {
    return value <= 0 ? "0 B" : formatBytes(Math.round(value));
  }
  return String(Math.round(value));
}

function formatFilesCount(count: number): string {
  return count === 1 ? "1 file" : `${count} files`;
}

/**
 * Interactive time-series area/line chart visualizing daily workspace write
 * activity (bytes written or files added) directly from database records.
 */
export function StorageActivityChart({ activity }: StorageActivityChartProps) {
  const gradientId = useId();
  const [windowDays, setWindowDays] = useState<ActivityWindowDays>(14);
  const [metric, setMetric] = useState<ActivityMetric>("bytes");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  const visiblePoints = useMemo(
    () => sliceActivityWindow(activity, windowDays),
    [activity, windowDays],
  );
  const summary = useMemo(() => summarizeActivity(visiblePoints), [visiblePoints]);
  const geometry = useMemo(
    () =>
      buildChartGeometry({
        points: visiblePoints,
        metric,
        width: CHART_WIDTH,
        height: CHART_HEIGHT,
      }),
    [metric, visiblePoints],
  );

  const activeCoord =
    activeIndex !== null && activeIndex >= 0 && activeIndex < geometry.coords.length
      ? (geometry.coords[activeIndex] ?? null)
      : null;

  const hasAnyWrites = summary.totalFiles > 0 || summary.totalBytes > 0;

  const handlePointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (geometry.coords.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((event.clientX - rect.left) / rect.width) * CHART_WIDTH;
    const clampedX = Math.min(geometry.plotRight, Math.max(geometry.plotLeft, svgX));
    const span = Math.max(1, geometry.plotRight - geometry.plotLeft);
    const ratio = (clampedX - geometry.plotLeft) / span;
    const nearest = Math.round(ratio * Math.max(0, geometry.coords.length - 1));
    setActiveIndex(nearest);
  };

  const handlePointerLeave = () => {
    setActiveIndex(null);
  };

  const primarySummaryLabel = activeCoord
    ? `${formatChartDateShort(activeCoord.point.date)} · ${formatBytes(activeCoord.point.bytesAdded)} written · ${formatFilesCount(activeCoord.point.filesAdded)}`
    : `${formatBytes(summary.totalBytes)} written · ${formatFilesCount(summary.totalFiles)} in last ${windowDays} days`;

  const secondarySummaryLabel = activeCoord
    ? "UTC day"
    : metric === "bytes"
      ? `Peak ${formatBytes(summary.peakBytes)} / day`
      : `Peak ${formatFilesCount(summary.peakFiles)} / day`;

  return (
    <SettingsCard
      title="Upload & write activity"
      action={
        <HStack vAlign="center" gap={2} wrap="wrap">
          <SegmentedControl
            label="Activity metric"
            size="sm"
            value={metric}
            onChange={(val) => {
              setMetric(val as ActivityMetric);
              setActiveIndex(null);
            }}
          >
            <SegmentedControlItem value="bytes" label="Volume" />
            <SegmentedControlItem value="files" label="Files" />
          </SegmentedControl>
          <SegmentedControl
            label="Activity time window"
            size="sm"
            value={String(windowDays)}
            onChange={(val) => {
              setWindowDays(Number(val) as ActivityWindowDays);
              setActiveIndex(null);
            }}
          >
            <SegmentedControlItem value="7" label="7d" />
            <SegmentedControlItem value="14" label="14d" />
            <SegmentedControlItem value="30" label="30d" />
          </SegmentedControl>
        </HStack>
      }
    >
      <VStack padding={4} gap={3} width="100%">
        <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
          <Text type="label" hasTabularNumbers>
            {primarySummaryLabel}
          </Text>
          <Text type="supporting" size="xsm" color="secondary" hasTabularNumbers>
            {secondarySummaryLabel}
          </Text>
        </HStack>

        <VStack data-vexel-activity-chart="" width="100%" gap={0}>
          <svg
            viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
            role="img"
            aria-label={`Daily ${metric === "bytes" ? "bytes written" : "files added"} over the last ${windowDays} days`}
            onPointerMove={handlePointerMove}
            onPointerLeave={handlePointerLeave}
            onPointerCancel={handlePointerLeave}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-accent)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--color-accent)" stopOpacity="0" />
              </linearGradient>
            </defs>

            {geometry.yTicks.map((tick) => (
              <g key={`y-${tick.y}`}>
                <line
                  x1={geometry.plotLeft}
                  y1={tick.y}
                  x2={geometry.plotRight}
                  y2={tick.y}
                  data-vexel-chart-gridline=""
                />
                <text
                  x={geometry.plotLeft - 10}
                  y={tick.y + 4}
                  textAnchor="end"
                  data-vexel-chart-axis=""
                >
                  {formatAxisValue(tick.value, metric)}
                </text>
              </g>
            ))}

            {geometry.areaPath && (
              <path d={geometry.areaPath} fill={`url(#${gradientId})`} pointerEvents="none" />
            )}

            {geometry.linePath && (
              <path d={geometry.linePath} data-vexel-chart-line="" pointerEvents="none" />
            )}

            {activeCoord && (
              <g pointerEvents="none">
                <line
                  x1={activeCoord.x}
                  y1={geometry.plotTop}
                  x2={activeCoord.x}
                  y2={geometry.plotBottom}
                  data-vexel-chart-guide=""
                />
                <circle cx={activeCoord.x} cy={activeCoord.y} r={5} data-vexel-chart-dot-halo="" />
                <circle cx={activeCoord.x} cy={activeCoord.y} r={3.25} data-vexel-chart-dot="" />
              </g>
            )}

            {!activeCoord &&
              hasAnyWrites &&
              geometry.coords.map((coord) =>
                coord.value > 0 ? (
                  <circle
                    key={coord.point.date}
                    cx={coord.x}
                    cy={coord.y}
                    r={2.4}
                    data-vexel-chart-dot=""
                    pointerEvents="none"
                  />
                ) : null,
              )}

            {geometry.xTickIndices.map((idx) => {
              const coord = geometry.coords[idx];
              if (!coord) return null;
              return (
                <text
                  key={coord.point.date}
                  x={coord.x}
                  y={CHART_HEIGHT - 6}
                  textAnchor={
                    idx === 0 ? "start" : idx === geometry.coords.length - 1 ? "end" : "middle"
                  }
                  data-vexel-chart-axis=""
                >
                  {formatChartDateShort(coord.point.date)}
                </text>
              );
            })}
          </svg>
        </VStack>

        {!hasAnyWrites && (
          <Text type="supporting" size="xsm" color="secondary">
            No files were uploaded during the last {windowDays} days.
          </Text>
        )}
      </VStack>
    </SettingsCard>
  );
}
