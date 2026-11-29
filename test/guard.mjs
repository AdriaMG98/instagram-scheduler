// Loaded by every test (and by the processes the tests spawn, via NODE_OPTIONS=--import):
// any request to a host other than the local fakes fails loudly, so a test can never reach Meta.

const realFetch = globalThis.fetch;
const ALLOWED = /^(127\.0\.0\.1|localhost|[a-z0-9.-]+\.invalid)(:\d+)?$/i;

globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (!ALLOWED.test(url.host)) throw new Error(`test guard: blocked a request to ${url.host}`);
  return realFetch(input, init);
};
