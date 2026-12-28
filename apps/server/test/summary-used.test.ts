// Which model wrote Send to…'s last summary is the host's to keep, so every device starts with it
// (docs/spec/02-sessions.md, SES-18): one that failed isn't, nor one nobody you know asked for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startAh, cleanup, http, signIn } from './helpers.ts';

/** Answers as the model asked for: `gone` as one its provider took away, any other with its name. */
async function provider() {
  const server = createServer((req, res) => {
    let said = '';
    req.on('data', (d) => (said += d));
    req.on('end', () => {
      const { model } = JSON.parse(said || '{}');
      res.setHeader('content-type', 'application/json');
      if (model === 'gone') res.statusCode = 404;
      res.end(JSON.stringify(model === 'gone' ? { error: { message: 'The requested model was not found', type: 'invalid_request_error' } } : { choices: [{ message: { content: `By ${model}.` } }] }, null, 2));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, close: () => server.close() };
}

test('a summary that came is what the next one starts with; a failed one, and one asked by nobody known, is not', async () => {
  const p = await provider();
  const ah = await startAh({ auth: { mode: 'on' } });
  try {
    const cookie = await signIn(ah);
    const as = (method: string, path: string, body?: unknown) => http(ah, method, path, { cookie, ...(body ? { body } : {}) });
    const add = async (name: string, model: string) => (await as('POST', '/api/subscriptions', { name, baseUrl: p.url, model, apiKey: 'k' })).json().id as string;
    const used = async () => (await as('GET', '/api/summarize/used')).json().used;
    const [muse, claude, gemini] = [await add('muse', 'gone'), await add('Claude', 'opus'), await add('Gemini', 'flash')];
    assert.equal((await http(ah, 'GET', '/api/hello')).json().features.summaryUsed, 1);
    assert.deepEqual(await used(), []);

    const failed = await as('POST', '/api/summarize', { text: 'User:\nhi', subscriptionId: muse });
    assert.equal(failed.status, 502);
    assert.equal(failed.json().error, 'chat provider: 404 The requested model was not found', 'the provider’s own words, not its JSON');
    assert.deepEqual(await used(), [], 'it failed: not remembered');

    const came = await as('POST', '/api/summarize', { text: 'User:\nhi', subscriptionId: claude });
    assert.deepEqual([came.status, came.json()], [200, { summary: 'By opus.' }], came.body);
    assert.deepEqual(await used(), [claude]);
    assert.equal((await as('POST', '/api/summarize', { text: 'User:\nhi', subscriptionId: gemini })).status, 200);
    assert.deepEqual(await used(), [gemini, claude]);

    // A program with this host's token gets its summary, and changes nothing of yours.
    const local = { token: ah.localToken() };
    assert.equal((await http(ah, 'POST', '/api/summarize', { ...local, body: { text: 'User:\nhi', subscriptionId: claude } })).status, 200);
    assert.deepEqual(await used(), [gemini, claude]);
    assert.equal((await http(ah, 'PUT', '/api/summarize/used', { ...local, body: { id: 'none' } })).status, 403);

    assert.equal((await as('PUT', '/api/summarize/used', { id: claude })).status, 400, 'a model counts once it wrote one');
    assert.deepEqual((await as('PUT', '/api/summarize/used', { id: 'none' })).json(), { used: ['none', gemini, claude] });
    assert.equal((await as('DELETE', `/api/subscriptions/${gemini}`)).status, 200);
    assert.deepEqual(await used(), ['none', claude], 'taken away, it is gone from here');
    assert.equal((await as('GET', '/api/subscriptions')).json().find((s: any) => s.isDefault).id, muse, 'Settings’ own choice stays as it was');
  } finally {
    await cleanup(ah);
    p.close();
  }
});
