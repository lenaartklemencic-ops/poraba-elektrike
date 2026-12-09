const timeZone = 'Europe/Ljubljana';
const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone });
const labelFormat = new Intl.DateTimeFormat('sl-SI', { dateStyle: 'medium', timeZone: 'UTC' });
const shortFormat = new Intl.DateTimeFormat('sl-SI', { day: 'numeric', month: 'numeric', timeZone: 'UTC' });
const number = new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 2 });
const euros = new Intl.NumberFormat('sl-SI', { style: 'currency', currency: 'EUR' });
const sign = new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 1, signDisplay: 'exceptZero', style: 'percent' });
const percent = new Intl.NumberFormat('sl-SI', { style: 'percent', maximumFractionDigits: 0 });
const headers = {
  'cache-control': 'private, no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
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

const devices = { boiler: 'Bojler', climate: 'Klima' };
const deviceColors = { boiler: 'var(--lime)', climate: 'var(--teal)' };

function link(day, range, device, unit) {
  return `/?day=${day}&amp;days=${range}${device ? `&amp;device=${device}` : ''}${unit === '€' ? '&amp;unit=eur' : ''}`;
}

function metric(title, value, unit, hint, style = '', action = '') {
  return `<article class="metric ${style}">
    <h2>${title}</h2><p class="value">${value ?? '—'}${value != null && unit ? ` <span>${unit}</span>` : ''}</p>
    <p class="hint">${hint}</p>${action}</article>`;
}

function chartValue(row, device, unit) {
  if (unit === 'kWh') return (device ? row[device] : row.kwh) ?? null;
  if (!device) return row.amount ?? null;
  if (row[device] == null || row.amount == null || !row.kwh || row[device] > row.kwh) return null;
  return row.amount * row[device] / row.kwh;
}

function graph(rows, day, range, device, unit) {
  const values = rows.map(row => chartValue(row, device, unit));
  const top = Math.max(1, Math.ceil(Math.max(0, ...values)));
  const format = value => unit === '€' ? euros.format(value) : `${number.format(value)} kWh`;
  const color = device ? deviceColors[device] : 'var(--green)';
  return `<div class="plot">
    <div class="axis"><span>${format(top)}</span><span>${format(top / 2)}</span><span>${format(0)}</span></div>
    <div class="columns" style="--columns:${rows.length}">
    ${rows.map((row, index) => {
      const value = values[index];
      const summary = `${label(row.day)}, ${value == null ? 'odčitek manjka' : format(value)}`;
      const details = !device && unit === 'kWh'
        ? `${summary}, ${row.boiler == null ? 'odčitek bojlerja manjka' : `bojler ${number.format(row.boiler)} kWh`}, ${row.climate == null ? 'odčitek klime manjka' : `klima ${number.format(row.climate)} kWh`}`
        : summary;
      return `<a class="column ${row.day === day ? 'selected' : ''}" href="${link(row.day, range, device, unit)}"
        aria-label="${safe(details)}" title="${safe(details)}" ${row.day === day ? 'aria-current="date"' : ''}>
        ${value == null ? '<span class="missing"></span>' : `<span class="bar device-bar" style="--device-color:${color};--height:${100 * value / top}%"></span>`}</a>`;
    }).join('')}
    </div></div><div class="dates"><span>${label(rows[0].day, shortFormat)}</span><span>${label(rows.at(-1).day, shortFormat)}</span></div>`;
}

function monthTotal(rows, yesterday) {
  const available = rows.filter(row => row.kwh != null);
  const priced = available.filter(row => row.amount != null);
  const expected = Number(yesterday.slice(-2));
  const title = `Mesečna poraba do ${label(yesterday, shortFormat)}`;
  const kwh = available.reduce((sum, row) => sum + row.kwh, 0);
  const amount = priced.reduce((sum, row) => sum + row.amount, 0);
  const value = `${available.length ? number.format(kwh) + ' kWh' : '—'} / ${priced.length ? euros.format(amount) : '— €'}`;
  const coverage = available.length === expected ? '' : `${available.length}/${expected} dni z odčitkom`;
  const pricedCoverage = priced.length === available.length ? '' : `Strošek za ${priced.length}/${available.length} dni z odčitkom`;
  return metric(title, value, '', [coverage, pricedCoverage].filter(Boolean).join(' · '), 'monthly-total');
}

function breakdown(row) {
  const total = row.kwh;
  const measured = Object.keys(devices).filter(key => row[key] != null);
  const sum = measured.reduce((value, key) => value + row[key], 0);
  const start = '<section class="history" aria-labelledby="breakdown-title"><h2 id="breakdown-title">Delitev porabe</h2>';
  const note = text => `<p class="subline">${text}</p>`;
  if (total == null) return start + note('Za izbrani dan manjka skupni odčitek.') + '</section>';
  if (sum > total + 0.0001) return start + note('Seštevek naprav presega skupni odčitek za ta dan.') + '</section>';
  if (!total) return start + note('Skupna poraba za ta dan je 0 kWh.') + '</section>';
  const parts = measured.map(key => ({ name: devices[key], color: deviceColors[key], kwh: row[key] }));
  parts.push({ name: 'Ostalo', color: 'var(--green)', kwh: Math.max(0, total - sum) });
  let position = 0;
  const slices = parts.filter(part => part.kwh > 0).map(part => {
    const from = position;
    position = Math.min(100, position + 100 * part.kwh / total);
    return `${part.color} ${from}% ${position}%`;
  });
  return `${start}${note(`${label(row.day)} · ${number.format(total)} kWh skupaj`)}
    <div class="breakdown"><div class="donut" aria-hidden="true" style="--slices:conic-gradient(${slices.join(',')})"><div class="donut-center"><strong>${number.format(total)}</strong><span>kWh skupaj</span></div></div>
    <ul>${parts.map(part => `<li><span class="swatch" style="background:${part.color}"></span><strong>${part.name}</strong>
      <span>${number.format(part.kwh)} kWh</span><span>${percent.format(part.kwh / total)}</span></li>`).join('')}</ul></div>
    
    </section>`;
}

const monthName = new Intl.DateTimeFormat('sl-SI', { month: 'long', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat('sl-SI', { month: 'short', timeZone: 'UTC' });

function monthlyRows(value) {
  if (!Array.isArray(value)) return [];
  const byMonth = new Map();
  for (const row of value) {
    if (!/^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(row?.month ?? '') || energy(row.kwh) == null) continue;
    byMonth.set(row.month, { month: row.month, kwh: row.kwh, partial: row.partial === true });
  }
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

function monthLink(day, range, year, month = '') {
  return `/?day=${day}&amp;days=${range}&amp;year=${year}${month ? '&amp;month=' + month : ''}`;
}

function monthlyPanel(history, day, range, requestedYear, requestedMonth) {
  if (!history.length) return '';
  const years = [...new Set(history.map(row => row.month.slice(0, 4)))].sort().reverse();
  const year = years.includes(requestedYear) ? requestedYear : years[0];
  const previousYear = String(Number(year) - 1);
  const values = new Map(history.map(row => [row.month, row]));
  const months = Array.from({ length: 12 }, (_, index) => {
    const month = String(index + 1).padStart(2, '0');
    const date = `${year}-${month}-01`;
    return { month, date, current: values.get(`${year}-${month}`), previous: values.get(`${previousYear}-${month}`) };
  });
  const selected = months.find(row => row.month === requestedMonth) ?? months.findLast(row => row.current);
  const current = months.filter(row => row.current);
  const total = current.reduce((sum, row) => sum + row.current.kwh, 0);
  const comparable = months.filter(row => row.current && row.previous && !row.current.partial && !row.previous.partial);
  const lastTotal = comparable.reduce((sum, row) => sum + row.previous.kwh, 0);
  const comparedTotal = comparable.reduce((sum, row) => sum + row.current.kwh, 0);
  const max = Math.max(50, ...months.map(row => Math.max(row.current?.kwh ?? 0, row.previous?.kwh ?? 0)));
  const top = Math.ceil(max / 400) * 400;
  const previousVisible = months.some(row => row.previous);
  const describe = row => row ? `${number.format(row.kwh)} kWh${row.partial ? ' (del meseca)' : ''}` : 'Brez podatka';
  const dateSpan = `${label(history[0].month + '-01', shortMonth)} ${history[0].month.slice(0, 4)} – ${label(history.at(-1).month + '-01', shortMonth)} ${history.at(-1).month.slice(0, 4)}`;
  return `<section class="history monthly" id="mesecno"><div class="history-head"><div><h2>Mesečna zgodovina</h2>
  <p class="subline">GEN-I · ${dateSpan}</p></div><nav class="ranges" aria-label="Leto">
  ${years.map(option => `<a href="${monthLink(day, range, option)}" ${year === option ? 'aria-current="true"' : ''}>${option}</a>`).join('')}</nav></div>
  <div class="monthly-summary">
    <p><strong>${number.format(total)} <span>kWh</span></strong><span>Skupaj za ${current.length}/12 mesecev v ${year}</span></p>
    ${lastTotal > 0 ? `<p><strong>${sign.format(comparedTotal / lastTotal - 1)}</strong><span>Glede na ${previousYear} · ${comparable.length} primerljivih mesecev</span></p>` : ''}
  </div>
  <div class="legend monthly-legend"><span>${year}</span>${previousVisible ? `<span>${previousYear}</span>` : ''}</div>
  <div class="plot monthly-plot"><div class="axis"><span>${number.format(top)} kWh</span><span>${number.format(top / 2)}</span><span>0</span></div>
  <div class="columns" style="--columns:12">${months.map(row => {
    const makeBar = (value, css) => value ? `<span class="bar ${css}" style="--height:${100 * value.kwh / top}%"></span>` : '';
    const description = `${label(row.date, monthName)}: ${year} ${describe(row.current)}${previousVisible ? `, ${previousYear} ${describe(row.previous)}` : ''}`;
    return `<a class="column month-column ${row.month === selected.month ? 'selected' : ''}" href="${monthLink(day, range, year, row.month)}"
    title="${safe(description)}" aria-label="${safe(description)}" ${row.month === selected.month ? 'aria-current="date"' : ''}>
    ${makeBar(row.current, 'current-month')}${makeBar(row.previous, 'past-month')}${!row.current && !row.previous ? '<span class="missing"></span>' : ''}</a>`;
  }).join('')}</div></div>
  <div class="month-labels" aria-hidden="true">${months.map(row => `<span>${label(row.date, shortMonth).replace('.', '')}</span>`).join('')}</div>
  <div class="month-detail"><p><strong>${label(selected.date, monthName)} ${year}</strong><span>${describe(selected.current)}</span></p>
  ${previousVisible ? `<p><strong>Isti mesec ${previousYear}</strong><span>${describe(selected.previous)}</span></p>` : ''}</div>
  </section>`;
}

export function renderDashboard(rows, day, yesterday, range, invoiceHistory = [], year, month, meterStatus = '', requestedDevice = null, requestedUnit = null, monthRows = rows.filter(row => row.day.startsWith(yesterday.slice(0, 7))), dark = false) {
  const device = Object.hasOwn(devices, requestedDevice) ? requestedDevice : null;
  const unit = requestedUnit === 'eur' ? '€' : 'kWh';
  const detail = rows.find(row => row.day === day);
  const selectedChartValue = chartValue(detail, device, unit);
  const previous = detail.previousKwh;
  const difference = detail.kwh != null && previous != null && previous > 0 ? detail.kwh / previous - 1 : null;
  const applianceMetric = (name, value, style) => {
    const hint = value == null ? 'Brez odčitka' : '';
    const action = `<a class="metric-link" href="${link(day, range, style, unit)}" aria-label="Graf porabe: ${name}"><span aria-hidden="true">↗</span></a>`;
    return metric(name, value == null ? null : number.format(value), 'kWh', hint, style, action);
  };

  return `<!doctype html>
<html lang="sl"${dark ? ' data-theme="dark"' : ''}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Poraba elektrike</title>
<script src="/prikaz.js" defer></script>
${day === yesterday ? '<meta http-equiv="refresh" content="900">' : ''}
<style>
:root{color-scheme:light;--paper:#edf0fa;--ink:#17243f;--muted:#516078;--line:#d6dff0;--card:#fff;--green:#3160e8;--lime:#a8e837;--teal:#24bba8;--past:#a685f0;font-family:"Segoe UI",system-ui,sans-serif}
*,*::before,*::after{box-sizing:border-box}body{margin:0;color:var(--ink);background:radial-gradient(ellipse at 80% -4%,#e0e6ff,transparent 58%),var(--paper)}.wrap{max-width:1060px;margin:auto;padding:32px 26px 52px}h1,h2,p{margin:0}a{color:inherit}a:focus-visible,button:focus-visible{outline:2px solid #2649aa;outline-offset:3px}
.top{display:flex;justify-content:space-between;align-items:center;gap:12px;padding-bottom:20px}.brand{display:flex;align-items:center;gap:10px;font-weight:720;font-size:1rem}.bolt{display:grid;place-items:center;width:34px;height:34px;border-radius:11px;background:#233b94;color:#ddff8e;font-size:24px}.links{display:flex;align-items:center;gap:9px;justify-content:flex-end;flex-wrap:wrap}.today{font-size:.87rem;font-weight:620;text-decoration:none;background:#fff;border:1px solid var(--line);border-radius:11px;padding:8px 11px}.logout{margin:0}.logout button{font:inherit;font-size:.86rem;color:var(--muted);background:transparent;border:0;padding:7px 3px;cursor:pointer}
.hero{position:relative;isolation:isolate;overflow:hidden;padding:32px max(20px,4vw) 36px;background:linear-gradient(115deg,#182753 4%,#283fb5 64%,#4c38af);color:white;border-radius:23px;margin-bottom:15px;box-shadow:0 12px 30px #33369731}.hero::after{content:'';position:absolute;z-index:-1;inset:-165% -5% -130% 36%;transform:rotate(-18deg);background:repeating-radial-gradient(ellipse at 85% 50%,transparent 0 17px,#8d91fe56 18px 20px,transparent 21px 31px);mask-image:linear-gradient(90deg,transparent 5%,black 60%);pointer-events:none}.hero h1{font-size:clamp(2rem,7vw,3.8rem);line-height:1.04;letter-spacing:-.07em}.hero p{margin-top:11px;color:#e1e7ff;font-size:.95rem}
.metrics{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:11px}.metric{position:relative;overflow:hidden;padding:14px 14px 13px;border:1px solid var(--line);border-radius:15px;background:var(--card);box-shadow:0 5px 16px #2c41870b}.metric::after{content:'';position:absolute;inset:0 auto 0 0;width:4px;background:#7692f3}.metric.boiler::after{background:#7dbe17}.metric.climate::after{background:var(--teal)}.metric.cost::after{background:#f1a82d}.metric.comparison::after{background:#9a78e2}.metric h2{font-size:.86rem;font-weight:700}.value{margin:9px 0 3px;font-size:clamp(1.45rem,5vw,2.4rem);font-weight:710;line-height:1.15;letter-spacing:-.06em;white-space:nowrap;font-variant-numeric:tabular-nums}.value span{font-size:.85rem;letter-spacing:0;font-weight:600}.hint{min-height:1.2em;color:var(--muted);font-size:.76rem;line-height:1.3}.primary{background:#e5edff;border-color:#cddcff}
.history{margin-top:16px;background:var(--card);padding:19px;border:1px solid var(--line);border-radius:17px;box-shadow:0 8px 24px #2c41870d}.history-head{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap}.history h2{font-size:1.25rem;letter-spacing:-.035em}.subline{font-size:.8rem;color:var(--muted);margin:3px 0 0}.ranges{display:flex;gap:3px;padding:4px;border-radius:10px;background:#edf1fb;font-size:.83rem}.ranges a{padding:5px 8px;border-radius:7px;text-decoration:none;font-weight:630}.ranges [aria-current]{background:#263e9d;color:#fff}.legend{display:flex;align-items:center;gap:12px;margin:12px 0 6px;flex-wrap:wrap;color:var(--muted);font-size:.77rem}.legend span::before{content:'';display:inline-block;width:10px;height:10px;margin-right:5px;border-radius:3px;background:var(--green)}.legend span:nth-child(2)::before{background:var(--lime);border:1px solid #79a53e}.daily-legend span:nth-child(3)::before{background:var(--teal)}.daily-legend span:nth-child(4)::before{background:var(--line)}
.plot{display:grid;grid-template-columns:49px minmax(0,1fr);height:clamp(132px,31vw,222px)}.axis{display:flex;flex-direction:column;justify-content:space-between;font-size:.7rem;color:var(--muted);font-variant-numeric:tabular-nums}.columns{display:grid;grid-template-columns:repeat(var(--columns),minmax(0,1fr));gap:2px;border-block:1px solid var(--line);background:linear-gradient(to bottom,transparent calc(50% - .5px),var(--line) calc(50% - .5px),var(--line) calc(50% + .5px),transparent calc(50% + .5px));align-items:stretch}.column{display:flex;align-items:end;justify-content:center;padding:0 12%;border-radius:4px 4px 0 0}.column:hover,.column.selected{background:#e8edff}.bar{position:relative;display:block;width:100%;height:var(--height);min-height:3px;background:linear-gradient(#6f8aff,var(--green));border-radius:4px 4px 0 0;overflow:hidden}.usage-bar{background:linear-gradient(to top,var(--lime) 0 var(--boiler),var(--teal) var(--boiler) var(--appliances),transparent var(--appliances)),linear-gradient(#6f8aff,var(--green))}.missing{height:3px;width:100%;background:var(--line)}.dates{display:flex;justify-content:space-between;margin:5px 0 0 49px;font-size:.73rem;color:var(--muted)}.foot{color:var(--muted);font-size:.8rem;margin-top:12px}
.monthly-summary{display:flex;align-items:stretch;gap:9px;flex-wrap:wrap;margin:15px 0 12px}.monthly-summary p{flex:1 1 165px;display:grid;gap:1px;padding:10px 12px;border-radius:11px;background:#eef2ff}.monthly-summary p:nth-child(2){background:#f2ecff}.monthly-summary strong{font-size:1.6rem;letter-spacing:-.055em;font-variant-numeric:tabular-nums}.monthly-summary small{font-size:.85rem;letter-spacing:0}.monthly-summary span,.month-detail span{font-size:.78rem;color:var(--muted)}.monthly-plot{height:clamp(150px,35vw,248px);grid-template-columns:57px minmax(0,1fr)}.monthly-legend span:nth-child(2)::before{background:var(--past);border:0}.month-column{gap:2px;padding:0 9%}.month-column .bar{max-width:26px}.past-month{background:linear-gradient(#c0aaff,var(--past))}.month-labels{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));text-align:center;margin:5px 0 14px 57px;font-size:clamp(.53rem,1.8vw,.74rem);color:var(--muted)}.month-detail{display:flex;gap:12px 24px;flex-wrap:wrap;background:#f2f5fc;border-radius:10px;padding:10px 12px}.month-detail p{display:grid;gap:3px}.month-detail strong{font-size:.84rem;text-transform:capitalize}.history{scroll-margin-top:12px}
@media(min-width:621px){.hero .jump{position:absolute;right:26px;bottom:18px}}.jump{display:inline-block;margin-top:12px;color:#f5f8ff;text-decoration:none;font-weight:650;font-size:.83rem;border:1px solid #aebafa7a;background:#23358e88;padding:7px 10px;border-radius:9px}
@media(prefers-reduced-motion:no-preference){.bar{animation:appear .38s cubic-bezier(.15,.55,.3,1) both;transform-origin:bottom}@keyframes appear{from{transform:scaleY(.5);opacity:.5}to{transform:scaleY(1);opacity:1}}}
@media(max-width:620px){.wrap{padding:16px 13px 24px}.top{padding-bottom:13px}.hero{padding:22px 18px;border-radius:17px;margin-bottom:10px}.hero::after{left:32%}.metrics{grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.metric.primary{grid-column:1/-1}.metric{padding:11px 10px 11px 13px}.history{margin-top:10px;padding:12px 9px 10px}.plot{grid-template-columns:39px minmax(0,1fr)}.dates{margin-left:39px}.columns{gap:1px}.column{padding:0 7%}.monthly-plot{grid-template-columns:43px minmax(0,1fr)}.month-labels{margin-left:43px}.month-column{gap:1px}}
.metric-link{display:inline-block;margin-top:8px;font-size:.78rem;font-weight:650;color:#2649aa}.metric-link::after{content:'';position:absolute;inset:0}.metric:has(.metric-link):hover,.metric:focus-within{border-color:#7692f3}.device-bar{background:var(--device-color)}.breakdown{display:flex;flex-wrap:wrap;align-items:center;gap:14px 28px;margin:12px 0}.pie{width:clamp(112px,28vw,170px);aspect-ratio:1;border-radius:50%;border:1px solid var(--line)}.breakdown ul{display:grid;gap:7px;min-width:min(100%,240px);padding:0;margin:0;list-style:none}.breakdown li{display:grid;grid-template-columns:12px 1fr auto auto;gap:9px;align-items:center;font-size:.84rem;font-variant-numeric:tabular-nums}.swatch{width:10px;height:10px;border-radius:3px}
.chart-controls{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.metrics{grid-template-columns:repeat(3,minmax(0,1fr))}.archive{margin-top:16px;color:var(--muted);font-size:.87rem}.archive summary{cursor:pointer}.tip{margin-top:7px;line-height:1.55}.hero{padding-block:20px}.hero h1{font-size:clamp(1.7rem,5vw,2.7rem)}.chart-controls+.subline{margin-bottom:8px}@media(max-width:620px){.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}}

:root{--paper:#f6f7fb;--ink:#17243a;--muted:#58667a;--line:#e1e6f0;--green:#365cd8;--lime:#a0d63a;--teal:#24bba8}
body{background:var(--paper)}.wrap{max-width:880px}.top{padding-bottom:14px}.day-summary{padding:21px 22px 18px;border:1px solid var(--line);border-radius:19px;background:#fff}.day-summary h1{font-size:clamp(1.35rem,4.2vw,2rem);line-height:1.15;letter-spacing:-.04em}.day-date{margin-top:4px;color:var(--muted);font-size:.83rem}.day-values{display:flex;align-items:end;justify-content:space-between;gap:12px;margin:12px 0 5px}.day-values>strong{font-size:clamp(2rem,7.5vw,3.55rem);line-height:1;letter-spacing:-.06em}.day-values>strong span{font-size:.9rem;letter-spacing:0}.day-values>div{text-align:right}.day-values>div strong,.day-values>div small{display:block}.day-values>div strong{font-size:clamp(1.25rem,5vw,2.1rem);letter-spacing:-.04em}.day-values>div small,.comparison-note{color:var(--muted);font-size:.76rem}.comparison-note{margin-top:10px}.device-strip{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;margin-top:8px}.device-strip .metric{padding:11px 26px 10px 13px;box-shadow:none}.device-strip .value{font-size:clamp(1.29rem,5vw,1.8rem);margin:2px 0 0}.device-strip .value span{font-size:.74rem}.device-strip .hint{font-size:.68rem;min-height:0}.device-strip .hint:empty{display:none}.device-strip .metric-link{position:absolute;inset:0;display:block;margin:0;padding:10px 11px;text-align:right}.device-strip .metric-link::after{display:none}.history{box-shadow:none}.chart-panel .plot{grid-template-columns:64px minmax(0,1fr)}.chart-panel .dates{margin-left:64px}.chart-panel .axis span{white-space:nowrap}.chart-reading{display:flex;align-items:baseline;gap:8px;margin:8px 0;color:var(--muted);font-size:.78rem}.chart-reading strong{font-size:1.2rem;color:var(--ink)}.chart-controls{margin-bottom:6px;justify-content:space-between}.chart-controls .ranges a{padding:5px 8px}.month-strip{margin-top:10px}.month-strip .metric{display:grid;grid-template-columns:1fr auto;align-items:center;padding:11px 14px;box-shadow:none}.month-strip .metric::after{display:none}.month-strip .value{grid-row:span 2;margin:0;font-size:1.26rem}.month-strip .hint{grid-column:1}.breakdown{align-items:center;gap:17px 24px;margin:16px 0 9px}.breakdown ul{flex:1;min-width:0}.donut{position:relative;display:grid;place-items:center;flex:none;width:clamp(108px,26vw,162px);aspect-ratio:1;border-radius:50%;isolation:isolate;background:var(--slices);box-shadow:0 6px 0 #bac6ed,0 11px 14px #25315b24}.donut::before{content:'';position:absolute;inset:0;border-radius:inherit;background:linear-gradient(145deg,#ffffff38,transparent 58%,#10245622);pointer-events:none}.donut-center{z-index:1;display:grid;place-content:center;text-align:center;width:68%;aspect-ratio:1;border-radius:50%;background:#fff;box-shadow:inset 0 3px 6px #15214f20;font-size:.62rem;color:var(--muted)}.donut-center strong{color:var(--ink);font-size:clamp(1rem,3.8vw,1.47rem);line-height:1.2;letter-spacing:-.05em}.breakdown li{grid-template-columns:10px minmax(0,1fr) auto auto;gap:5px;font-size:.77rem}.archive{margin-top:12px}@media(max-width:380px){.day-summary{padding:16px 13px}.breakdown{gap:15px 10px}.breakdown li{font-size:.68rem}.chart-panel .plot{grid-template-columns:54px minmax(0,1fr)}.chart-panel .dates{margin-left:54px}}
 .month-strip .metric{display:block}.month-strip .value{margin-top:5px;font-size:clamp(1.05rem,5vw,1.35rem)}.month-strip .hint:empty{display:none}.theme-footer{display:flex;justify-content:center;margin-top:18px}.theme-footer button{font:inherit;font-size:.81rem;border:1px solid var(--line);border-radius:8px;padding:8px 13px;background:var(--card);color:var(--ink);cursor:pointer}

.wrap{max-width:760px;padding-top:22px}
.day-summary h1{font-size:clamp(1.16rem,4vw,1.58rem);font-weight:620}
.day-values{margin:14px 0 0}.day-values>div strong{font-weight:650}
.month-strip{border-top:1px solid var(--line);margin-top:16px;padding-top:12px}
.month-strip .metric{display:grid;grid-template-columns:1fr auto;align-items:baseline;gap:4px 12px;border:0;border-radius:0;padding:0;background:transparent}
.month-strip .metric h2{color:var(--muted);font-size:.77rem;font-weight:600}
.month-strip .value{grid-row:auto;margin:0;font-size:clamp(.85rem,3.8vw,1.11rem);letter-spacing:-.02em}
.device-strip{gap:10px;margin-top:10px}.device-strip .metric{border-radius:13px}.device-strip .metric h2{color:var(--muted)}
.history{border-radius:15px}.history-head h2,#nasveti h2,#breakdown-title{font-size:1.04rem;letter-spacing:-.02em}
.chart-controls{margin-top:10px}.chart-reading{margin:9px 0 6px}.chart-reading strong{font-variant-numeric:tabular-nums}
[data-theme=dark]{color-scheme:dark;--paper:#0e0e0e;--card:#181818;--ink:#f2f1ed;--muted:#b9b7b0;--line:#343432;--green:#dbab68;--lime:#e9a363;--teal:#7fc8a3;--past:#b5a2c6;--graph:#242423}
[data-theme=dark] .day-summary,[data-theme=dark] .donut-center,[data-theme=dark] .today{background:var(--card)}
[data-theme=dark] .ranges,[data-theme=dark] .column:hover,[data-theme=dark] .column.selected,[data-theme=dark] .monthly-summary p,[data-theme=dark] .month-detail{background:var(--graph)}
[data-theme=dark] .ranges [aria-current]{background:#dfb478;color:#181714}
[data-theme=dark] .metric-link,[data-theme=dark] .archive summary{color:#dfb478}
[data-theme=dark] .metric.boiler::after{background:var(--lime)}
[data-theme=dark] .bolt{background:#292520;color:#dfb478}
[data-theme=dark] .donut{box-shadow:0 6px 0 #34312a,0 11px 14px #0008}
[data-theme=dark] :focus-visible{outline-color:#e1b77c}
[data-theme=dark] .bar:not(.device-bar){background:linear-gradient(#f0c992,var(--green))}
[data-theme=dark] .bar.past-month{background:linear-gradient(#c9b8da,var(--past))}
@media(max-width:450px){.wrap{padding-top:14px}.day-summary{padding:16px 14px}.month-strip{margin-top:12px;padding-top:10px}.month-strip .metric{gap:4px 7px}.month-strip .metric h2{font-size:.7rem}}
html{overflow-anchor:none}
button.today{font-family:inherit;cursor:pointer}
#nasveti[popover]{position:fixed;inset:0;margin:auto;width:min(26rem,calc(100% - 2rem));max-height:85dvh;padding:18px;background:var(--card);color:var(--ink)}
#nasveti::backdrop{background:#0005}
</style></head>
<body><main class="wrap"><header class="top"><div class="brand"><span class="bolt" aria-hidden="true">ϟ</span> Poraba elektrike</div>
<div class="links"><button type="button" class="today" popovertarget="nasveti">Nasveti</button>${day !== yesterday ? `<a class="today" href="/?days=${range}${device ? `&amp;device=${device}` : ''}${unit === '€' ? '&amp;unit=eur' : ''}">Včeraj</a>` : ''}<form class="logout" action="/odjava" method="post"><button type="submit">Odjava</button></form></div></header>
<section class="day-summary" aria-label="Povzetek dneva">
  <h1>Poraba ${label(day)}</h1>
  <div class="day-values">
    <strong>${detail.kwh == null ? '—' : number.format(detail.kwh)} <span>kWh</span></strong>
    <div><strong>${detail.amount == null ? '—' : euros.format(detail.amount)}</strong><small>Ocena stroška</small></div>
  </div>
  ${detail.kwh == null && meterStatus ? `<p class="comparison-note">${safe(meterStatus)}</p>` : ''}
  <div class="month-strip" aria-label="Tekoči mesec">${monthTotal(monthRows, yesterday)}</div>
</section>
<section class="device-strip" aria-label="Poraba po napravah">${Object.entries(devices).map(([key, name]) => applianceMetric(name, detail[key], key)).join('')}</section>
<section class="history chart-panel" id="dnevno"><div class="history-head"><h2>${unit === '€' ? 'Dnevni strošek' : 'Dnevna poraba'}${device ? ` · ${devices[device]}` : ''}</h2><nav class="ranges" aria-label="Obdobje grafa">
<a href="${link(day, 7, device, unit)}" ${range === 7 ? 'aria-current="true"' : ''}>7 dni</a>
<a href="${link(day, 30, device, unit)}" ${range === 30 ? 'aria-current="true"' : ''}>30 dni</a></nav></div>
<div class="chart-controls">
  <nav class="ranges" aria-label="Naprava">${[null, ...Object.keys(devices)].map(key => `<a href="${link(day, range, key, unit)}" ${(device ?? null) === key ? 'aria-current="true"' : ''}>${key ? devices[key] : 'Skupaj'}</a>`).join('')}</nav>
  <nav class="ranges" aria-label="Enota">${['kWh', '€'].map(choice => `<a href="${link(day, range, device, choice)}" ${unit === choice ? 'aria-current="true"' : ''}>${choice}</a>`).join('')}</nav>
</div>
${rows.every(row => chartValue(row, device, unit) == null) ? '<p class="subline">V tem obdobju še ni odčitkov.</p>' : ''}
<div class="chart-reading"><strong>${selectedChartValue == null ? '—' : unit === '€' ? euros.format(selectedChartValue) : `${number.format(selectedChartValue)} kWh`}</strong><span>${label(day, shortFormat)}</span></div>
${graph(rows, day, range, device, unit)}
</section>
${breakdown(detail)}
<section class="history" id="nasveti" popover aria-labelledby="tips-title"><div class="history-head"><h2 id="tips-title">Nasveti</h2><button class="today" type="button" popovertarget="nasveti" popovertargetaction="hide">Zapri</button></div><p class="tip">${detail.boiler > 0 && detail.boiler >= (detail.climate ?? 0)
  ? 'Bojler je porabil ' + number.format(detail.boiler) + ' kWh. Ogrevanje vode prestavi v ugodnejši časovni blok, v katerem bo voda še topla, ko jo potrebujeta.'
  : detail.climate > 0
    ? 'Klima je porabila ' + number.format(detail.climate) + ' kWh. Urnik nastavi glede na to, kdaj sta doma, in se izogni sočasnemu zagonu klime in bojlerja v dražjem bloku.'
    : 'Bojler nastavi na ugodnejši časovni blok, ki vama zagotovi toplo vodo ob pravem času. Urnik klime uskladi s tem, kdaj sta doma.'}</p></section>
${invoiceHistory.length || difference != null ? `<details class="archive" ${year || month ? 'open' : ''}><summary>Mesečni arhiv</summary>${difference == null ? '' : `<p class="comparison-note">${sign.format(difference)} glede na isti dan lani <span>(${number.format(previous)} kWh)</span></p>`}${monthlyPanel(invoiceHistory, day, range, year, month)}</details>` : ''}
<footer class="theme-footer"><form method="post" action="/tema${link(day, range, device, unit).slice(1)}${year && /^\d{4}$/.test(year) ? `&amp;year=${year}` : ''}${month && /^\d{2}$/.test(month) ? `&amp;month=${month}` : ''}"><button type="submit" name="theme" value="${dark ? 'light' : 'dark'}" aria-pressed="${dark}">${dark ? 'Svetli način' : 'Temni način'}</button></form></footer></main></body></html>`;
}

function response(body, status = 200) {
  return new Response(body, { status, headers: { ...headers, 'content-type': status === 200 ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8' } });
}

async function refreshYesterday(row, env) {
  try {
    const token = env.DASHBOARD_REFRESH_TOKEN;
    if (!token || !env.DAILY_READINGS) return 'Osvežitev odčitkov še ni povezana.';
    const response = await env.DAILY_READINGS.fetch('https://internal/api/dashboard-yesterday', {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error('Dnevni odčitek ni na voljo.');
    const result = await response.json();
    if (result?.day === row.day) {
      if (energy(result.record?.kwh) != null) {
        row.kwh = result.record.kwh;
        row.amount = energy(result.record.amount);
        row.previousKwh = energy(result.record.previousKwh);
        row.costLabel = typeof result.record.costLabel === 'string' ? result.record.costLabel : null;
        return '';
      }
      if (Number.isInteger(result.count) && Number.isInteger(result.expected) && result.count >= 0 && result.count < result.expected) {
        return `Moj Elektro je objavil ${result.count}/${result.expected} odčitkov. Ponovno preverjanje čez 15 min.`;
      }
    }
  } catch {
    console.warn('Osvežitev odčitkov Moj Elektro ni uspela.');
  }
  return 'Osvežitev trenutno ni uspela. Ponovni poskus čez 15 min.';
}

const dashboardScript = `const root = document.querySelector('main.wrap');
if (root) {
  let pending;
  async function navigate(url, { form, control, push = true } = {}) {
    pending?.abort();
    const request = new AbortController();
    pending = request;
    try {
      const result = await fetch(url, {
        signal: request.signal,
        ...(form ? { method: 'POST', body: new FormData(form, control) } : {}),
      });
      const page = new DOMParser().parseFromString(await result.text(), 'text/html');
      const next = page.querySelector('main.wrap');
      if (request.signal.aborted) return;
      if (!result.ok || !next) {
        if (result.redirected && result.ok) location.assign(result.url);
        return;
      }
      const top = window.scrollY;
      const archive = root.querySelector('details.archive');
      if (archive?.open && next.querySelector('details.archive')) next.querySelector('details.archive').open = true;
      const nav = control?.closest('nav')?.getAttribute('aria-label');
      const label = control?.textContent.trim();
      const appliance = control?.getAttribute('aria-label');
      const refresh = document.head.querySelector('meta[http-equiv="refresh"]');
      const nextRefresh = page.head.querySelector('meta[http-equiv="refresh"]');
      if (refresh && !nextRefresh) refresh.remove();
      if (!refresh && nextRefresh) document.head.append(nextRefresh);
      const theme = page.documentElement.dataset.theme;
      if (theme) document.documentElement.dataset.theme = theme;
      else delete document.documentElement.dataset.theme;
      root.replaceChildren(...next.childNodes);
      if (push) {
        const destination = new URL(result.url);
        history.pushState(null, '', destination.pathname + destination.search);
      }
      const focus = form ? root.querySelector('.theme-footer button') : nav
        ? [...root.querySelectorAll('nav a')].find(link => link.closest('nav').getAttribute('aria-label') === nav && link.textContent.trim() === label)
        : appliance ? [...root.querySelectorAll('a[aria-label]')].find(link => link.getAttribute('aria-label') === appliance) : null;
      focus?.focus({ preventScroll: true });
      if (window.scrollY !== top) window.scrollTo({ top, behavior: 'instant' });
    } catch (error) {
      if (error.name !== 'AbortError') console.warn('Osvežitev prikaza ni uspela.', error);
    }
  }

  history.scrollRestoration = 'manual';
  root.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.origin !== location.origin || link.pathname !== '/' || link.hash) return;
    event.preventDefault();
    navigate(link.href, { control: link });
  });
  root.addEventListener('submit', event => {
    if (!event.submitter || !event.target.matches('.theme-footer form')) return;
    event.preventDefault();
    navigate(event.target.action, { form: event.target, control: event.submitter, push: false });
  });
  window.addEventListener('popstate', () => navigate(location.href, { push: false }));
}
`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/prikaz.js' && request.method === 'GET') {
      return new Response(dashboardScript, { headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' } });
    }
    const authentication = await authenticate(request, env, url);
    if (authentication) return authentication;
    if (url.pathname === '/tema' && request.method === 'POST') {
      const form = await request.formData().catch(() => null);
      const theme = form?.get('theme');
      if (theme !== 'dark' && theme !== 'light') return response('Neveljavna tema.', 400);
      return new Response(null, { status: 303, headers: {
        ...headers,
        location: '/' + url.search,
        'set-cookie': `poraba_theme=${theme}; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax`,
      } });
    }
    if (url.pathname !== '/' || request.method !== 'GET') return response('Stran ne obstaja.', 404);
    if (!env.BOILER_READINGS) return response('Shramba odčitkov še ni povezana.', 503);

    const yesterday = before(dayFormat.format(new Date()), 1);
    const days = Array.from({ length: 30 }, (_, offset) => before(yesterday, offset));
    const requested = url.searchParams.get('day');
    const day = days.includes(requested) ? requested : yesterday;
    const range = url.searchParams.get('days') === '7' && days.indexOf(day) < 7 ? 7 : 30;
    try {
      const invoiceHistory = env.BOILER_READINGS.get('history:monthly', 'json').then(monthlyRows).catch(() => []);
      const rows = await Promise.all(days.slice(0, range).reverse().map(async date => {
        const [record, boiler, climate] = await Promise.all([
          env.BOILER_READINGS.get(`daily:${date}`, 'json'),
          env.BOILER_READINGS.get(`boiler:${date}`, 'json'),
          env.BOILER_READINGS.get(`climate:${date}`, 'json'),
        ]);
        return { day: date, kwh: energy(record?.kwh), boiler: energy(boiler?.kwh ?? boiler), climate: energy(climate?.kwh ?? climate), amount: energy(record?.amount),
          costLabel: typeof record?.costLabel === 'string' ? record.costLabel : null, previousKwh: energy(record?.previousKwh) };
      }));
      const selected = rows.find(row => row.day === day);
      const meterStatus = day === yesterday && selected.kwh == null
        ? await refreshYesterday(selected, env) : '';
      const monthReadings = rows.filter(row => row.day.startsWith(yesterday.slice(0, 7)));
      const remaining = Array.from({ length: Number(yesterday.slice(-2)) }, (_, offset) => before(yesterday, offset)).slice(range);
      const older = await Promise.all(remaining.map(async day => {
        const record = await env.BOILER_READINGS.get(`daily:${day}`, 'json').catch(() => null);
        return { day, kwh: energy(record?.kwh), amount: energy(record?.amount) };
      }));
      return response(renderDashboard(rows, day, yesterday, range, await invoiceHistory, url.searchParams.get('year'), url.searchParams.get('month'), meterStatus, url.searchParams.get('device'), url.searchParams.get('unit'), [...monthReadings, ...older], /(?:^|;\s*)poraba_theme=dark(?:;|$)/.test(request.headers.get('cookie') ?? '')));
    } catch {
      return response('Odčitki trenutno niso dosegljivi. Poskusi znova čez nekaj časa.', 503);
    }
  },
};
