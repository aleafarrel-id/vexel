import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  type DiskSpace,
  SAFE_INLINE_MIME_TYPES,
  StorageKeySchema,
  normalizeMimeType,
  resolveContentDisposition,
} from "@vexel/shared";
import { AppError } from "../errors/app-error";
import type {
  ByteRange,
  CompleteMultipartResult,
  PutStreamResult,
  StaleMultipartUpload,
  StorageAdapter,
  StorageStat,
  StorageStreamResult,
  UploadedPartInfo,
} from "./adapter";

export interface S3AdapterConfig {
  readonly bucket: string;
  readonly region: string;
  readonly endpoint?: string | undefined;
  /**
   * Optional public-facing S3 endpoint used exclusively for signing browser-accessible
   * presigned URLs (e.g. `https://s3.example.com` when internal API traffic talks to `http://minio:9000`).
   */
  readonly publicEndpoint?: string | undefined;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly forcePathStyle: boolean;
  readonly directTransfer: boolean;
  readonly keyPrefix?: string | undefined;
}

const S3_DELETE_BATCH_LIMIT = 1000;
const MULTIPART_STREAM_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MiB S3 minimum part size

function isS3NotFoundError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const record = err as {
    name?: unknown;
    Code?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return (
    record.$metadata?.httpStatusCode === 404 ||
    record.name === "NotFound" ||
    record.name === "NoSuchKey" ||
    record.name === "NoSuchUpload" ||
    record.Code === "NoSuchKey" ||
    record.Code === "NotFound" ||
    record.Code === "NoSuchUpload"
  );
}

function toWebReadableStream(body: unknown): ReadableStream<Uint8Array> {
  if (!body) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
  }
  if (
    typeof body === "object" &&
    "transformToWebStream" in body &&
    typeof (body as { transformToWebStream: unknown }).transformToWebStream === "function"
  ) {
    return (body as { transformToWebStream(): ReadableStream<Uint8Array> }).transformToWebStream();
  }
  if (body instanceof ReadableStream) {
    return body as ReadableStream<Uint8Array>;
  }
  if (body instanceof Readable) {
    return Readable.toWeb(body) as unknown as ReadableStream<Uint8Array>;
  }
  if (body instanceof Uint8Array) {
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(body);
        controller.close();
      },
    });
  }
  throw new AppError("INTERNAL_ERROR", 500, "Unsupported S3 response body stream.");
}

function normalizePrefix(raw: string | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "");
  return trimmed.length > 0 ? `${trimmed}/` : "";
}

function createS3Client(params: {
  region: string;
  endpoint?: string | undefined;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
}): S3Client {
  const config: S3ClientConfig = {
    region: params.region,
    forcePathStyle: params.forcePathStyle,
    credentials: {
      accessKeyId: params.accessKeyId,
      secretAccessKey: params.secretAccessKey,
    },
    // Avoid AWS SDK v3 default CRC32 checksum headers that some S3-compatible providers (R2/MinIO/B2) reject on presigned PUTs
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  };
  if (params.endpoint) {
    config.endpoint = params.endpoint;
  }
  return new S3Client(config);
}

/**
 * Universal S3-compatible object storage adapter supporting Cloudflare R2, AWS S3,
 * Supabase Storage (S3 protocol), MinIO, Garage, Backblaze B2, and DigitalOcean Spaces.
 */
function resolveSafeStoredContentType(mimeType: string | undefined): string {
  const normalizedMime = mimeType ? normalizeMimeType(mimeType) : null;
  return normalizedMime && SAFE_INLINE_MIME_TYPES.has(normalizedMime)
    ? normalizedMime
    : "application/octet-stream";
}

export class S3CompatibleAdapter implements StorageAdapter {
  public readonly driverName = "s3" as const;
  public readonly supportsPresignedUrls: boolean;

  private readonly bucket: string;
  private readonly keyPrefix: string;
  private readonly client: S3Client;
  private readonly presignClient: S3Client;

  constructor(config: S3AdapterConfig) {
    this.bucket = config.bucket;
    this.keyPrefix = normalizePrefix(config.keyPrefix);
    this.supportsPresignedUrls = config.directTransfer;

    this.client = createS3Client({
      region: config.region,
      endpoint: config.endpoint,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      forcePathStyle: config.forcePathStyle,
    });

    if (config.publicEndpoint && config.publicEndpoint !== config.endpoint) {
      this.presignClient = createS3Client({
        region: config.region,
        endpoint: config.publicEndpoint,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        forcePathStyle: config.forcePathStyle,
      });
    } else {
      this.presignClient = this.client;
    }
  }

