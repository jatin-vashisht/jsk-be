import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { ENV, type Env } from '../../config/env';

/**
 * Where uploaded and generated files live (backend plan §7, decision DEC-11). The app only talks to
 * this interface. Which driver runs is `STORAGE_DRIVER` in `.env`:
 *   s3    → Amazon S3 (production), or any S3-compatible server (S3Mock from docker-compose locally)
 *   local → a folder on disk (development without Docker; refused in production)
 * Moving to AWS is a `.env` change only (docs/AWS-SETUP.md).
 */
export interface FileStorage {
  readonly driver: 'local' | 's3';
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
  /** Can the app reach the bucket / folder? (health check) */
  check(): Promise<boolean>;
}

export const FILE_STORAGE = Symbol('FILE_STORAGE');

export class LocalStorage implements FileStorage {
  readonly driver = 'local' as const;
  private readonly root: string;
  constructor(dir: string) {
    this.root = resolve(dir);
  }
  /** Keys come from our own code, but never let one escape the folder. */
  private path(key: string) {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root)) throw new Error('Bad storage key');
    return p;
  }
  async put(key: string, body: Buffer) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await writeFile(p, body);
  }
  async get(key: string) {
    return readFile(this.path(key));
  }
  async delete(key: string) {
    await rm(this.path(key), { force: true });
  }
  async check() {
    await mkdir(this.root, { recursive: true });
    return true;
  }
}

export class S3Storage implements FileStorage {
  readonly driver = 's3' as const;
  private readonly client: S3Client;
  constructor(
    private readonly bucket: string,
    opts: { region: string; endpoint?: string; forcePathStyle: boolean; accessKeyId?: string; secretAccessKey?: string },
  ) {
    this.client = new S3Client({
      region: opts.region,
      endpoint: opts.endpoint || undefined,
      forcePathStyle: opts.forcePathStyle,
      // No keys in .env = the AWS default chain (the EC2 instance role in production: no keys on disk).
      credentials: opts.accessKeyId && opts.secretAccessKey ? { accessKeyId: opts.accessKeyId, secretAccessKey: opts.secretAccessKey } : undefined,
    });
  }
  async put(key: string, body: Buffer, contentType: string) {
    // Encrypted at rest by S3 (SSE-S3, free). The bucket also blocks all public access (AWS-SETUP.md).
    await this.client.send(new PutObjectCommand({ Bucket: this.bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: 'AES256' }));
  }
  async get(key: string) {
    const r = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async delete(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
  async check() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    return true;
  }
  destroy() {
    this.client.destroy();
  }
}

export function storageFromEnv(env: Env): FileStorage {
  if (env.STORAGE_DRIVER === 's3') {
    return new S3Storage(env.S3_BUCKET!, {
      region: env.S3_REGION,
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    });
  }
  return new LocalStorage(env.STORAGE_LOCAL_DIR);
}

@Injectable()
class StorageLifecycle {
  constructor(@Inject(FILE_STORAGE) private readonly storage: FileStorage) {}
  onModuleDestroy() {
    if (this.storage instanceof S3Storage) this.storage.destroy();
  }
}

@Global()
@Module({ providers: [{ provide: FILE_STORAGE, inject: [ENV], useFactory: (env: Env) => storageFromEnv(env) }, StorageLifecycle], exports: [FILE_STORAGE] })
export class StorageModule {}
