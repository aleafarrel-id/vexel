import { detectRasterImageMagicBytes } from "@vexel/shared/core";
import { parseBuffer, selectCover } from "music-metadata";

export interface AudioTrackMetadata {
  readonly title: string | null;
  readonly artist: string | null;
  readonly album: string | null;
  readonly coverUrl: string | null;
}

const MAX_METADATA_PROBE_BYTES = 2 * 1024 * 1024; // 2 MiB bounded Range header read

/**
 * Formats playback duration in seconds to `m:ss` or `h:mm:ss`.
 */
export function formatAudioTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const hours = Math.floor(whole / 3600);
  const mins = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const paddedSecs = String(secs).padStart(2, "0");
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${paddedSecs}`;
  }
  return `${mins}:${paddedSecs}`;
}

/**
 * Probes only the leading 2 MiB of an audio file via HTTP Range to extract
 * ID3/Vorbis/FLAC/MP4 tags and embedded album artwork without buffering large lossless files.
 * Caller is responsible for revoking `coverUrl` via `URL.revokeObjectURL`.
 */
export async function extractAudioMetadata(params: {
  readonly url: string;
  readonly mimeType: string | null;
  readonly totalSize: number;
  readonly signal: AbortSignal;
}): Promise<AudioTrackMetadata> {
  const empty: AudioTrackMetadata = {
    title: null,
    artist: null,
    album: null,
    coverUrl: null,
  };

  try {
    const probeEnd = Math.max(0, Math.min(params.totalSize - 1, MAX_METADATA_PROBE_BYTES - 1));
    const res = await fetch(params.url, {
      credentials: "include",
      headers: {
        Range: `bytes=0-${probeEnd}`,
      },
      signal: params.signal,
    });

    if (!res.ok) return empty;

    let buffer: Uint8Array;
    if (res.body) {
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (total < MAX_METADATA_PROBE_BYTES) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          const remaining = MAX_METADATA_PROBE_BYTES - total;
          if (value.byteLength >= remaining) {
            chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
            total += remaining;
            await reader.cancel().catch(() => undefined);
            break;
          }
          chunks.push(value);
          total += value.byteLength;
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // already released
        }
      }
      buffer = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        buffer.set(chunk, offset);
        offset += chunk.byteLength;
      }
    } else {
      buffer = new Uint8Array(await res.arrayBuffer()).subarray(0, MAX_METADATA_PROBE_BYTES);
    }
    if (params.signal.aborted || buffer.byteLength === 0) return empty;

    const parsed = await parseBuffer(
      buffer,
      {
        mimeType: params.mimeType ?? undefined,
        size: params.totalSize,
      },
      {
        skipPostHeaders: true,
        duration: false,
      },
    );

    const cover = selectCover(parsed.common.picture);
    let coverUrl: string | null = null;
    if (cover && cover.data.byteLength > 0) {
      const safeBytes = new Uint8Array(cover.data.byteLength);
      safeBytes.set(cover.data);
      // Verify raster magic bytes strictly so crafted ID3/Vorbis cover tags (e.g. text/html or SVG)
      // can never produce an active same-origin `blob:` document.
      const verifiedMime = detectRasterImageMagicBytes(safeBytes);
      if (verifiedMime) {
        const blob = new Blob([safeBytes], { type: verifiedMime });
        coverUrl = URL.createObjectURL(blob);
      }
    }

    return {
      title: parsed.common.title?.trim() || null,
      artist: parsed.common.artist?.trim() || parsed.common.albumArtist?.trim() || null,
      album: parsed.common.album?.trim() || null,
      coverUrl,
    };
  } catch {
    return empty;
  }
}