  public resolveObjectKey(key: string): string {
    const validated = StorageKeySchema.safeParse(key);
    if (!validated.success) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid storage key.");
    }
    return `${this.keyPrefix}${validated.data}`;
  }

  public async ping(): Promise<boolean> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
      return true;
    } catch {
      return false;
    }
  }

  public async getDiskSpace(): Promise<DiskSpace | null> {
    return null;
  }

  public async putStream(params: {
    key: string;
    stream: ReadableStream<Uint8Array>;
    contentLength?: number | undefined;
    mimeType?: string | undefined;
  }): Promise<PutStreamResult> {
    const objectKey = this.resolveObjectKey(params.key);
    const mimeType = resolveSafeStoredContentType(params.mimeType);

    // Known contentLength <= 5 MiB: stream via single PutObject without multipart overhead
    if (
      params.contentLength !== undefined &&
      params.contentLength <= MULTIPART_STREAM_CHUNK_BYTES
    ) {
      const chunks: Uint8Array[] = [];
      const hasher = new Bun.CryptoHasher("sha256");
      let totalSize = 0;
      const reader = params.stream.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value && value.byteLength > 0) {
            chunks.push(value);
            hasher.update(value);
            totalSize += value.byteLength;
          }
        }
      } finally {
        reader.releaseLock();
      }

      const body = new Uint8Array(totalSize);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }

      await this.client.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          Body: body,
          ContentLength: totalSize,
          ContentType: mimeType,
        }),
      );

      return {
        size: totalSize,
        checksumSha256: hasher.digest("hex"),
      };
    }

    // Stream arbitrary/unknown-size inputs in bounded 5 MiB chunks (never buffers whole file in RAM)
    const hasher = new Bun.CryptoHasher("sha256");
    let totalSize = 0;
    const reader = params.stream.getReader();

    let buffer = new Uint8Array(MULTIPART_STREAM_CHUNK_BYTES);
    let bufferedLen = 0;
    let providerUploadId: string | null = null;
    const uploadedParts: UploadedPartInfo[] = [];
    let partNumber = 1;

    const flushMultipartBuffer = async (byteCount: number) => {
      if (!providerUploadId) {
        const init = await this.initMultipartUpload({ key: params.key, mimeType });
        providerUploadId = init.providerUploadId;
      }
      const partData = buffer.slice(0, byteCount);
      const uploaded = await this.uploadPart({
        key: params.key,
        providerUploadId,
        partNumber,
        data: partData,
      });
      uploadedParts.push(uploaded);
      partNumber += 1;
      bufferedLen = 0;
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        hasher.update(value);
        totalSize += value.byteLength;

        let readOffset = 0;
        while (readOffset < value.byteLength) {
          const space = MULTIPART_STREAM_CHUNK_BYTES - bufferedLen;
          const toCopy = Math.min(space, value.byteLength - readOffset);
          buffer.set(value.subarray(readOffset, readOffset + toCopy), bufferedLen);
          bufferedLen += toCopy;
          readOffset += toCopy;

          if (bufferedLen === MULTIPART_STREAM_CHUNK_BYTES) {
            await flushMultipartBuffer(bufferedLen);
          }
        }
      }

      if (!providerUploadId) {
        // Entire stream fit inside a single <= 5 MiB PutObject
        const body = buffer.slice(0, bufferedLen);
        await this.client.send(
          new PutObjectCommand({
            Bucket: this.bucket,
            Key: objectKey,
            Body: body,
            ContentLength: body.byteLength,
            ContentType: mimeType,
          }),
        );
      } else {
        if (bufferedLen > 0) {
          await flushMultipartBuffer(bufferedLen);
        }
        await this.completeMultipartUpload({
          key: params.key,
          providerUploadId,
          parts: uploadedParts,
        });
      }

      // Release reusable chunk buffer immediately
      buffer = new Uint8Array(0);

      return {
        size: totalSize,
        checksumSha256: hasher.digest("hex"),
      };
    } catch (err) {
      if (providerUploadId) {
        await this.abortMultipartUpload({ key: params.key, providerUploadId }).catch(
          () => undefined,
        );
      }
      throw err;
    } finally {
      reader.releaseLock();
    }
  }

  public async getStream(params: {
    key: string;
    range?: ByteRange | undefined;
    knownSize?: number | undefined;
  }): Promise<StorageStreamResult> {
    const objectKey = this.resolveObjectKey(params.key);
    let size: number;
    if (
      params.knownSize !== undefined &&
      Number.isFinite(params.knownSize) &&
      params.knownSize >= 0
    ) {
      size = params.knownSize;
    } else {
      const stats = await this.stat(params.key);
      if (!stats) {
        throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
      }
      size = stats.size;
    }

    if (params.range) {
      const { start, end } = params.range;
      if (start < 0 || end < start || end >= size) {
        throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Requested byte range is out of bounds.", {
          totalSize: size,
        });
      }
    }

    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          ...(params.range ? { Range: `bytes=${params.range.start}-${params.range.end}` } : {}),
        }),
      );

      const contentLength = params.range
        ? params.range.end - params.range.start + 1
        : (response.ContentLength ?? size);

      return {
        stream: toWebReadableStream(response.Body),
        size,
        contentLength,
      };
    } catch (err) {
      if (isS3NotFoundError(err)) {
        throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
      }
      throw err;
    }
  }

  public async readRange(params: {
    key: string;
    range: ByteRange;
    knownSize?: number | undefined;
    signal?: AbortSignal | undefined;
  }): Promise<Uint8Array> {
    if (params.signal?.aborted) {
      throw new DOMException("Storage range read aborted.", "AbortError");
    }

    const objectKey = this.resolveObjectKey(params.key);
    let size: number;
    if (
      params.knownSize !== undefined &&
      Number.isFinite(params.knownSize) &&
      params.knownSize >= 0
    ) {
      size = params.knownSize;
    } else {
      const stats = await this.stat(params.key);
      if (!stats) {
        throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
      }
      size = stats.size;
    }

    const { start, end } = params.range;
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end >= size
    ) {
      throw new AppError("RANGE_NOT_SATISFIABLE", 416, "Requested byte range is out of bounds.", {
        totalSize: size,
      });
    }

    const expectedLength = end - start + 1;
    try {
      const response = await this.client.send(
        new GetObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
          Range: `bytes=${start}-${end}`,
        }),
        params.signal ? { abortSignal: params.signal } : undefined,
      );

      const stream = toWebReadableStream(response.Body);
      const reader = stream.getReader();
      const out = new Uint8Array(expectedLength);
      let offset = 0;

      try {
        while (true) {
          if (params.signal?.aborted) {
            await reader.cancel().catch(() => undefined);
            throw new DOMException("Storage range read aborted.", "AbortError");
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (!value || value.byteLength === 0) continue;
          if (offset + value.byteLength > expectedLength) {
            await reader.cancel().catch(() => undefined);
            throw new AppError(
              "INTERNAL_ERROR",
              502,
              "Object storage returned more bytes than requested in range.",
            );
          }
          out.set(value, offset);
          offset += value.byteLength;
        }
      } finally {
        reader.releaseLock();
      }

      return offset === expectedLength ? out : out.subarray(0, offset);
    } catch (err) {
      if (isS3NotFoundError(err)) {
        throw new AppError("NODE_NOT_FOUND", 404, "Stored file content was not found.");
      }
      throw err;
    }
  }

  public async stat(key: string): Promise<StorageStat | null> {
    const objectKey = this.resolveObjectKey(key);
    try {
      const head = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: objectKey,
        }),
      );
      return {
        size: head.ContentLength ?? 0,
        etag: head.ETag,
      };
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  public async delete(key: string): Promise<void> {
    const objectKey = this.resolveObjectKey(key);
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: objectKey,
      }),
    );
  }

  public async deleteMany(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    const objectKeys = keys.map((k) => this.resolveObjectKey(k));
    const isBenignDeleteError = (code: string | undefined) =>
      code === "NoSuchKey" || code === "NotFound";

    for (let i = 0; i < objectKeys.length; i += S3_DELETE_BATCH_LIMIT) {
      const batch = objectKeys.slice(i, i + S3_DELETE_BATCH_LIMIT);
      const firstRes = await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: {
            Objects: batch.map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
      const failedKeys = (firstRes.Errors ?? [])
        .filter((err) => !isBenignDeleteError(err.Code) && typeof err.Key === "string")
        .map((err) => err.Key as string);

      if (failedKeys.length > 0) {
        const retryRes = await this.client.send(
          new DeleteObjectsCommand({
            Bucket: this.bucket,
            Delete: {
              Objects: failedKeys.map((Key) => ({ Key })),
              Quiet: true,
            },
          }),
        );
        const remaining = (retryRes.Errors ?? []).filter((err) => !isBenignDeleteError(err.Code));
        if (remaining.length > 0) {
          throw new AppError(
            "INTERNAL_ERROR",
            500,
            `Failed to delete ${remaining.length} object(s) from storage.`,
          );
        }
      }
    }
  }

  public async initMultipartUpload(params: {
    key: string;
    mimeType: string;
  }): Promise<{ providerUploadId: string }> {
    const objectKey = this.resolveObjectKey(params.key);
    const safeStoredContentType = resolveSafeStoredContentType(params.mimeType);
    const created = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: objectKey,
        ContentType: safeStoredContentType,
      }),
    );
    if (!created.UploadId) {
      throw new AppError("INTERNAL_ERROR", 500, "S3 did not return a multipart UploadId.");
    }
    return { providerUploadId: created.UploadId };
  }

  public async uploadPart(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    data: Uint8Array;
  }): Promise<UploadedPartInfo> {
    const objectKey = this.resolveObjectKey(params.key);
    if (
      !Number.isInteger(params.partNumber) ||
      params.partNumber < 1 ||
      params.partNumber > 10000
    ) {
      throw new AppError("VALIDATION_ERROR", 400, "Invalid upload part number.");
    }

    let etag: string | undefined;
    try {
      const res = await this.client.send(
        new UploadPartCommand({
          Bucket: this.bucket,
          Key: objectKey,
          UploadId: params.providerUploadId,
          PartNumber: params.partNumber,
          Body: params.data,
          ContentLength: params.data.byteLength,
        }),
      );
      etag = res.ETag;
    } catch (err) {
      const s3Err = err as {
        name?: string;
        Code?: string;
        $metadata?: { httpStatusCode?: number };
      };
      const code = s3Err?.Code ?? s3Err?.name ?? "";
      const statusCode = s3Err?.$metadata?.httpStatusCode;
      if (code === "NoSuchUpload" || statusCode === 404) {
        throw new AppError(
          "UPLOAD_SESSION_NOT_FOUND",
          404,
          "Upload session has expired or was cancelled.",
          { nonReopenable: true },
        );
      }
      throw err;
    }
    if (!etag) {
      throw new AppError(
        "INTERNAL_ERROR",
        500,
        `S3 did not return ETag for part ${params.partNumber}.`,
      );
    }

    return {
      partNumber: params.partNumber,
      etag,
      size: params.data.byteLength,
    };
  }

  public async completeMultipartUpload(params: {
    key: string;
    providerUploadId: string;
    parts: readonly UploadedPartInfo[];
  }): Promise<CompleteMultipartResult> {
    const objectKey = this.resolveObjectKey(params.key);
    const sortedParts = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);

    try {
      await this.client.send(
        new CompleteMultipartUploadCommand({
          Bucket: this.bucket,
          Key: objectKey,
          UploadId: params.providerUploadId,
          MultipartUpload: {
            Parts: sortedParts.map((part) => ({
              PartNumber: part.partNumber,
              ETag: part.etag,
            })),
          },
        }),
      );
    } catch (err) {
      const s3Err = err as {
        name?: string;
        Code?: string;
        $metadata?: { httpStatusCode?: number };
      };
      const code = s3Err?.Code ?? s3Err?.name ?? "";
      const statusCode = s3Err?.$metadata?.httpStatusCode;
      if (code === "NoSuchUpload" || statusCode === 404) {
        throw new AppError(
          "UPLOAD_SESSION_NOT_FOUND",
          404,
          "Upload session has expired or was already completed.",
          { nonReopenable: true },
        );
      }
      if (code === "InvalidPart" || code === "InvalidPartOrder" || code === "EntityTooSmall") {
        throw new AppError(
          "UPLOAD_PART_MISMATCH",
          400,
          "Uploaded parts are incomplete or mismatched. Please retry the upload.",
        );
      }
      throw err;
    }

    // Mandatory post-completion HeadObject verification prevents presigned upload quota bypass.
    // Once CompleteMultipartUploadCommand has succeeded, the multipart upload no longer exists on S3;
    // if verification fails, delete the finalized object and mark the error non-reopenable.
    try {
      const actualStat = await this.stat(params.key);
      if (!actualStat) {
        await this.delete(params.key).catch(() => undefined);
        throw new AppError(
          "INTERNAL_ERROR",
          500,
          "Completed multipart object could not be verified in object storage.",
          { nonReopenable: true },
        );
      }

      return {
        size: actualStat.size,
      };
    } catch (err) {
      if (err instanceof AppError && err.details?.nonReopenable === true) {
        throw err;
      }
      await this.delete(params.key).catch(() => undefined);
      throw new AppError(
        "INTERNAL_ERROR",
        500,
        "Completed multipart object could not be verified in object storage.",
        { nonReopenable: true },
      );
    }
  }

  public async abortMultipartUpload(params: {
    key: string;
    providerUploadId: string;
  }): Promise<void> {
    const objectKey = this.resolveObjectKey(params.key);
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: this.bucket,
          Key: objectKey,
          UploadId: params.providerUploadId,
        }),
      );
    } catch (err) {
      if (!isS3NotFoundError(err)) {
        throw err;
      }
    }
  }

  public async listStaleMultipartUploads(
    cutoffMs: number,
  ): Promise<readonly StaleMultipartUpload[]> {
    const stale: StaleMultipartUpload[] = [];
    const blobPrefix = `${this.keyPrefix}blobs/`;
    const maxSweep = 500;
    let keyMarker: string | undefined;
    let uploadIdMarker: string | undefined;

    while (stale.length < maxSweep) {
      const response = await this.client.send(
        new ListMultipartUploadsCommand({
          Bucket: this.bucket,
          Prefix: blobPrefix,
          MaxUploads: Math.min(1000, maxSweep - stale.length),
          ...(keyMarker ? { KeyMarker: keyMarker } : {}),
          ...(uploadIdMarker ? { UploadIdMarker: uploadIdMarker } : {}),
        }),
      );

      for (const upload of response.Uploads ?? []) {
        if (!upload.Key || !upload.UploadId) continue;
        const initiatedMs = upload.Initiated ? upload.Initiated.getTime() : 0;
        if (initiatedMs > 0 && initiatedMs >= cutoffMs) continue;
        const unprefixedKey =
          this.keyPrefix && upload.Key.startsWith(this.keyPrefix)
            ? upload.Key.slice(this.keyPrefix.length)
            : upload.Key;
        if (!StorageKeySchema.safeParse(unprefixedKey).success) continue;
        stale.push({ key: unprefixedKey, providerUploadId: upload.UploadId });
      }

      if (!response.IsTruncated || !response.NextKeyMarker) {
        break;
      }
      keyMarker = response.NextKeyMarker;
      uploadIdMarker = response.NextUploadIdMarker;
    }

    return stale;
  }

  public async getPresignedDownloadUrl(params: {
    key: string;
    fileName: string;
    mimeType: string;
    inline: boolean;
    expiresInSec: number;
  }): Promise<string> {
    const objectKey = this.resolveObjectKey(params.key);
    const disposition = resolveContentDisposition({
      mimeType: params.mimeType,
      fileName: params.fileName,
      forceDownload: !params.inline,
    });

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: objectKey,
      ResponseContentType: disposition.safeContentType,
      ResponseContentDisposition: disposition.contentDispositionHeader,
    });

    return getSignedUrl(this.presignClient, command, {
      expiresIn: params.expiresInSec,
    });
  }

  public async getPresignedPartUploadUrl(params: {
    key: string;
    providerUploadId: string;
    partNumber: number;
    expiresInSec: number;
    contentLength?: number | undefined;
  }): Promise<string> {
    const objectKey = this.resolveObjectKey(params.key);
    const command = new UploadPartCommand({
      Bucket: this.bucket,
      Key: objectKey,
      UploadId: params.providerUploadId,
      PartNumber: params.partNumber,
      ...(params.contentLength !== undefined ? { ContentLength: params.contentLength } : {}),
    });

    return getSignedUrl(this.presignClient, command, {
      expiresIn: params.expiresInSec,
    });
  }
}
