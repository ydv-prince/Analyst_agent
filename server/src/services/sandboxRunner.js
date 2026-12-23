import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { UPLOADS_ROOT } from './datasetStorage.js';

export const SANDBOX_IMAGE = process.env.SANDBOX_DOCKER_IMAGE || 'analyst-sandbox:latest';
export const DEFAULT_SANDBOX_TIMEOUT_MS = 15000;
export const MAX_CODE_BYTES = 32 * 1024;
export const MAX_OUTPUT_BYTES = 64 * 1024;
export const MAX_ARTIFACTS = 4;
export const MAX_ARTIFACT_BYTES = 2 * 1024 * 1024;
export const ARTIFACT_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/i;
export const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const OBJECT_ID_RE = /^[0-9a-fA-F]{24}$/;

function createSandboxError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

/**
 * Checks PNG magic header bytes to prevent spoofed non-PNG payloads.
 */
export function isValidPngBuffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= PNG_MAGIC.length && buf.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

/**
 * Truncates text to a strict UTF-8 byte ceiling.
 */
export function truncateOutput(text, maxBytes = MAX_OUTPUT_BYTES) {
  const str = typeof text === 'string' ? text : '';
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) {
    return str;
  }
  const suffix = '\n...[output truncated]';
  const suffixBytes = Buffer.byteLength(suffix, 'utf8');
  const headLimit = Math.max(0, maxBytes - suffixBytes);
  return `${buf.subarray(0, headLimit).toString('utf8')}${suffix}`;
}

/**
 * Resolves and strictly validates a session artifact path inside uploadsRoot.
 */
export function resolveArtifactPath({ userId, sessionId, filename, uploadsRoot = UPLOADS_ROOT }) {
  const userStr = String(userId || '').trim();
  const sessionStr = String(sessionId || '').trim();
  if (!OBJECT_ID_RE.test(userStr) || !OBJECT_ID_RE.test(sessionStr)) {
    throw createSandboxError(400, 'INVALID_IDENTIFIER', 'Valid userId and sessionId are required.');
  }

  if (typeof filename !== 'string' || !ARTIFACT_FILENAME_RE.test(filename.trim())) {
    throw createSandboxError(400, 'INVALID_ARTIFACT_NAME', 'Artifact filename must be a valid UUID .png name.');
  }

  const normalizedName = filename.trim();
  const resolvedRoot = path.resolve(uploadsRoot);
  const resolvedTarget = path.resolve(resolvedRoot, userStr, sessionStr, 'artifacts', normalizedName);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw createSandboxError(400, 'INVALID_ARTIFACT_NAME', 'Artifact path escapes the allowed storage root.');
  }

  return resolvedTarget;
}

/**
 * Builds hardened Docker CLI argument array for isolated Python execution.
 * Never uses shell interpolation.
 */
export function buildDockerArgs({
  containerName,
  scriptPath,
  outDir,
  datasetPath = null,
  image = SANDBOX_IMAGE
}) {
  const args = [
    'run',
    '--rm',
    '--name',
    containerName,
    '--network=none',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,noexec,nosuid,size=64m',
    '--memory=256m',
    '--memory-swap=256m',
    '--cpus=0.5',
    '--pids-limit=64',
    '--ulimit',
    'fsize=10485760:10485760',
    '--ulimit',
    'nofile=64:64',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user',
    '1000:1000',
    '-e',
    'OUTPUT_DIR=/out'
  ];

  if (datasetPath && typeof datasetPath === 'string') {
    const ext = path.extname(datasetPath).toLowerCase() || '.csv';
    const containerDataset = `/data/dataset${ext}`;
    args.push('-e', `DATASET_PATH=${containerDataset}`);
    args.push('-v', `${path.resolve(datasetPath)}:${containerDataset}:ro`);
  }

  args.push(
    '-v',
    `${path.resolve(scriptPath)}:/work/script.py:ro`,
    '-v',
    `${path.resolve(outDir)}:/out:rw`,
    image,
    'python',
    '-I',
    '/work/script.py'
  );

  return args;
}

/**
 * Ephemeral Docker-based Python sandbox provider.
 */
