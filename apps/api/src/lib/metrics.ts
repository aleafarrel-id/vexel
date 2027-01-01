import type { AdminBackupStatusDto } from "@vexel/shared";

/**
 * Constant-memory O(1) runtime metrics registry exposing Prometheus text format (`0.0.4`).
 * Avoids per-path / per-user label cardinality so memory stays fixed (~2 KiB) indefinitely.
 */
const DURATION_BUCKETS_MS = [50, 200, 500, 1000, 5000] as const;

export interface MetricsSnapshotSources {
  readonly getThumbnailCacheStats?: (() => { bytes: number; items: number }) | undefined;
  readonly getBackupStatus?: (() => AdminBackupStatusDto) | undefined;
}

export class MetricsRegistry {
  private readonly statusClassCounts: Record<"2xx" | "3xx" | "4xx" | "5xx", number> = {
    "2xx": 0,
    "3xx": 0,
    "4xx": 0,
    "5xx": 0,
  };
  private readonly durationBucketCounts: number[] = DURATION_BUCKETS_MS.map(() => 0);
  private durationCount = 0;
  private durationSumMs = 0;
  private inflightRequests = 0;
  private readonly startedAtMs = Date.now();

  public onRequestStart(): void {
    this.inflightRequests += 1;
  }

  public onRequestEnd(status: number, durationMs: number): void {
    this.inflightRequests = Math.max(0, this.inflightRequests - 1);
    const statusClass =
      status >= 500 ? "5xx" : status >= 400 ? "4xx" : status >= 300 ? "3xx" : "2xx";
    this.statusClassCounts[statusClass] += 1;

    const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    this.durationCount += 1;
    this.durationSumMs += safeDuration;
    for (let i = 0; i < DURATION_BUCKETS_MS.length; i += 1) {
      const bound = DURATION_BUCKETS_MS[i];
      if (bound !== undefined && safeDuration <= bound) {
        this.durationBucketCounts[i] = (this.durationBucketCounts[i] ?? 0) + 1;
      }
    }
  }

  public renderPrometheus(sources?: MetricsSnapshotSources): string {
    const uptimeSec = Math.max(0, (Date.now() - this.startedAtMs) / 1000);
    const rssBytes = process.memoryUsage().rss;
    const lines: string[] = [
      "# HELP vexel_http_requests_total Total API HTTP requests partitioned by status class.",
      "# TYPE vexel_http_requests_total counter",
      `vexel_http_requests_total{class="2xx"} ${this.statusClassCounts["2xx"]}`,
      `vexel_http_requests_total{class="3xx"} ${this.statusClassCounts["3xx"]}`,
      `vexel_http_requests_total{class="4xx"} ${this.statusClassCounts["4xx"]}`,
      `vexel_http_requests_total{class="5xx"} ${this.statusClassCounts["5xx"]}`,
      "# HELP vexel_http_inflight_requests Current number of in-flight API HTTP requests.",
      "# TYPE vexel_http_inflight_requests gauge",
      `vexel_http_inflight_requests ${this.inflightRequests}`,
      "# HELP vexel_http_request_duration_ms API HTTP request latency histogram in milliseconds.",
      "# TYPE vexel_http_request_duration_ms histogram",
    ];

    for (let i = 0; i < DURATION_BUCKETS_MS.length; i += 1) {
      const bound = DURATION_BUCKETS_MS[i];
      const count = this.durationBucketCounts[i] ?? 0;
      lines.push(`vexel_http_request_duration_ms_bucket{le="${bound}"} ${count}`);
    }
    lines.push(`vexel_http_request_duration_ms_bucket{le="+Inf"} ${this.durationCount}`);
    lines.push(`vexel_http_request_duration_ms_sum ${this.durationSumMs.toFixed(2)}`);
    lines.push(`vexel_http_request_duration_ms_count ${this.durationCount}`);
    lines.push("# HELP vexel_process_uptime_seconds Process uptime in seconds.");
    lines.push("# TYPE vexel_process_uptime_seconds gauge");
    lines.push(`vexel_process_uptime_seconds ${uptimeSec.toFixed(1)}`);
    lines.push("# HELP vexel_process_resident_memory_bytes Process resident set size in bytes.");
    lines.push("# TYPE vexel_process_resident_memory_bytes gauge");
    lines.push(`vexel_process_resident_memory_bytes ${rssBytes}`);

    const thumbStats = sources?.getThumbnailCacheStats?.();
    if (thumbStats) {
      lines.push("# HELP vexel_thumbnail_cache_bytes Current in-memory thumbnail LRU cache size.");
      lines.push("# TYPE vexel_thumbnail_cache_bytes gauge");
      lines.push(`vexel_thumbnail_cache_bytes ${thumbStats.bytes}`);
      lines.push("# HELP vexel_thumbnail_cache_items Current in-memory thumbnail LRU cache items.");
      lines.push("# TYPE vexel_thumbnail_cache_items gauge");
      lines.push(`vexel_thumbnail_cache_items ${thumbStats.items}`);
    }

    const backupStatus = sources?.getBackupStatus?.();
    if (backupStatus?.mode === "sqlite") {
      const lastTimestampSec =
        backupStatus.latestSnapshotAt !== null
          ? Math.floor(backupStatus.latestSnapshotAt / 1000)
          : 0;
      lines.push(
        "# HELP vexel_sqlite_backup_last_timestamp_seconds Unix timestamp of the most recent local SQLite snapshot (0 if none).",
      );
      lines.push("# TYPE vexel_sqlite_backup_last_timestamp_seconds gauge");
      lines.push(`vexel_sqlite_backup_last_timestamp_seconds ${lastTimestampSec}`);
      lines.push(
        "# HELP vexel_sqlite_backup_last_ok Whether the most recent SQLite backup attempt succeeded (1 = ok, 0 = failed).",
      );
      lines.push("# TYPE vexel_sqlite_backup_last_ok gauge");
      lines.push(`vexel_sqlite_backup_last_ok ${backupStatus.lastRunOk ? 1 : 0}`);
    }

    return `${lines.join("\n")}\n`;
  }
}
