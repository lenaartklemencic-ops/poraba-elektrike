import { test } from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import dashboard from './dashboard.mjs';
import worker, { demoPayload, readDashboardYesterday } from './worker.mjs';
const refreshToken = 'synthetic-refresh-token';

const origin = 'https://dashboard.example.test';
const instant = new Date('2026-12-03T08:30:00Z');
const yesterday = '2026-12-02';
const archived = { kwh: 21.75, amount: 3.42, costLabel: 'Ocena stroška', previousKwh: 20 };

function memoryKv(initial = {}) {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    async get(key) {
      if (Array.isArray(key)) return new Map(key.map(item => [item, entries.get(item) ?? null]));
      return entries.get(key) ?? null;
    },
    async put(key, json) { entries.set(key, JSON.parse(json)); },
  };
}

function dashboardEnv(t, yesterdayResult, initial) {
  t.mock.timers.enable({ apis: ['Date'], now: instant });
  return {
    DASHBOARD_PASSWORD: 'synthetic-password-for-local-tests',
    DASHBOARD_REFRESH_TOKEN: refreshToken,
    BOILER_READINGS: memoryKv(initial),
    DAILY_READINGS: { fetch: t.mock.fn(async (url, options) => {
      assert.equal(new URL(url).pathname, '/api/dashboard-yesterday');
      assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + refreshToken);
      return Response.json(await yesterdayResult());
    }) },
  };
}

async function openDashboard(t, env, query = '') {
  // Node's Web Crypto lacks the Cloudflare extension used by the login handler.
  if (!crypto.subtle.timingSafeEqual) {
    crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
    t.after(() => { delete crypto.subtle.timingSafeEqual; });
  }
  const login = await dashboard.fetch(new Request(origin + '/prijava', {
    method: 'POST', headers: { origin }, body: new URLSearchParams({ password: env.DASHBOARD_PASSWORD }),
  }), env);
  assert.equal(login.status, 303);
  const cookie = login.headers.get('set-cookie').split(';', 1)[0];
  const page = await dashboard.fetch(new Request(origin + '/' + query, { headers: { cookie } }), env);
  assert.equal(page.status, 200);
  return page.text();
}

const retry = /<meta\b(?=[^>]*http-equiv=["']?refresh\b)(?=[^>]*content=["']?900\b)[^>]*>/i;

test('a private dashboard visit shows fresh totals before they propagate through KV', async t => {
  const env = dashboardEnv(t, async () => ({ day: yesterday, record: archived }), {
    ['boiler:' + yesterday]: 2.5, ['climate:' + yesterday]: 5.25,
  });
  const html = await openDashboard(t, env);
  assert.equal(env.DAILY_READINGS.fetch.mock.callCount(), 1);
  assert.match(html, /21,75/);
  assert.match(html, /3,42/);
  assert.match(html, /2,5/);
  assert.match(html, /<h2>Klima<\/h2><p class="value">5,25 <span>kWh<\/span>/);
  assert.match(html, /bojler 2,5 kWh, klima 5,25 kWh/);
});

test('visitors on the login screen cannot trigger household data collection', async t => {
  const env = dashboardEnv(t, () => assert.fail('Unexpected call'));
  const page = await dashboard.fetch(new Request(origin), env);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /action="\/prijava"/);
  assert.equal(env.DAILY_READINGS.fetch.mock.callCount(), 0);
});

test('an archived zero-consumption day is complete and avoids querying the meter', async t => {
  const env = dashboardEnv(t, () => assert.fail('Unexpected call'), {
    ['daily:' + yesterday]: { ...archived, kwh: 0, amount: 0 },
  });
  const html = await openDashboard(t, env);
  assert.equal(env.DAILY_READINGS.fetch.mock.callCount(), 0);
  assert.match(html, /0 <span>kWh<\/span>/);
  assert.match(html, retry);
});

test('browsing another day leaves the live source alone', async t => {
  const env = dashboardEnv(t, () => assert.fail('Unexpected call'));
  const html = await openDashboard(t, env, '?day=2026-12-01');
  assert.equal(env.DAILY_READINGS.fetch.mock.callCount(), 0);
  assert.doesNotMatch(html, retry);
  assert.match(html, /odčitek klime manjka/);
});

for (const [description, binding] of [
  ['a partial reading', async () => ({ day: yesterday, count: 42, expected: 96 })],
  ['a temporary error', async () => { throw new Error('Temporary error'); }],
]) {
  test('the dashboard retries after ' + description + ' and preserves available boiler data', async t => {
    const env = dashboardEnv(t, binding, { ['boiler:' + yesterday]: 2.5 });
    const html = await openDashboard(t, env);
    assert.equal(env.DAILY_READINGS.fetch.mock.callCount(), 1);
    assert.match(html, retry);
    assert.match(html, /2,5/);
    assert.equal(env.BOILER_READINGS.entries.has('daily:' + yesterday), false);
  });
}

function meterEnv() {
  return {
    MOJ_ELEKTRO_METER: 'synthetic-meter',
    MOJ_ELEKTRO_TOKEN: 'synthetic-token',
    BOILER_READINGS: memoryKv(),
  };
}

test('the meter route does not return private data without the refresh token', async () => {
  const url = 'https://worker.example.test/api/dashboard-yesterday';
  const env = { ...meterEnv(), DASHBOARD_REFRESH_TOKEN: refreshToken };
  assert.equal((await worker.fetch(new Request(url), env)).status, 401);
  assert.equal((await worker.fetch(new Request(url, { method: 'POST' }), env)).status, 405);
});

test('reading for the dashboard archives a complete record without Telegram credentials or delivery', async () => {
  const env = meterEnv();
  const requested = [];
  const result = await readDashboardYesterday(env, instant, async url => {
    const request = new URL(url);
    assert.equal(request.hostname, 'api.informatika.si');
    const day = request.searchParams.get('startTime');
    requested.push(day);
    return Response.json(demoPayload(day, day === yesterday ? 2 : 1));
  });
  assert.deepEqual(requested.sort(), ['2025-12-02', yesterday]);
  assert.equal(result.day, yesterday);
  assert.ok(result.record.kwh > 0);
  assert.ok(result.record.amount > 0);
  assert.equal(result.record.kwh, 2 * result.record.previousKwh);
  assert.deepEqual(env.BOILER_READINGS.entries.get('daily:' + yesterday), result.record);
});

test('the meter service returns the number of intervals without publishing a partial total', async () => {
  const env = meterEnv();
  const result = await readDashboardYesterday(env, instant, async url => {
    const request = new URL(url);
    assert.equal(request.hostname, 'api.informatika.si');
    const day = request.searchParams.get('startTime');
    const payload = demoPayload(day);
    if (day === yesterday) payload.intervalBlocks[0].intervalReadings.pop();
    return Response.json(payload);
  });
  assert.equal(result.day, yesterday);
  assert.equal(result.count, 95);
  assert.equal(result.expected, 96);
  assert.equal(result.record == null, true);
  assert.equal(env.BOILER_READINGS.entries.has('daily:' + yesterday), false);
});
