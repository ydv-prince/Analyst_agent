import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const UPLOADS_ROOT = path.resolve(__dirname, '..', '..', 'uploads');
export const MAX_DATASET_BYTES = 10 * 1024 * 1024; // 10 MB
export const SUPPORTED_DATASET_EXTENSIONS = ['.csv', '.tsv', '.json', '.ndjson'];

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

function createDatasetError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function assertContainedPath(targetPath, rootDir = UPLOADS_ROOT) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createDatasetError(400, 'INVALID_DATASET_PATH', 'Dataset path escapes the allowed storage root.');
  }
  return resolvedTarget;
}

/**
 * Strips any directory components, rejects control characters, and enforces supported dataset extensions.
 * Never returns a raw path suitable for direct disk naming.
 */
export function sanitizeOriginalFilename(rawName) {
  if (typeof rawName !== 'string' || !rawName.trim()) {
    throw createDatasetError(400, 'INVALID_FILENAME', 'A non-empty dataset filename must be provided.');
  }

  // Normalize Windows/POSIX slashes before taking basename to neutralize traversal attempts
  const normalizedSlashes = rawName.trim().replace(/\\/g, '/');
  const base = path.posix.basename(normalizedSlashes).trim();

  if (!base || base === '.' || base === '..' || /[\x00-\x1f\x7f]/.test(base)) {
    throw createDatasetError(400, 'INVALID_FILENAME', 'Dataset filename contains invalid characters.');
  }

  const ext = path.extname(base).toLowerCase();
  if (!SUPPORTED_DATASET_EXTENSIONS.includes(ext)) {
    throw createDatasetError(
      400,
      'UNSUPPORTED_DATASET_FORMAT',
      `Unsupported dataset format '${ext || 'none'}'. Supported formats: ${SUPPORTED_DATASET_EXTENSIONS.join(', ')}`
    );
  }

  return {
    originalName: base.slice(0, 255),
    ext
  };
}

/**
 * Validates raw dataset buffer size and rejects NUL-containing binary payloads.
 */
export function validateDatasetBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw createDatasetError(400, 'EMPTY_DATASET', 'Dataset payload cannot be empty.');
  }
  if (buffer.length > MAX_DATASET_BYTES) {
    throw createDatasetError(
      413,
      'DATASET_TOO_LARGE',
      `Dataset exceeds the maximum allowed size of ${Math.floor(MAX_DATASET_BYTES / (1024 * 1024))} MB.`
    );
  }
  if (buffer.includes(0)) {
    throw createDatasetError(400, 'BINARY_FILE_REJECTED', 'Binary files with NUL bytes are not supported.');
  }
  return buffer;
}

/**
 * Persists a validated dataset buffer under UPLOADS_ROOT/<userId>/<sessionId>/<uuid><ext>.
 */
export async function saveDatasetBuffer({ userId, sessionId, originalFilename, buffer, uploadsRoot = UPLOADS_ROOT }) {
  const userStr = String(userId || '').trim();
  const sessionStr = String(sessionId || '').trim();
  if (!OBJECT_ID_RE.test(userStr) || !OBJECT_ID_RE.test(sessionStr)) {
    throw createDatasetError(400, 'INVALID_IDENTIFIER', 'Valid userId and sessionId are required for dataset storage.');
  }

  const { originalName, ext } = sanitizeOriginalFilename(originalFilename);
  validateDatasetBuffer(buffer);

  const sessionDir = assertContainedPath(path.join(uploadsRoot, userStr, sessionStr), uploadsRoot);
  await fs.mkdir(sessionDir, { recursive: true });

  const diskFilename = `${crypto.randomUUID()}${ext}`;
  const datasetPath = assertContainedPath(path.join(sessionDir, diskFilename), uploadsRoot);
  await fs.writeFile(datasetPath, buffer);

  return {
    datasetPath,
    originalName,
    ext,
    sizeBytes: buffer.length
  };
}

/**
 * Safely deletes a stored dataset file if it resides inside uploadsRoot.
 */
export async function deleteDatasetFile(datasetPath, uploadsRoot = UPLOADS_ROOT) {
  if (!datasetPath || typeof datasetPath !== 'string') {
    return false;
  }
  const resolved = assertContainedPath(datasetPath, uploadsRoot);
  try {
    await fs.unlink(resolved);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
}

/**
 * Safely deletes the entire dataset directory for a deleted session.
 */
export async function deleteSessionDatasetDir({ userId, sessionId, uploadsRoot = UPLOADS_ROOT }) {
  const userStr = String(userId || '').trim();
  const sessionStr = String(sessionId || '').trim();
  if (!OBJECT_ID_RE.test(userStr) || !OBJECT_ID_RE.test(sessionStr)) {
    return false;
  }

  const sessionDir = assertContainedPath(path.join(uploadsRoot, userStr, sessionStr), uploadsRoot);
  await fs.rm(sessionDir, { recursive: true, force: true });
  return true;
}

export default {
  UPLOADS_ROOT,
  MAX_DATASET_BYTES,
  SUPPORTED_DATASET_EXTENSIONS,
  sanitizeOriginalFilename,
  validateDatasetBuffer,
  saveDatasetBuffer,
  deleteDatasetFile,
  deleteSessionDatasetDir
};
