const timeZone = 'Europe/Ljubljana';
const quarterHour = 15 * 60_000;
const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone });
const clock = new Intl.DateTimeFormat('sl-SI', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateLabel = new Intl.DateTimeFormat('sl-SI', { timeZone: 'UTC', dateStyle: 'medium' });
const number = new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 2 });
const euro = new Intl.NumberFormat('sl-SI', { style: 'currency', currency: 'EUR' });
const consumptionType = '32.0.2.4.1.2.12.0.0.0.0.0.0.0.0.3.72.0';
const holidays = new Set(['01-01', '01-02', '02-08', '04-27', '05-01', '05-02', '06-25', '08-15', '10-31', '11-01', '12-25', '12-26']);
const easterMondays = new Set(['2025-04-21', '2026-04-06', '2027-03-29']);

export function shiftDate(day, days) {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function midnight(day) {
  const utc = Date.parse(`${day}T00:00:00Z`);
  const localHour = Number(clock.format(utc).slice(0, 2));
  return utc - localHour * 3_600_000;
}

function yearAgo(day) {
  const previous = `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
  return shiftDate(previous, 0) === previous ? previous : previous.replace('-02-29', '-02-28');
}

function isWorkday(day) {
  const weekDay = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekDay >= 1 && weekDay <= 5 && !holidays.has(day.slice(5)) && !easterMondays.has(day);
}

function price(day, hour, weekday) {
  const supply = weekday && hour >= 6 && hour < 22 ? 0.1199 : 0.0979;
  if (day < '2026-03-01' || day > '2026-12-31') return supply * 1.22;
  const season = Number(day.slice(5, 7));
  const summer = season >= 3 && season <= 10;
  const tier = (hour >= 7 && hour < 14) || (hour >= 16 && hour < 20)
    ? 1 : hour >= 6 && hour < 22 ? 2 : 3;
  const block = tier + Number(summer) + Number(!weekday);
  const network = [0, 0.02217, 0.01998, 0.01717, 0.01805, 0.01299][block];
  return (supply + network + 0.00246) * 1.22;
}

export function summarize(day, payload) {
  const start = midnight(day);
  const end = midnight(shiftDate(day, 1));
  const expected = (end - start) / quarterHour;
  const blocks = payload.intervalBlocks;
  if (!Array.isArray(blocks)) throw new Error('Nepričakovan odgovor Moj Elektro.');
  const byEnd = new Map();
  let estimated = 0;

  for (const block of blocks) {
    if (block.readingType !== consumptionType) continue;
    for (const reading of block.intervalReadings ?? []) {
      const stamp = Date.parse(reading.timestamp);
      const raw = reading.value;
      if (!Number.isFinite(stamp) || stamp <= start || stamp > end || (stamp - start) % quarterHour !== 0 || raw == null || raw === '') continue;
      const kwh = Number(raw);
      if (!Number.isFinite(kwh) || kwh < 0) continue;
      const marked = Boolean(reading.readingQualities?.length);
      const existing = byEnd.get(stamp);
      if (existing && existing.kwh !== kwh) throw new Error('Nasprotujoča se odčitka Moj Elektro.');
      byEnd.set(stamp, { kwh, marked: existing?.marked || marked });
    }
  }

  let kwh = 0;
  let amount = 0;
  let peak = { kwh: -1, time: start };
  const weekday = isWorkday(day);
  for (const [stamp, reading] of byEnd) {
    const slotStart = stamp - quarterHour;
    const hour = Number(clock.format(slotStart).slice(0, 2));
    kwh += reading.kwh;
    amount += reading.kwh * price(day, hour, weekday);
    estimated += Number(reading.marked);
    if (reading.kwh > peak.kwh || (reading.kwh === peak.kwh && slotStart < peak.time)) {
      peak = { kwh: reading.kwh, time: slotStart };
    }
  }

  return { day, kwh, amount, peak, count: byEnd.size, expected, estimated,
    costLabel: day >= '2026-03-01' && day <= '2026-12-31' ? 'Ocenjeni strošek porabe' : 'Ocenjeni strošek dobave' };
}

export function report(current, previous, boilerKwh, climateKwh, month, advice = false) {
  const applianceLines = [
    boilerKwh == null ? null : `Bojler: ${number.format(boilerKwh?.kwh ?? boilerKwh)} kWh.`,
    climateKwh == null ? null : `Klima: ${number.format(climateKwh?.kwh ?? climateKwh)} kWh.`,
  ].filter(Boolean);
  const day = dateLabel.format(new Date(`${current.day}T00:00:00Z`));
  const monthLine = month?.count ? `Ta mesec do ${day}: ${number.format(month.kwh)} kWh (${month.count}/${Number(current.day.slice(-2))} dni z odčitkom).` : null;
  const boilerValue = boilerKwh?.kwh ?? boilerKwh;
  const climateValue = climateKwh?.kwh ?? climateKwh;
  const adviceText = boilerValue > 0 && boilerValue >= (climateValue ?? 0)
    ? 'Bojler nastavi na ugodnejši časovni blok pred časom, ko potrebujeta toplo vodo.'
    : 'Urnik klime uskladi s tem, kdaj sta doma. V dražjem bloku se izogni sočasnemu zagonu klime in bojlerja.';
  const tip = advice ? `Nasvet: ${adviceText}` : null;
  const headline = `⚡ Poraba elektrike · ${day}`;
  if (current.count !== current.expected) {
    return [headline, `Moj Elektro je objavil ${current.count}/${current.expected} odčitkov. Dnevni seštevek še ni na voljo.`, ...applianceLines, monthLine, tip].filter(Boolean).join('\n');
  }
  const peakTime = clock.format(current.peak.time);
  const comparison = previous?.count === previous?.expected && previous?.kwh > 0
    ? `${number.format((current.kwh / previous.kwh - 1) * 100)} % glede na isti datum lani (${number.format(previous.kwh)} kWh).` : null;
  return [headline,
    `${number.format(current.kwh)} kWh · ${current.costLabel.toLowerCase()} ${euro.format(current.amount)}`,
    comparison,
    monthLine,
    ...applianceLines,
    `Najvišja 15-minutna moč: ${number.format(current.peak.kwh * 4)} kW ob ${peakTime}.`,
    current.estimated ? `${current.estimated} odčitkov ima oznako kakovosti pri viru.` : null,
    tip,
  ].filter(Boolean).join('\n');
}

async function fetchDay(day, env, request) {
  const url = new URL('https://api.informatika.si/mojelektro/v1/meter-readings');
  url.searchParams.set('usagePoint', env.MOJ_ELEKTRO_METER);
  url.searchParams.set('startTime', day);
  url.searchParams.set('endTime', shiftDate(day, 1));
  url.searchParams.set('option', `ReadingType=${consumptionType}`);
  const response = await request(url, {
    headers: { 'X-API-TOKEN': env.MOJ_ELEKTRO_TOKEN, Accept: 'application/json' },
    redirect: 'manual', signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Moj Elektro HTTP ${response.status}.`);
  return summarize(day, await response.json());
}