export class DockerSandboxProvider {
  async run({ code, datasetPath = null, timeoutMs = DEFAULT_SANDBOX_TIMEOUT_MS }) {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'analyst-sb-'));
    const scriptPath = path.join(tempDir, 'script.py');
    const outDir = path.join(tempDir, 'out');
    const containerName = `analyst-sb-${crypto.randomUUID()}`;

    try {
      await fs.mkdir(outDir, { recursive: true });
      await fs.writeFile(scriptPath, code, 'utf8');
      // Ensure container UID 1000 can write /out and read /work/script.py even if host Node UID differs
      await fs.chmod(outDir, 0o777).catch(() => {});
      await fs.chmod(scriptPath, 0o644).catch(() => {});

      const resolvedImage = process.env.SANDBOX_DOCKER_IMAGE || SANDBOX_IMAGE;
      const args = buildDockerArgs({
        containerName,
        scriptPath,
        outDir,
        datasetPath,
        image: resolvedImage
      });

      const startedAt = Date.now();
      let cleanupPromise = null;
      const execResult = await new Promise((resolve, reject) => {
        const child = spawn('docker', args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true
        });

        const stdoutChunks = [];
        const stderrChunks = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let stdoutTruncated = false;
        let stderrTruncated = false;
        let timedOut = false;
        let settled = false;

        const appendChunk = (chunk, chunks, currentBytes, isTruncated) => {
          if (isTruncated) return { bytes: currentBytes, truncated: true };
          const remaining = MAX_OUTPUT_BYTES - currentBytes;
          if (chunk.length <= remaining) {
            chunks.push(chunk);
            return { bytes: currentBytes + chunk.length, truncated: false };
          }
          if (remaining > 0) {
            chunks.push(chunk.subarray(0, remaining));
          }
          return { bytes: MAX_OUTPUT_BYTES, truncated: true };
        };

        child.stdout.on('data', (chunk) => {
          const res = appendChunk(chunk, stdoutChunks, stdoutBytes, stdoutTruncated);
          stdoutBytes = res.bytes;
          stdoutTruncated = res.truncated;
        });

        child.stderr.on('data', (chunk) => {
          const res = appendChunk(chunk, stderrChunks, stderrBytes, stderrTruncated);
          stderrBytes = res.bytes;
          stderrTruncated = res.truncated;
        });

        const timer = setTimeout(() => {
          timedOut = true;
          child.kill('SIGKILL');
          // Force remove container and track completion so outDir/tempDir are not raced
          cleanupPromise = new Promise((done) => {
            try {
              const killer = spawn('docker', ['rm', '-f', containerName], {
                stdio: 'ignore',
                windowsHide: true
              });
              killer.on('error', () => done());
              killer.on('close', () => done());
            } catch {
              done();
            }
          });
        }, timeoutMs);

        child.on('error', (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(
            createSandboxError(
              503,
              'SANDBOX_UNAVAILABLE',
              `Docker sandbox is unavailable: ${err.message}`
            )
          );
        });

        child.on('close', (exitCode) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);

          const rawStdout = Buffer.concat(stdoutChunks).toString('utf8');
          const rawStderr = Buffer.concat(stderrChunks).toString('utf8');
          const stdout = stdoutTruncated ? `${rawStdout}\n...[output truncated]` : rawStdout;
          const stderr = stderrTruncated ? `${rawStderr}\n...[output truncated]` : rawStderr;

          if (!timedOut && exitCode !== 0 && /Cannot connect to the Docker daemon|No such image|pull access denied/i.test(stderr)) {
            return reject(
              createSandboxError(
                503,
                'SANDBOX_UNAVAILABLE',
                'Docker execution sandbox is not running or sandbox image is not built.'
              )
            );
          }

          resolve({
            stdout,
            stderr,
            exitCode: typeof exitCode === 'number' ? exitCode : (timedOut ? 137 : 1),
            timedOut,
            durationMs: Date.now() - startedAt
          });
        });
      });

      if (cleanupPromise) {
        await cleanupPromise;
      }

      // Collect up to MAX_ARTIFACTS valid PNG outputs, strictly rejecting symlinks
      const outEntries = (await fs.readdir(outDir).catch(() => []))
        .filter((name) => name.toLowerCase().endsWith('.png'))
        .sort()
        .slice(0, MAX_ARTIFACTS);

      const rawArtifacts = [];
      for (const name of outEntries) {
        const filePath = path.join(outDir, name);
        const stat = await fs.lstat(filePath).catch(() => null);
        if (!stat || stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_ARTIFACT_BYTES) continue;
        const buffer = await fs.readFile(filePath).catch(() => null);
        if (isValidPngBuffer(buffer)) {
          rawArtifacts.push({ buffer });
        }
      }

      return {
        ...execResult,
        rawArtifacts
      };
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

