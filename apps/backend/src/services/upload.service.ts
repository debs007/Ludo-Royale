import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { MultipartFile } from '@fastify/multipart';
import { env } from '../config/env';
import { AppError } from '../utils/errors';
import { uuid } from '../utils/crypto';

const SIGNATURES: { ext: string; test: (b: Buffer) => boolean }[] = [
  { ext: 'png', test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { ext: 'jpg', test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'webp', test: (b) => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP' },
  { ext: 'gif', test: (b) => b.subarray(0, 4).toString() === 'GIF8' },
];

export type UploadKind = 'avatars' | 'banners' | 'tournaments';

/** Stores an uploaded image after verifying its magic bytes (the client-sent mimetype is not trusted). */
export async function saveImage(file: MultipartFile, kind: UploadKind): Promise<string> {
  const buf = await file.toBuffer();
  if (buf.length > env.MAX_UPLOAD_MB * 1024 * 1024) throw new AppError('FILE_TOO_LARGE', `Images must be under ${env.MAX_UPLOAD_MB} MB`, 413);
  const sig = SIGNATURES.find((s) => s.test(buf));
  if (!sig) throw new AppError('INVALID_IMAGE', 'Upload a PNG, JPG, WEBP or GIF image', 415);
  const dir = path.resolve(env.UPLOAD_DIR, kind);
  await mkdir(dir, { recursive: true });
  const name = `${uuid()}.${sig.ext}`;
  await writeFile(path.join(dir, name), buf, { mode: 0o644 });
  return `${env.UPLOAD_PUBLIC_PATH}/${kind}/${name}`;
}
