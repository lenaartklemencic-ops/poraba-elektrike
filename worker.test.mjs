import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import worker, { demoPayload, demoReport, report, runDaily, summarize } from './worker.mjs';

test('a day includes the interval ending at midnight and handles both clock changes', () => {
  for (const [day, slots] of [['2026-03-29', 92], ['2026-10-25', 100], ['2026-11-12', 96]]) {
    const payload = demoPayload(day);
    const result = summarize(day, payload);
    assert.equal(result.count, slots);
    assert.equal(result.expected, slots);
    assert.ok(Math.abs(result.kwh - payload.intervalBlocks[0].intervalReadings.reduce((sum, row) => sum + Number(row.value), 0)) < 1e-9);
  }
});

test('missing values are not treated as zero and duplicate intervals count once', () => {
  const day = '2026-11-12';
  const payload = demoPayload(day);
  const rows = payload.intervalBlocks[0].intervalReadings;
  rows[0].value = null;
  rows.push({ ...rows[1] });
  assert.equal(summarize(day, payload).count, 95);
});

test('scheduled reporting reads yesterday and last year and sends one message', async () => {
  const requests = [];
  let deliveryStarted = false;
  const mock = async (url, options) => {
    const requestUrl = new URL(url);
    requests.push(requestUrl);
    if (requestUrl.hostname === 'api.telegram.org') {
      assert.ok(deliveryStarted);
      const body = JSON.parse(options.body);
      assert.equal(body.chat_id, '-100000001');
      assert.match(body.text, /−18,03 %|\-18,03 %/);
      return Response.json({ ok: true });
    }
    assert.equal(options.headers['X-API-TOKEN'], 'synthetic-token');
    assert.equal(requestUrl.searchParams.get('usagePoint'), 'demo-meter');
    const day = requestUrl.searchParams.get('startTime');
    return Response.json(demoPayload(day, day.startsWith('2025') ? 1.22 : 1));
  };
  await runDaily({ MOJ_ELEKTRO_METER: 'demo-meter', MOJ_ELEKTRO_TOKEN: 'synthetic-token', TELEGRAM_TOKEN: 'demo', TELEGRAM_CHAT_ID: '-100000001' },
    new Date('2026-11-13T09:00:00Z'), mock, () => { deliveryStarted = true; });
  assert.deepEqual(requests.slice(0, 2).map(url => url.searchParams.get('startTime')), ['2026-11-12', '2025-11-12']);
  assert.equal(requests.length, 3);
});

test('the public endpoint always serves the synthetic report', async () => {
  const response = worker.fetch(new Request('https://example.test/?live=true'));
  assert.equal(await response.text(), demoReport());
  assert.equal(worker.fetch(new Request('https://example.test/private')).status, 404);
});

test('boiler readings are optional and zero remains a valid result', () => {
  const day = '2026-11-12';
  const full = summarize(day, demoPayload(day));
  assert.match(report(full, null, 0), /Bojler: 0 kWh/);
  assert.doesNotMatch(report(full, null), /Bojler/);
  assert.match(report({ ...full, count: full.count - 1 }, null, 2.4), /Bojler: 2,4 kWh/);
});

test('climate readings stay separate from the boiler and remain visible with incomplete meter data', () => {
  const day = '2026-11-12';
  const full = summarize(day, demoPayload(day));
  assert.match(report(full, null, 2.5, 6.25), /Bojler: 2,5 kWh\.\nKlima: 6,25 kWh/);
  assert.doesNotMatch(report(full, null, 2.5), /Klima:/);
  assert.match(report({ ...full, count: full.count - 1 }, null, null, 0), /Klima: 0 kWh/);
});

test('a valid climate ingest is archived and included in the Telegram report', async t => {
  const instant = new Date('2026-12-07T18:30:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: instant });
  if (!crypto.subtle.timingSafeEqual) {
    crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
    t.after(() => { delete crypto.subtle.timingSafeEqual; });
  }
  const archive = new Map([['boiler:2026-12-06', '2.5']]);
  const env = {
    BOILER_INGEST_TOKEN: 'synthetic-only',
    BOILER_READINGS: {
      async put(key, value) { archive.set(key, value); },
      async get(key) { return JSON.parse(archive.get(key) ?? 'null'); },
    },
    MOJ_ELEKTRO_METER: 'demo-meter', MOJ_ELEKTRO_TOKEN: 'synthetic-token',
    TELEGRAM_TOKEN: 'demo', TELEGRAM_CHAT_ID: '-100000001',
  };
  const url = 'https://example.test/api/climate-daily';
  const submit = (day, token) => worker.fetch(new Request(url, {
    method: 'POST', headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ day, kwh: 3.75 }),
  }), env);
  assert.equal((await submit('2026-12-06', 'wrong-secret!')).status, 401);
  assert.equal((await submit('2026-12-05', env.BOILER_INGEST_TOKEN)).status, 400);
  assert.equal((await submit('2026-12-06', env.BOILER_INGEST_TOKEN)).status, 204);
  assert.equal(archive.get('climate:2026-12-06'), '3.75');
  assert.equal(archive.get('boiler:2026-12-06'), '2.5');
  const mock = async (target, options) => {
    const requestUrl = new URL(target);
    if (requestUrl.hostname === 'api.telegram.org') {
      assert.match(JSON.parse(options.body).text, /Bojler: 2,5 kWh\.\nKlima: 3,75 kWh/);
      return Response.json({ ok: true });
    }
    return Response.json(demoPayload(requestUrl.searchParams.get('startTime')));
  };
  await runDaily(env, instant, mock);
});

test('the boiler endpoint is disabled until configured and rejects an unauthenticated write', async () => {
  const request = new Request('https://example.test/api/boiler-daily', { method: 'POST' });
  assert.equal((await worker.fetch(request, {})).status, 404);
  const env = {
    BOILER_INGEST_TOKEN: 'synthetic-only',
    BOILER_READINGS: { put() { assert.fail('Unexpected write'); } },
  };
  assert.equal((await worker.fetch(request, env)).status, 401);
  assert.equal((await worker.fetch(new Request(request.url), env)).status, 405);
  assert.doesNotMatch(await worker.fetch(new Request('https://example.test/'), env).text(), /Bojler/);
});
