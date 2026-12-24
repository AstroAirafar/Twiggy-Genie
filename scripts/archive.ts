import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resourceRoot } from './resources.ts';

const filename = '1797832421911-twiggy_genie_v1.zip';
const official = 'https://d2ufls9ug2ki79.cloudfront.net/uploaded/' + filename;
const expected = 'c05d33d4d9099778d618b759b38c6c995690047e83b50cb12ba56ad35ce5c68f';
const limit = 8 * 1024 * 1024;

async function download(location: string) {
  try {
    const url = new URL(location);
    if (url.protocol !== 'https:' || url.username || url.password) throw Error();
    const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
    if (!response.ok || !response.body) throw Error();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw Error();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch {
    throw new Error('Cannot download dataset. Check DATASET_URL, HTTPS and network access.');
  }
}

export async function archiveBytes(env: NodeJS.ProcessEnv) {
  if (env.DATASET_PATH && env.DATASET_URL) throw new Error('Choose DATASET_PATH or DATASET_URL');
  const fallback = join(resourceRoot,'Dataset',filename);
  const local = env.DATASET_PATH || (!env.DATASET_URL && existsSync(fallback) ? fallback : undefined);
  let data: Buffer;
  if (local) {
    try { data = readFileSync(local); }
    catch { throw new Error('Cannot read DATASET_PATH'); }
  } else data = await download(env.DATASET_URL || official);
  if (createHash('sha256').update(data).digest('hex') !== expected) throw new Error('Dataset checksum mismatch');
  return data;
}