const defaultProvider = new DockerSandboxProvider();
let activeProvider = defaultProvider;

export function _setSandboxProviderForTesting(provider) {
  activeProvider = provider || defaultProvider;
}

export function _resetSandboxProviderForTesting() {
  activeProvider = defaultProvider;
}

/**
 * Executes Python code in the active isolated sandbox provider and persists valid PNG artifacts.
 */
export async function executePython({
  userId,
  sessionId,
  code,
  datasetPath = null,
  timeoutMs = DEFAULT_SANDBOX_TIMEOUT_MS,
  uploadsRoot = UPLOADS_ROOT
}) {
  const userStr = String(userId || '').trim();
  const sessionStr = String(sessionId || '').trim();
  if (!OBJECT_ID_RE.test(userStr) || !OBJECT_ID_RE.test(sessionStr)) {
    throw createSandboxError(400, 'INVALID_IDENTIFIER', 'Valid userId and sessionId are required.');
  }

  if (typeof code !== 'string' || !code.trim()) {
    throw createSandboxError(400, 'INVALID_CODE', 'Python code must be a non-empty string.');
  }
  if (Buffer.byteLength(code, 'utf8') > MAX_CODE_BYTES) {
    throw createSandboxError(413, 'CODE_TOO_LARGE', `Python code exceeds maximum allowed size of ${MAX_CODE_BYTES} bytes.`);
  }

  const runResult = await activeProvider.run({
    code,
    datasetPath,
    timeoutMs
  });

  const stdout = truncateOutput(runResult?.stdout, MAX_OUTPUT_BYTES);
  const stderr = truncateOutput(runResult?.stderr, MAX_OUTPUT_BYTES);
  const exitCode = typeof runResult?.exitCode === 'number' ? runResult.exitCode : 0;
  const timedOut = Boolean(runResult?.timedOut);
  const durationMs = typeof runResult?.durationMs === 'number' ? runResult.durationMs : 0;

  const rawArtifacts = Array.isArray(runResult?.rawArtifacts) ? runResult.rawArtifacts : [];
  const artifacts = [];

  if (rawArtifacts.length > 0) {
    const artifactsDir = path.resolve(uploadsRoot, userStr, sessionStr, 'artifacts');
    for (const item of rawArtifacts) {
      if (artifacts.length >= MAX_ARTIFACTS) break;
      const buf = item?.buffer;
      if (!isValidPngBuffer(buf) || buf.length > MAX_ARTIFACT_BYTES) {
        continue;
      }
      await fs.mkdir(artifactsDir, { recursive: true });
      const filename = `${crypto.randomUUID()}.png`;
      const targetPath = resolveArtifactPath({
        userId: userStr,
        sessionId: sessionStr,
        filename,
        uploadsRoot
      });
      await fs.writeFile(targetPath, buf);
      artifacts.push({
        filename,
        url: `/api/sessions/${sessionStr}/artifacts/${filename}`,
        sizeBytes: buf.length
      });
    }
  }

  return {
    stdout,
    stderr,
    exitCode,
    timedOut,
    durationMs,
    artifacts
  };
}

export default {
  SANDBOX_IMAGE,
  DEFAULT_SANDBOX_TIMEOUT_MS,
  MAX_CODE_BYTES,
  MAX_OUTPUT_BYTES,
  MAX_ARTIFACTS,
  MAX_ARTIFACT_BYTES,
  ARTIFACT_FILENAME_RE,
  PNG_MAGIC,
  isValidPngBuffer,
  truncateOutput,
  resolveArtifactPath,
  buildDockerArgs,
  DockerSandboxProvider,
  executePython,
  _setSandboxProviderForTesting,
  _resetSandboxProviderForTesting
};
