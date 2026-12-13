import type { DiskSpace } from "@vexel/shared";

export interface ByteRange {
  readonly start: number;
  readonly end: number; // inclusive byte offset
}

export interface StorageStat {
  readonly size: number;
  readonly etag?: string | undefined;
}

export interface UploadedPartInfo {
  readonly partNumber: number;
  readonly etag: string;
  readonly size?: number | undefined;
}

export interface StorageStreamResult {
  readonly stream: ReadableStream<Uint8Array>;
  readonly size: number;
  readonly contentLength: number;
}

export interface CompleteMultipartResult {
  readonly size: number;
  readonly checksumSha256?: string | undefined;
}

export interface PutStreamResult {
  readonly size: number;
  readonly checksumSha256: string;
}

export interface StaleMultipartUpload {
  readonly key: string;
  readonly providerUploadId: string;
}

export interface StorageAdapter {
  readonly driverName: "local" | "s3";
  readonly supportsPresignedUrls: boolean;

  ping(): Promise<boolean>;
  getDiskSpace(): Promise<DiskSpace | null>;

  putStream(params: {
    key: string;
    stream: ReadableStream<Uint8Array>;
    contentLength?: number | undefined;
    mimeType?: string | undefined;
  }): Promise<PutStreamResult>;

  getStream(params: {
    key: string;
    range?: ByteRange | undefined;
    /** Optional pre-verified byte size from a prior `stat()` call to avoid a duplicate stat/HeadObject RTT. */
    knownSize?: number | undefined;
  }): Promise<StorageStreamResult>;

  /**
   * Reads a bounded inclusive byte range (`[start, end]`) into memory without buffering
   * the full object. Used for zero-download archive Central Directory and header inspection.
   */
  readRange(params: {
    key: string;
    range: ByteRange;
    knownSize?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<Uint8Array>;

  stat(key: string): Promise<StorageStat | null>;
  delete(key: string): Promise<void>;
  deleteMany(keys: readonly string[]): Promise<void>;

  initMultipartUpload(params: {
    key: string;
    mimeType: string;
  }): Promise<{ providerUploadId: string }>;

  uploadPart(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    data: Uint8Array;
  }): Promise<UploadedPartInfo>;

  completeMultipartUpload(params: {
    key: string;
    providerUploadId: string;
    parts: readonly UploadedPartInfo[];
  }): Promise<CompleteMultipartResult>;

  abortMultipartUpload(params: {
    key: string;
    providerUploadId: string;
  }): Promise<void>;

  /** Lists orphaned provider multipart uploads initiated before `cutoffMs` for housekeeping cleanup. */
  listStaleMultipartUploads?(cutoffMs: number): Promise<readonly StaleMultipartUpload[]>;

  getPresignedDownloadUrl?(params: {
    key: string;
    fileName: string;
    mimeType: string;
    inline: boolean;
    expiresInSec: number;
  }): Promise<string>;

  getPresignedPartUploadUrl?(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    expiresInSec: number;
    contentLength?: number | undefined;
  }): Promise<string>;
}