function isEnergyReading(value) {
  return Number.isFinite(value) && value >= 0;
}

function authorizedSecret(request, header, expected) {
  const actual = request.headers.get(header);
  if (!actual || !expected) return false;
  const encoder = new TextEncoder();
  const supplied = encoder.encode(actual);
  const target = encoder.encode(expected);
  return supplied.length === target.length && crypto.subtle.timingSafeEqual(supplied, target);
}

function authorizedSender(request, env) {
  return env.BOILER_INGEST_TOKEN && authorizedSecret(request, 'authorization', `Bearer ${env.BOILER_INGEST_TOKEN}`);
}

async function receiveApplianceReading(request, env, appliance) {
  if (!env?.BOILER_READINGS || !env?.BOILER_INGEST_TOKEN) return new Response(null, { status: 404 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });

  if (!authorizedSender(request, env)) return new Response(null, { status: 401 });

  const body = await request.json().catch(() => null);
  const yesterday = shiftDate(dateFormatter.format(new Date()), -1);
  if (body?.day !== yesterday || !isEnergyReading(body?.kwh)) {
    return new Response(null, { status: 400 });
  }

  try {
    await env.BOILER_READINGS.put(`${appliance}:${body.day}`, JSON.stringify(body.partial === true ? { kwh: body.kwh, partial: true } : body.kwh));
  } catch {
    return new Response(null, { status: 503 });
  }
  return new Response(null, { status: 204 });
}

