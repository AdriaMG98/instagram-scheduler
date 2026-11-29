// What a post is, and the checks every post passes before anything else touches it.

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const TYPES = ['reel', 'image', 'carousel'];
export const MAX_CAPTION = 2200;
const VIDEO_EXT = /\.(mp4|mov)$/i;

export class PostError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PostError';
    this.code = 'invalid_post';
    this.retryable = false;
  }
}

export function isUrl(value) {
  return /^https:\/\/[^\s]+$/i.test(value);
}

export function isVideo(value) {
  return VIDEO_EXT.test(value.split('?')[0]);
}

/**
 * Validates a post and returns a normalised copy.
 * - reel: exactly one video, as a local .mp4/.mov file (uploaded by the tool) or a public https URL.
 * - image: exactly one public https image URL.
 * - carousel: 2 to 10 public https URLs (images, or .mp4/.mov videos).
 * Instagram downloads images itself, so images always need a public https URL.
 */
export function normalizePost(input, { cwd = process.cwd() } = {}) {
  const fail = (m) => {
    throw new PostError(m);
  };
  if (input === null || typeof input !== 'object') fail('A post must be an object.');
  const type = input.type;
  if (!TYPES.includes(type)) fail(`Unknown type "${String(type)}". Use one of: ${TYPES.join(', ')}.`);
  const caption = typeof input.caption === 'string' ? input.caption.trim() : '';
  if (caption === '') fail('The caption is empty.');
  if (caption.length > MAX_CAPTION) fail(`The caption has ${caption.length} characters; Instagram allows ${MAX_CAPTION}.`);
  const raw = Array.isArray(input.media) ? input.media : typeof input.media === 'string' ? [input.media] : [];
  const media = raw.map((m) => (typeof m === 'string' ? m.trim() : '')).filter((m) => m !== '');
  if (media.length !== raw.length) fail('Every media item must be a non-empty string.');

  if (type === 'reel') {
    if (media.length !== 1) fail('A reel takes exactly one video.');
    const m = media[0];
    if (isUrl(m)) {
      if (!isVideo(m)) fail('A reel URL must point to an .mp4 or .mov file.');
    } else {
      if (!isVideo(m)) fail('A reel file must be .mp4 or .mov.');
      const abs = resolve(cwd, m);
      if (!existsSync(abs) || !statSync(abs).isFile()) fail(`Video file not found: ${abs}`);
      media[0] = abs;
    }
  } else if (type === 'image') {
    if (media.length !== 1) fail('An image post takes exactly one image.');
    if (!isUrl(media[0]) || isVideo(media[0])) fail('An image must be a public https URL to an image (Instagram downloads it).');
  } else {
    if (media.length < 2 || media.length > 10) fail('A carousel takes 2 to 10 items.');
    for (const m of media) if (!isUrl(m)) fail(`Carousel items must be public https URLs: ${m}`);
  }

  let cover = null;
  if (input.cover !== undefined && input.cover !== null && input.cover !== '') {
    if (type !== 'reel') fail('Only reels take a cover.');
    if (!isUrl(String(input.cover))) fail('The cover must be a public https image URL.');
    cover = String(input.cover);
  }
  return { type, caption, media, cover };
}

/** Parses a date for scheduling. Without an offset, the time is read in this machine's time zone (TZ). */
export function parseWhen(value, now = Date.now()) {
  if (typeof value !== 'string' || value.trim() === '') throw new PostError('Missing the date (--at).');
  const v = value.trim().replace(' ', 'T');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.test(v)) {
    throw new PostError(`Unrecognised date "${value}". Use 2026-12-01T10:00 (local time) or 2026-12-01T10:00+01:00.`);
  }
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new PostError(`Invalid date "${value}".`);
  if (ms <= now) throw new PostError(`The date ${new Date(ms).toISOString()} is in the past.`);
  return new Date(ms).toISOString();
}

export function normalizeCaption(text) {
  return (text ?? '').trim().replace(/\s+/g, ' ');
}
