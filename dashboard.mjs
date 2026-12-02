const timeZone = 'Europe/Ljubljana';
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone });
const labelFormat = new Intl.DateTimeFormat('sl-SI', { dateStyle: 'medium', timeZone: 'UTC' });
const shortFormat = new Intl.DateTimeFormat('sl-SI', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const number = new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 2 });
const euros = new Intl.NumberFormat('sl-SI', { style: 'currency', currency: 'EUR' });
const sign = new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 1, signDisplay: 'exceptZero', style: 'percent' });
const headers = {
  'cache-control': 'private, no-store',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
};

const cookieName = '__Host-poraba';
const sessionDuration = 7 * 86400;
const encoder = new TextEncoder();
const cookieOptions = 'Path=/; Secure; HttpOnly; SameSite=Strict';

async function cookieKey(env) {
  const subject = encoder.encode('poraba-session:v1:' + env.DASHBOARD_PASSWORD);
  const bytes = await crypto.subtle.digest('SHA-256', subject);
  return crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function hex(bytes) {
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function newCookie(env, origin, now) {
  const expires = now + sessionDuration;
  const signature = await crypto.subtle.sign('HMAC', await cookieKey(env), encoder.encode(`${origin}|${expires}`));
  return `${cookieName}=${expires}.${hex(signature)}; Max-Age=${sessionDuration}; ${cookieOptions}`;
}

async function hasSession(request, env, origin, now) {
  const value = request.headers.get('cookie')?.split(';').map(part => part.trim())
    .find(part => part.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(value ?? '');
  if (!match) return false;
  const expires = Number(match[1]);
  if (expires <= now || expires > now + sessionDuration) return false;
  const signature = Uint8Array.from(match[2].match(/../g), byte => Number.parseInt(byte, 16));
  return crypto.subtle.verify('HMAC', await cookieKey(env), signature, encoder.encode(`${origin}|${expires}`));
}

async function passwordMatches(supplied, expected) {
  if (typeof supplied !== 'string' || supplied.length > 256) return false;
  const [a, b] = await Promise.all([supplied, expected].map(value => crypto.subtle.digest('SHA-256', encoder.encode(value))));
  return crypto.subtle.timingSafeEqual(a, b);
}

function loginPage(invalid = false) {
  const html = `<!doctype html><html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Prijava · Poraba elektrike</title>
<style>
*{box-sizing:border-box}body{margin:0;display:grid;min-height:100vh;min-height:100svh;place-items:center;padding:20px;background:#f0f3ea;color:#172e25;font-family:system-ui,sans-serif}
main{width:min(100%,400px);background:#fafcf6;border:1px solid #cfd8ca;border-radius:16px;padding:24px}h1{margin:0 0 7px;letter-spacing:-.05em}p{margin:0 0 20px;color:#52645a}label{display:block;font-weight:650;font-size:.95rem}input,button{width:100%;margin-top:8px;min-height:44px;font:inherit;border-radius:8px}input{padding:9px 10px;border:1px solid #809184;background:#fff}button{border:0;background:#265643;color:#fff;font-weight:650;cursor:pointer;margin-top:12px}.error{color:#8e2522;margin:10px 0 0}
</style></head><body><main><h1>Poraba elektrike</h1><p>Zasebni pregled vajine porabe.</p>
<form action="/prijava" method="post"><label for="password">Geslo</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required>
${invalid ? '<p class="error" role="alert">Geslo ni pravilno.</p>' : ''}
<button type="submit">Prijava</button></form></main></body></html>`;
  return new Response(html, { status: invalid ? 401 : 200, headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
}

function redirect(cookie) {
  return new Response(null, { status: 303, headers: { ...headers, location: '/', 'set-cookie': cookie } });
}

async function authenticate(request, env, url) {
  if (typeof env.DASHBOARD_PASSWORD !== 'string' || env.DASHBOARD_PASSWORD.length < 20) return response('Prijava še ni nastavljena.', 503);
  const now = Math.floor(Date.now() / 1000);

  if (url.pathname === '/prijava' || url.pathname === '/odjava') {
    const origin = request.headers.get('origin');
    const fromSameOrigin = origin === url.origin
      || ((origin == null || origin === 'null') && request.headers.get('sec-fetch-site') === 'same-origin');
    if (request.method !== 'POST' || !fromSameOrigin) return response('Zahteva ni dovoljena.', 403);
    if (url.pathname === '/odjava') return redirect(`${cookieName}=; Max-Age=0; ${cookieOptions}`);
    const size = Number(request.headers.get('content-length'));
    if (size > 4096 || !request.body || !request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) return response('Zahteva ni veljavna.', 400);
    const reader = request.body.getReader();
    const bytes = new Uint8Array(4096);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > bytes.length) {
        await reader.cancel();
        return response('Zahteva ni veljavna.', 400);
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    const body = new TextDecoder().decode(bytes.subarray(0, offset));
    const password = new URLSearchParams(body).get('password');
    return await passwordMatches(password, env.DASHBOARD_PASSWORD)
      ? redirect(await newCookie(env, url.origin, now))
      : loginPage(true);
  }

  return (await hasSession(request, env, url.origin, now)) ? null : loginPage();
}

function before(day, days) {
  const utc = new Date(day + 'T00:00:00Z');
  utc.setUTCDate(utc.getUTCDate() - days);
  return utc.toISOString().slice(0, 10);
}

function label(day, formatter = labelFormat) {
  return formatter.format(new Date(day + 'T00:00:00Z'));
}

function energy(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function safe(text) {
  return String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}

function link(day, range) {
  return `/?day=${day}&amp;days=${range}`;
}

function metric(title, value, unit, hint, style = '') {
  return `<article class="metric ${style}">
    <h2>${title}</h2><p class="value">${value ?? '—'}${value != null && unit ? ` <span>${unit}</span>` : ''}</p>
    <p class="hint">${hint}</p></article>`;
}

function graph(rows, day, range) {
  const max = Math.max(1, ...rows.map(row => Math.max(row.kwh ?? 0, row.boiler ?? 0)));
  const step = Math.max(1, Math.ceil(max / 6));
  const top = step * 6;
  return `<div class="plot">
    <div class="axis"><span>${top} kWh</span><span>${step * 3}</span><span>0</span></div>
    <div class="columns" style="--columns:${rows.length}">
    ${rows.map(row => {
      const shown = row.kwh ?? row.boiler;
      const nested = row.kwh != null && row.boiler != null && row.boiler <= row.kwh;
      const details = [label(row.day), row.kwh == null ? 'skupni odčitek manjka' : `skupaj ${number.format(row.kwh)} kWh`,
        row.boiler == null ? 'odčitek bojlerja manjka' : `bojler ${number.format(row.boiler)} kWh`].join(', ');
      return `<a class="column ${row.day === day ? 'selected' : ''}" href="${link(row.day, range)}"
        aria-label="${safe(details)}" title="${safe(details)}" ${row.day === day ? 'aria-current="date"' : ''}>
        ${shown == null ? '<span class="missing"></span>' : `<span class="bar ${row.kwh == null ? 'boiler-only' : ''}"
          style="--height:${100 * shown / top}%;--boiler:${nested && shown > 0 ? 100 * row.boiler / shown : 0}%"></span>`}</a>`;
    }).join('')}
    </div>
    </div><div class="dates"><span>${label(rows[0].day, shortFormat)}</span><span>${label(rows.at(-1).day, shortFormat)}</span></div>`;
}

export function renderDashboard(rows, day, yesterday, range) {
  const detail = rows.find(row => row.day === day);
  const previous = detail.previousKwh;
  const difference = detail.kwh != null && previous != null && previous > 0 ? detail.kwh / previous - 1 : null;
  const share = detail.kwh > 0 && detail.boiler != null && detail.boiler <= detail.kwh
    ? new Intl.NumberFormat('sl-SI', { style: 'percent', maximumFractionDigits: 0 }).format(detail.boiler / detail.kwh) : null;

  return `<!doctype html>
<html lang="sl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Poraba elektrike</title>
<style>
:root{color-scheme:light;--paper:#f0f3ea;--ink:#172e25;--muted:#52645a;--line:#cfd8ca;--card:#fafcf6;--green:#265643;--lime:#c0e67a;font-family:system-ui,sans-serif}
*,*::before,*::after{box-sizing:border-box}body{margin:0;color:var(--ink);background:var(--paper)}.wrap{max-width:980px;margin:auto;padding:30px 24px 44px}h1,h2,p{margin:0}a{color:inherit}a:focus-visible,button:focus-visible{outline:2px solid #153f71;outline-offset:3px}.links{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}.logout{margin:0}.logout button{font:inherit;color:var(--muted);background:transparent;border:0;padding:7px 3px;cursor:pointer}
.top{display:flex;justify-content:space-between;align-items:center;gap:15px;padding-bottom:24px;border-bottom:1px solid var(--line)}.brand{display:flex;align-items:center;gap:9px;font-weight:650;font-size:.92rem}.bolt{display:grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--green);color:var(--lime);font-size:21px}.today{font-size:.92rem;text-decoration:none;background:var(--card);border:1px solid var(--line);border-radius:8px;padding:8px 11px}
.hero{padding:27px 0 23px}.hero h1{font-size:clamp(2rem,7vw,3.8rem);line-height:1.04;letter-spacing:-.07em}.hero p{margin-top:8px;color:var(--muted)}
.metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.metric{padding:14px 14px 13px;border:1px solid var(--line);border-radius:13px;background:var(--card)}.metric h2{font-size:.86rem;font-weight:650}.value{margin:9px 0 3px;font-size:clamp(1.45rem,5vw,2.4rem);font-weight:680;line-height:1.15;letter-spacing:-.06em;white-space:nowrap;font-variant-numeric:tabular-nums}.value span{font-size:.85rem;letter-spacing:0;font-weight:550}.hint{min-height:1.2em;color:var(--muted);font-size:.77rem;line-height:1.3}.primary{background:var(--green);color:#fff;border-color:var(--green)}.primary .hint{color:#dce7dc}
.history{margin-top:15px;background:var(--card);padding:17px 16px 14px;border:1px solid var(--line);border-radius:13px}.history-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.history h2{font-size:1.15rem;letter-spacing:-.03em}.ranges{display:flex;gap:3px;padding:3px;border-radius:9px;background:var(--paper);font-size:.83rem}.ranges a{padding:5px 8px;border-radius:6px;text-decoration:none}.ranges [aria-current]{background:var(--green);color:#fff}.legend{display:flex;align-items:center;gap:12px;margin:12px 0 4px;flex-wrap:wrap;color:var(--muted);font-size:.78rem}.legend span::before{content:'';display:inline-block;width:10px;height:10px;margin-right:5px;border-radius:2px;background:var(--green)}.legend span:nth-child(2)::before{background:var(--lime);border:1px solid #a3bc6a}.legend span:nth-child(3)::before{background:var(--line)}
.plot{display:grid;grid-template-columns:46px minmax(0,1fr);height:clamp(136px,32vw,230px)}.axis{display:flex;flex-direction:column;justify-content:space-between;font-size:.7rem;color:var(--muted);font-variant-numeric:tabular-nums}.columns{display:grid;grid-template-columns:repeat(var(--columns),minmax(0,1fr));gap:2px;border-block:1px solid var(--line);background:linear-gradient(to bottom,transparent calc(50% - .5px),var(--line) calc(50% - .5px),var(--line) calc(50% + .5px),transparent calc(50% + .5px));align-items:stretch}.column{display:flex;align-items:end;justify-content:center;padding:0 12%;border-radius:2px 2px 0 0}.column:hover,.column.selected{background:#e2eadc}.bar{position:relative;display:block;width:100%;height:var(--height);min-height:3px;background:var(--green);border-radius:3px 3px 0 0;overflow:hidden}.bar:after{content:'';position:absolute;inset:auto 0 0;height:var(--boiler);background:var(--lime)}.bar.boiler-only{background:var(--lime)}.missing{height:3px;width:100%;background:var(--line)}.dates{display:flex;justify-content:space-between;margin:5px 0 0 46px;font-size:.73rem;color:var(--muted)}.foot{color:var(--muted);font-size:.8rem;margin-top:12px}
@media(max-width:620px){.wrap{padding:18px 13px 22px}.top{padding-bottom:14px}.hero{padding:18px 0 15px}.metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.metric{padding:11px 10px}.history{margin-top:10px;padding:12px 9px 10px}.axis,.plot{grid-template-columns:38px minmax(0,1fr)}.dates{margin-left:38px}.columns{gap:1px}.column{padding:0 8%}}
</style></head>
<body><main class="wrap"><header class="top"><div class="brand"><span class="bolt" aria-hidden="true">ϟ</span> Poraba elektrike</div>
<div class="links"><a class="today" href="${link(yesterday, range)}">Prikaži včeraj</a><form class="logout" action="/odjava" method="post"><button type="submit">Odjava</button></form></div></header>
<section class="hero"><h1>${day === yesterday ? 'Včerajšnja poraba' : 'Dnevna poraba'}</h1><p>${label(day)}</p></section>
<section class="metrics" aria-label="Povzetek dneva">
${metric('Skupaj', detail.kwh == null ? null : number.format(detail.kwh), 'kWh', detail.kwh == null ? 'Odčitek še ni na voljo' : 'Celotno stanovanje', 'primary')}
${metric('Bojler', detail.boiler == null ? null : number.format(detail.boiler), 'kWh', share ? share + ' skupne porabe' : detail.boiler == null ? 'Odčitek še ni na voljo' : 'Odčitek vtičnice')}
${metric('Ocena stroška', detail.amount == null ? null : euros.format(detail.amount), '', detail.costLabel ? safe(detail.costLabel) : 'Podatek še ni na voljo')}
${metric('Glede na lani', difference == null ? null : sign.format(difference), '', previous == null ? 'Podatek še ni na voljo' : `${number.format(previous)} kWh na isti datum`)}
</section>
<section class="history"><div class="history-head"><h2>Dnevna poraba</h2><nav class="ranges" aria-label="Obdobje grafa">
<a href="${link(day, 7)}" ${range === 7 ? 'aria-current="true"' : ''}>7 dni</a>
<a href="${link(day, 30)}" ${range === 30 ? 'aria-current="true"' : ''}>30 dni</a></nav></div>
<div class="legend"><span>Skupaj</span><span>Bojler</span><span>Manjkajoči odčitek</span></div>
${graph(rows, day, range)}
</section><p class="foot">Tapni dan v grafu za podrobnosti. Zgodovina se dopolnjuje z novimi odčitki.</p></main></body></html>`;
}

function response(body, status = 200) {
  return new Response(body, { status, headers: { ...headers, 'content-type': status === 200 ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' } });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const authentication = await authenticate(request, env, url);
    if (authentication) return authentication;
    if (url.pathname !== '/' || request.method !== 'GET') return response('Stran ne obstaja.', 404);
    if (!env.BOILER_READINGS) return response('Shramba odčitkov še ni povezana.', 503);

    const yesterday = before(dayFormat.format(new Date()), 1);
    const days = Array.from({ length: 30 }, (_, offset) => before(yesterday, offset));
    const requested = url.searchParams.get('day');
    const day = days.includes(requested) ? requested : yesterday;
    const range = url.searchParams.get('days') === '7' && days.indexOf(day) < 7 ? 7 : 30;
    try {
      const rows = await Promise.all(days.slice(0, range).reverse().map(async date => {
        const [record, boiler] = await Promise.all([
          env.BOILER_READINGS.get(`daily:${date}`, 'json'),
          env.BOILER_READINGS.get(`boiler:${date}`, 'json'),
        ]);
        return { day: date, kwh: energy(record?.kwh), boiler: energy(boiler), amount: energy(record?.amount),
          costLabel: typeof record?.costLabel === 'string' ? record.costLabel : null, previousKwh: energy(record?.previousKwh) };
      }));
      return response(renderDashboard(rows, day, yesterday, range));
    } catch {
      return response('Odčitki trenutno niso dosegljivi. Poskusi znova čez nekaj časa.', 503);
    }
  },
};
