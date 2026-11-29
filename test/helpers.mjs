import './guard.mjs';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

import { createFakeGraph, FAKE_IG, FAKE_TOKEN } from '../demo/fake-graph.mjs';
import { createGraphClient } from '../lib/graph.mjs';

export { createFakeGraph, FAKE_IG, FAKE_TOKEN };

export function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'igs-test-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function videoFile(dir, name = 'clip.mp4', size = 1234) {
  const p = join(dir, name);
  writeFileSync(p, Buffer.alloc(size, 1));
  return p;
}

export function fakeClient(fakeOptions = {}, clientOptions = {}) {
  const fake = createFakeGraph(fakeOptions);
  const warnings = [];
  const client = createGraphClient({
    token: FAKE_TOKEN,
    igUserId: FAKE_IG,
    fetch: fake.fetch,
    graphUrl: 'http://graph.invalid',
    uploadUrl: 'http://upload.invalid',
    wait: async () => {},
    warn: (m) => warnings.push(m),
    ...clientOptions,
  });
  return { fake, client, warnings };
}
