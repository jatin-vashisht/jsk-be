/**
 * `npm run storage:check` (or `node dist/scripts/storage-check.js` in the container): proves the file
 * storage in .env works by writing, reading and deleting one small object. Run it after setting the
 * S3 values from docs/AWS-SETUP.md.
 */
import { config } from 'dotenv';
config({ quiet: true });
import { parseEnv } from '../config/env';
import { S3Storage, storageFromEnv } from '../infra/storage/storage';

async function main() {
  const env = parseEnv(process.env);
  const storage = storageFromEnv(env);
  const where = env.STORAGE_DRIVER === 's3' ? `s3://${env.S3_BUCKET} (${env.S3_ENDPOINT ?? `AWS ${env.S3_REGION}`})` : `folder ${env.STORAGE_LOCAL_DIR}`;
  const key = `health/storage-check-${Date.now()}.txt`;
  const body = Buffer.from(`JSK storage check ${new Date().toISOString()}\n`);
  try {
    await storage.check();
    await storage.put(key, body, 'text/plain');
    const back = await storage.get(key);
    if (Buffer.compare(back, body) !== 0) throw new Error('read back different bytes');
    await storage.delete(key);
    console.log(`OK: wrote, read and deleted ${key} in ${where}`);
  } catch (e) {
    console.error(`FAILED on ${where}: ${(e as Error).message}`);
    console.error('Check STORAGE_DRIVER / S3_* in .env and the IAM permissions in docs/AWS-SETUP.md §1.2.');
    process.exitCode = 1;
  } finally {
    if (storage instanceof S3Storage) storage.destroy();
  }
}

void main();
