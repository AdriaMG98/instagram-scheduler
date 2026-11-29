import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { normalizePost, parseWhen, PostError } from '../lib/post.mjs';
import { tempDir, videoFile } from './helpers.mjs';

const dir = tempDir();
videoFile(dir, 'v.mp4');
const bad = (input, re) => assert.throws(() => normalizePost(input, { cwd: dir }), (e) => e instanceof PostError && re.test(e.message));

describe('normalizePost', () => {
  it('resolves a reel file against the working folder', () => {
    const p = normalizePost({ type: 'reel', media: 'v.mp4', caption: '  Hi  ' }, { cwd: dir });
    assert.equal(p.media[0], `${dir}/v.mp4`);
    assert.equal(p.caption, 'Hi');
    assert.equal(p.cover, null);
  });

  it('rejects what Instagram would reject', () => {
    bad({ type: 'story', media: ['x'], caption: 'c' }, /Unknown type/);
    bad({ type: 'reel', media: ['missing.mp4'], caption: 'c' }, /not found/);
    bad({ type: 'reel', media: ['v.mp4', 'v.mp4'], caption: 'c' }, /exactly one video/);
    bad({ type: 'reel', media: ['photo.jpg'], caption: 'c' }, /\.mp4 or \.mov/);
    bad({ type: 'image', media: ['./a.jpg'], caption: 'c' }, /public https URL/);
    bad({ type: 'image', media: ['http://a.example/a.jpg'], caption: 'c' }, /public https URL/);
    bad({ type: 'carousel', media: ['https://a.example/1.jpg'], caption: 'c' }, /2 to 10/);
    bad({ type: 'carousel', media: Array(11).fill('https://a.example/1.jpg'), caption: 'c' }, /2 to 10/);
    bad({ type: 'image', media: ['https://a.example/a.jpg'], caption: '   ' }, /caption is empty/);
    bad({ type: 'image', media: ['https://a.example/a.jpg'], caption: 'x'.repeat(2201) }, /2200/);
    bad({ type: 'image', media: ['https://a.example/a.jpg'], caption: 'c', cover: 'https://a.example/c.jpg' }, /Only reels/);
  });
});

describe('parseWhen', () => {
  const now = Date.parse('2026-12-01T09:00:00Z');
  it('keeps an explicit offset', () => assert.equal(parseWhen('2026-12-01T11:00+01:00', now), '2026-12-01T10:00:00.000Z'));
  it('accepts a space instead of T', () => assert.equal(parseWhen('2026-12-01 10:30Z', now), '2026-12-01T10:30:00.000Z'));
  it('rejects the past and garbage', () => {
    assert.throws(() => parseWhen('2026-12-01T08:00Z', now), /in the past/);
    assert.throws(() => parseWhen('tomorrow', now), /Unrecognised date/);
  });
});
