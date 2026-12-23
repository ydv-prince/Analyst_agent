import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import {
  buildDockerArgs,
  resolveArtifactPath,
  executePython,
  PNG_MAGIC,
  MAX_CODE_BYTES,
  MAX_OUTPUT_BYTES,
  _setSandboxProviderForTesting,
  _resetSandboxProviderForTesting
} from '../src/services/sandboxRunner.js';
import { extractExecutablePythonBlock } from '../src/controllers/chatController.js';

const tempRoots = [];

afterEach(async () => {
  _resetSandboxProviderForTesting();
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('sandboxRunner.buildDockerArgs', () => {
  it('includes strict isolation flags and read-only dataset mount', () => {
    const args = buildDockerArgs({
      containerName: 'analyst-sb-test',
      scriptPath: '/tmp/script.py',
      outDir: '/tmp/out',
      datasetPath: '/var/uploads/sales.csv',
      image: 'analyst-sandbox:latest'
    });

    expect(args).toContain('--network=none');
    expect(args).toContain('--read-only');
    expect(args).toContain('--cap-drop=ALL');
    expect(args).toContain('--security-opt=no-new-privileges');
    expect(args).toContain('--memory=256m');
    expect(args).toContain('--memory-swap=256m');
    expect(args).toContain('--cpus=0.5');
    expect(args).toContain('--pids-limit=64');
    expect(args).toContain('fsize=10485760:10485760');
    expect(args).toContain('nofile=64:64');
    expect(args).toContain('1000:1000');
    expect(args.some((a) => a.startsWith('DATASET_PATH=/data/dataset.csv'))).toBe(true);
    expect(args.some((a) => a.endsWith(':/data/dataset.csv:ro'))).toBe(true);
    expect(args.some((a) => a.endsWith(':/work/script.py:ro'))).toBe(true);
    expect(args.some((a) => a.endsWith(':/out:rw'))).toBe(true);
    expect(args.slice(-3)).toEqual(['analyst-sandbox:latest', 'python', '-I', '/work/script.py'].slice(-3));
  });
});

describe('sandboxRunner.resolveArtifactPath', () => {
  it('accepts valid UUID .png names and rejects traversal or non-png extensions', () => {
    const userId = '6734c7a5f1e8a93b4c111111';
    const sessionId = '6734c7a5f1e8a93b4c222222';
    const validUuid = '123e4567-e89b-12d3-a456-426614174000.png';

    const resolved = resolveArtifactPath({ userId, sessionId, filename: validUuid });
    expect(resolved.endsWith(path.join(userId, sessionId, 'artifacts', validUuid))).toBe(true);

    expect(() => resolveArtifactPath({ userId, sessionId, filename: '../evil.png' })).toThrow(/UUID .png/);
    expect(() => resolveArtifactPath({ userId, sessionId, filename: 'chart.svg' })).toThrow(/UUID .png/);
  });
});

describe('sandboxRunner.executePython', () => {
  it('caps output, rejects fake PNGs, caps artifacts at 4, and enforces code size limit', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'analyst-art-'));
    tempRoots.push(root);
    const userId = '6734c7a5f1e8a93b4c111111';
    const sessionId = '6734c7a5f1e8a93b4c222222';

    const validPng = Buffer.concat([PNG_MAGIC, Buffer.from('fake-idat-body')]);
    const fakePng = Buffer.from('not-a-real-png');

    _setSandboxProviderForTesting({
      async run() {
        return {
          stdout: 'A'.repeat(MAX_OUTPUT_BYTES + 500),
          stderr: 'warn',
          exitCode: 0,
          timedOut: true,
          durationMs: 42,
          rawArtifacts: [
            { buffer: fakePng },
            { buffer: validPng },
            { buffer: validPng },
            { buffer: validPng },
            { buffer: validPng },
            { buffer: validPng }
          ]
        };
      }
    });

    const result = await executePython({
      userId,
      sessionId,
      code: 'print("hello")',
      uploadsRoot: root
    });

    expect(Buffer.byteLength(result.stdout, 'utf8')).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);
    expect(result.stdout).toContain('...[output truncated]');
    expect(result.timedOut).toBe(true);
    expect(result.artifacts).toHaveLength(4);
    expect(result.artifacts[0].url).toMatch(new RegExp(`^/api/sessions/${sessionId}/artifacts/[0-9a-f-]+\\.png$`));

    const oversizedCode = 'x'.repeat(MAX_CODE_BYTES + 1);
    await expect(
      executePython({ userId, sessionId, code: oversizedCode, uploadsRoot: root })
    ).rejects.toThrow(/maximum allowed size/);
  });
});

describe('chatController.extractExecutablePythonBlock', () => {
  it('extracts ```python-exec``` blocks and ignores plain ```python``` blocks', () => {
    const withExec = 'Running check:\n```python-exec\nprint(1 + 2)\n```\nDone.';
    expect(extractExecutablePythonBlock(withExec)).toBe('print(1 + 2)');

    const plainPython = 'Example:\n```python\nprint("not executed")\n```';
    expect(extractExecutablePythonBlock(plainPython)).toBeNull();

    expect(extractExecutablePythonBlock('No code here')).toBeNull();
  });
});
