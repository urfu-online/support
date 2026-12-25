import test from 'node:test';
import assert from 'node:assert/strict';
import { createBridgeApp, createNotConfiguredApp } from '../dist/index.js';

const config = {
  channel: 'vk',
  port: 8080,
  zammadUrl: 'http://127.0.0.1:1',
  zammadToken: 'token',
  zammadGroupId: 1,
  redisUrl: 'redis://127.0.0.1:1',
  outboundSecret: 'outbound-secret',
  ticketTitlePrefix: 'VK',
  endClosesTicket: true,
  goodbyeMessage: 'bye',
};

async function listen(t, app) {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test('outbound доступен только по внутреннему пути, не под публичным префиксом', async (t) => {
  const app = createBridgeApp({
    config,
    store: { ping: async () => 'PONG', getExternalId: async () => null },
    zammad: {},
    sendToMessenger: async () => {},
    pathPrefix: '/bridges/vk',
  });
  const base = await listen(t, app);

  const health = await fetch(`${base}/bridges/vk/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, channel: 'vk' });

  const bareHealth = await fetch(`${base}/health`);
  assert.equal(bareHealth.status, 200);

  const prefixedInternal = await fetch(`${base}/bridges/vk/internal/zammad-outbound`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-secret': 'outbound-secret' },
    body: JSON.stringify({ ticket_id: 1, article: { sender: 'agent', body: 'hi', internal: false } }),
  });
  assert.equal(prefixedInternal.status, 404);

  const unauthorized = await fetch(`${base}/internal/zammad-outbound`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(unauthorized.status, 401);

  const internal = await fetch(`${base}/internal/zammad-outbound`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-bridge-secret': 'outbound-secret' },
    body: JSON.stringify({ ticket_id: 1, article: { sender: 'agent', body: 'hi', internal: false } }),
  });
  assert.equal(internal.status, 200);
  assert.deepEqual(await internal.json(), { skipped: true, reason: 'no_external_mapping' });
});

test('незаконфигурированный мост отвечает 503 и не падает', async (t) => {
  const app = createNotConfiguredApp({
    channel: 'max',
    missing: ['MAX_BOT_TOKEN'],
    pathPrefix: '/bridges/max',
  });
  const base = await listen(t, app);

  for (const path of ['/health', '/bridges/max/health']) {
    const response = await fetch(`${base}${path}`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      ok: false,
      channel: 'max',
      error: 'not_configured',
      missing: ['MAX_BOT_TOKEN'],
    });
  }

  const webhook = await fetch(`${base}/bridges/max/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(webhook.status, 503);
});