async function readApplianceReading(day, env, appliance) {
  if (!env.BOILER_READINGS || !env.BOILER_INGEST_TOKEN) return null;
  try {
    const value = await env.BOILER_READINGS.get(`${appliance}:${day}`, 'json');
    return isEnergyReading(value) || (value?.partial === true && isEnergyReading(value.kwh)) ? value : null;
  } catch {
    console.warn(`Dnevni odčitek naprave ni dosegljiv (${appliance}).`);
    return null;
  }
}

async function loadMeterDay(env, instant, request) {
  if (!env.MOJ_ELEKTRO_METER || !env.MOJ_ELEKTRO_TOKEN) throw new Error('Manjka nastavitev za Moj Elektro.');
  const day = shiftDate(dateFormatter.format(instant), -1);
  const [current, previous] = await Promise.all([
    fetchDay(day, env, request),
    fetchDay(yearAgo(day), env, request).catch(() => null),
  ]);
  if (current.count !== current.expected) return { current, previous, record: null };
  const { kwh, amount, costLabel } = current;
  const previousKwh = previous?.count === previous?.expected && previous?.kwh > 0 ? previous.kwh : null;
  const record = { kwh, amount, costLabel, previousKwh };
  if (env.BOILER_READINGS) {
    await env.BOILER_READINGS.put(`daily:${day}`, JSON.stringify(record))
      .catch(() => console.warn('Dnevnega povzetka ni bilo mogoče shraniti.'));
  }
  return { current, previous, record };
}

export async function readDashboardYesterday(env, instant = new Date(), request = fetch) {
  const { current, record } = await loadMeterDay(env, instant, request);
  const { day, count, expected } = current;
  return record ? { day, record } : { day, count, expected };
}

async function readMonth(day, currentRecord, env) {
  const days = Number(day.slice(-2));
  const older = env.BOILER_READINGS ? await Promise.all(Array.from({ length: days - 1 }, (_, index) =>
    env.BOILER_READINGS.get(`daily:${shiftDate(day, -index - 1)}`, 'json').catch(() => null))) : [];
  const readings = [currentRecord, ...older].filter(row => isEnergyReading(row?.kwh));
  return { count: readings.length, kwh: readings.reduce((sum, row) => sum + row.kwh, 0) };
}

async function collectDaily(env, instant, request) {
  const { current, previous, record } = await loadMeterDay(env, instant, request);
  const [boilerKwh, climateKwh, month] = await Promise.all([
    readApplianceReading(current.day, env, 'boiler'),
    readApplianceReading(current.day, env, 'climate'),
    readMonth(current.day, record, env),
  ]);
  return report(current, previous, boilerKwh, climateKwh, month, true);
}

async function telegram(env, method, data, request = fetch) {
  if (!env.TELEGRAM_TOKEN) throw new Error('Manjka nastavitev za Telegram.');
  const response = await request(`https://api.telegram.org/bot${env.TELEGRAM_TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data), redirect: 'manual', signal: AbortSignal.timeout(15_000),
  }).catch(() => { throw new Error('Povezava do Telegrama ni uspela.'); });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.ok) throw new Error(`Telegram HTTP ${response.status}.`);
  return result.result;
}

export async function runDaily(env, instant, request = fetch, beforeDelivery = () => {}) {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT_ID) throw new Error('Manjka nastavitev za Telegram.');
  const text = await collectDaily(env, instant, request);
  beforeDelivery();
  await telegram(env, 'sendMessage', { chat_id: env.TELEGRAM_CHAT_ID, text }, request);
}

async function webhookSecret(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`poraba-webhook:v1:${token}`));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function configureTelegram(request, env) {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT_ID || !env.TELEGRAM_WEBHOOK_URL) return new Response(null, { status: 404 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (!authorizedSender(request, env)) return new Response(null, { status: 401 });
  const expected = new URL(env.TELEGRAM_WEBHOOK_URL);
  if (expected.protocol !== 'https:' || expected.pathname !== '/api/telegram' || new URL(request.url).origin !== expected.origin) {
    return new Response(null, { status: 403 });
  }
  try {
    const existing = await telegram(env, 'getWebhookInfo', {});
    if (existing.url && existing.url !== expected.href) return new Response(null, { status: 409 });
    await telegram(env, 'setWebhook', {
      url: expected.href, secret_token: await webhookSecret(env.TELEGRAM_TOKEN), allowed_updates: ['message'],
    });
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 502 });
  }
}

async function replyWithDailyReport(env, message, instant) {
  const text = await collectDaily(env, instant, fetch).catch(() => 'Včerajšnja poraba trenutno ni dosegljiva.');
  await telegram(env, 'sendMessage', {
    chat_id: env.TELEGRAM_CHAT_ID, text,
    reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
  }).catch(() => console.warn('Telegram odgovora ni bilo mogoče poslati.'));
}

async function receiveDailyTrigger(request, env) {
  if (env.DAILY_TRIGGER !== 'home-assistant') return new Response(null, { status: 404 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  if (!authorizedSender(request, env)) return new Response(null, { status: 401 });
  const instant = new Date();
  if (clock.format(instant) !== '19:30') return new Response(null, { status: 409 });
  try {
    await runDaily(env, instant);
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 502 });
  }
}

async function receiveTelegram(request, env, ctx) {
  if (!env.TELEGRAM_TOKEN || !env.TELEGRAM_CHAT_ID || !env.TELEGRAM_WEBHOOK_URL) return new Response(null, { status: 404 });
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  const secret = await webhookSecret(env.TELEGRAM_TOKEN);
  if (!authorizedSecret(request, 'x-telegram-bot-api-secret-token', secret)) return new Response(null, { status: 401 });

  const message = (await request.json().catch(() => null))?.message;
  if (String(message?.chat?.id) !== String(env.TELEGRAM_CHAT_ID) || message?.from?.is_bot
      || !Number.isInteger(message?.message_id) || typeof message?.text !== 'string'
      || !/^\/poraba(?:@[a-z\d_]+)?\s*$/i.test(message.text)) return new Response(null, { status: 204 });

  ctx.waitUntil(replyWithDailyReport(env, message, new Date()));
  return new Response(null, { status: 204 });
}

export function demoPayload(day, multiplier = 1) {
  const start = midnight(day);
  const end = midnight(shiftDate(day, 1));
  const intervalReadings = [];
  for (let stamp = start + quarterHour; stamp <= end; stamp += quarterHour) {
    const hour = Number(clock.format(stamp - quarterHour).slice(0, 2));
    const value = (hour >= 17 && hour < 20 ? 0.44 : hour >= 6 && hour < 8 ? 0.27 : 0.06) * multiplier;
    intervalReadings.push({ timestamp: new Date(stamp).toISOString(), value: value.toFixed(4) });
  }
  return { intervalBlocks: [{ readingType: consumptionType, intervalReadings }] };
}

export function demoReport() {
  const current = summarize('2026-11-12', demoPayload('2026-11-12'));
  const previous = summarize('2025-11-12', demoPayload('2025-11-12', 1.22));
  return `DEMO · Sintetični podatki\n\n${report(current, previous)}`;
}

async function receiveDashboardReadings(request, env) {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { Allow: 'GET' } });
  const token = env?.DASHBOARD_REFRESH_TOKEN;
  if (!token || !authorizedSecret(request, 'authorization', `Bearer ${token}`)) {
    return new Response(null, { status: 401 });
  }
  const headers = { 'cache-control': 'no-store' };
  try {
    return Response.json(await readDashboardYesterday(env), { headers });
  } catch {
    return new Response(null, { status: 502, headers });
  }
}

export default {
  fetch(request, env, ctx) {
    const path = new URL(request.url).pathname;
    if (path === '/api/boiler-daily') return receiveApplianceReading(request, env, 'boiler');
    if (path === '/api/climate-daily') return receiveApplianceReading(request, env, 'climate');
    if (path === '/api/telegram') return receiveTelegram(request, env, ctx);
    if (path === '/api/telegram-setup') return configureTelegram(request, env);
    if (path === '/api/dashboard-yesterday') return receiveDashboardReadings(request, env);
    if (path === '/api/daily-trigger') return receiveDailyTrigger(request, env);
    if (path !== '/') return new Response('Stran ne obstaja.', { status: 404 });
    return new Response(demoReport(), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
  },
  async scheduled(controller, env) {
    const instant = new Date(controller.scheduledTime);
    if (env.DAILY_TRIGGER === 'home-assistant' || clock.format(instant) !== '19:30') return;
    await runDaily(env, instant, fetch, () => controller.noRetry?.());
  },
};
