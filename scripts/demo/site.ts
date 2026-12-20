import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PROJECTS } from '../../bench/fixtures/server.ts';

/**
 * The demo's own storefront ("Parcel"): dark, calm pages for the same routes the bench fixtures serve, with the same
 * element ids, labels, and button names, so the scripted agent drives them unchanged. Pages are served here; every
 * other request (login POST, /api/pay, ...) is forwarded to the real fixture server, which keeps the state the
 * recording checks. The bench fixtures themselves are not touched.
 */
const CSS = `
:root{color-scheme:dark;--bg:#0d1117;--panel:#151b23;--panel-2:#1b222c;--line:#30363d;--text:#f0f6fc;--muted:#9198a1;--accent:#FF7139;--ok:#3fb950}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;background:radial-gradient(1200px 500px at 50% -120px,#18202b,var(--bg) 70%) no-repeat,var(--bg);color:var(--text);font:16px/1.5 Inter,"Inter Variable",system-ui,"Segoe UI","DejaVu Sans",sans-serif;-webkit-font-smoothing:antialiased;min-height:100vh}
[hidden]{display:none!important}
header.top{position:sticky;top:0;z-index:5;display:flex;align-items:center;gap:28px;padding:16px 32px;border-bottom:1px solid var(--line);background:#0d1117}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px;letter-spacing:-.01em;color:var(--text);text-decoration:none}
.brand i{width:22px;height:22px;border-radius:6px;background:linear-gradient(135deg,#2c3542,#1b222c);border:1px solid var(--line);display:grid;place-items:center}
.brand i:after{content:"";width:8px;height:8px;border-radius:2px;background:var(--text);opacity:.9}
nav.main{display:flex;gap:6px;flex:1}
nav.main a{color:var(--muted);text-decoration:none;padding:6px 12px;border-radius:8px;font-size:14px;font-weight:500}
nav.main a.on{color:var(--text);background:var(--panel-2)}
.avatar{width:32px;height:32px;border-radius:50%;background:var(--panel-2);border:1px solid var(--line);display:grid;place-items:center;font-size:13px;font-weight:600}
main{max-width:860px;margin:0 auto;padding:36px 32px 56px}
h1{font-size:30px;line-height:1.2;letter-spacing:-.02em;margin:0 0 6px}
h2{font-size:17px;margin:0 0 14px;letter-spacing:-.01em}
.sub{color:var(--muted);margin:0 0 26px}
.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:24px}
label{display:block;color:var(--muted);font-size:13px;font-weight:500;margin:0 0 16px}
input,select{display:block;width:100%;margin-top:6px;font:inherit;font-size:15px;color:var(--text);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:11px 14px;outline:0}
input:focus,select:focus{border-color:var(--accent);box-shadow:0 0 0 3px rgba(255,113,57,.18)}
button.primary,button[type=submit]{font:inherit;font-weight:600;font-size:15px;color:#1a0d05;background:var(--accent);border:0;border-radius:10px;padding:11px 20px;cursor:pointer}
button.primary:disabled{opacity:.6}
button.ghost{font:inherit;font-size:13px;font-weight:500;color:var(--muted);background:transparent;border:1px solid var(--line);border-radius:8px;padding:5px 12px;cursor:pointer}
.pill{display:inline-block;font-size:12px;font-weight:600;padding:2px 10px;border-radius:99px;border:1px solid var(--line);color:var(--muted)}
.pill.ok{color:var(--ok);border-color:rgba(63,185,80,.4)}
.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;margin-bottom:24px}
.stat b{display:block;font-size:26px;letter-spacing:-.02em}
.stat span{color:var(--muted);font-size:13px}
table{width:100%;border-collapse:collapse;font-size:14px}
th{color:var(--muted);font-weight:500;text-align:left;padding:8px 0;border-bottom:1px solid var(--line)}
td{padding:12px 0;border-bottom:1px solid var(--line)}
tr:last-child td{border-bottom:0}
`;

const shell = (title: string, active: 'account' | 'checkout' | 'projects' | 'login', body: string, script = '') => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="color-scheme" content="dark"><title>${title} · Parcel</title><link rel="icon" href="data:,">
<style>${CSS}</style></head><body>
<header class="top"><a class="brand" href="/account"><i></i>Parcel</a>
${active === 'login' ? '<span style="flex:1"></span>' : `<nav class="main"><a href="/account"${active === 'account' ? ' class="on"' : ''}>Account</a><a href="/checkout"${active === 'checkout' ? ' class="on"' : ''}>Checkout</a><a href="/spa"${active === 'projects' ? ' class="on"' : ''}>Projects</a></nav><span class="avatar">A</span>`}
</header>${body}${script ? `<script>${script}</script>` : ''}</body></html>`;

const loginPage = () => shell('Sign in', 'login', `<main style="max-width:420px;padding-top:72px">
<h1>Sign in</h1><p class="sub">Welcome back to Parcel.</p>
<form class="card" method="post" action="/login">
<label>Username <input id="username" name="username" autocomplete="username" required></label>
<label>Password <input id="password" name="password" type="password" autocomplete="current-password" required></label>
<button type="submit">Sign in</button></form></main>`);

const accountPage = (user: string) => shell('Account', 'account', `<main>
<h1>Welcome back, ${user.replace(/[^\w .-]/g, '').replace(/^./, (c) => c.toUpperCase())}</h1>
<p class="sub" id="who">Signed in as ${user.replace(/[^\w .-]/g, '')}.</p>
<div class="grid3">
<div class="card stat"><b>2</b><span>Orders in transit</span></div>
<div class="card stat"><b>$1,024.00</b><span>Store credit</span></div>
<div class="card stat"><b>3</b><span>Saved items</span></div>
</div>
<div class="card"><h2>Recent orders</h2>
<table><thead><tr><th>Order</th><th>Item</th><th>Status</th></tr></thead><tbody>
<tr><td>#0998</td><td>Linen apron</td><td><span class="pill ok">Delivered</span></td></tr>
<tr><td>#0991</td><td>Carbon steel knife</td><td><span class="pill ok">Delivered</span></td></tr>
</tbody></table></div></main>`);

const PAN = `<svg viewBox="0 0 120 120" width="76" height="76" aria-hidden="true"><defs><radialGradient id="g" cx="40%" cy="35%"><stop offset="0" stop-color="#3a4452"/><stop offset="1" stop-color="#1d242e"/></radialGradient></defs>
<rect x="78" y="54" width="42" height="12" rx="6" fill="#262e39"/><circle cx="52" cy="60" r="46" fill="url(#g)" stroke="#5a6678" stroke-width="2"/><circle cx="52" cy="60" r="36" fill="#11161d" stroke="#3a4452"/></svg>`;

const checkoutPage = () => shell('Checkout', 'checkout', `<main>
<h1>Checkout</h1><p class="sub">Three quick steps.</p>
<div style="display:grid;grid-template-columns:1fr 300px;gap:24px;align-items:start">
<div>
<ol id="stepper" style="list-style:none;display:flex;gap:8px;padding:0;margin:0 0 20px;font-size:13px;font-weight:500;color:var(--muted)">
<li data-n="1">1 Contact</li><li>·</li><li data-n="2">2 Shipping</li><li>·</li><li data-n="3">3 Review</li></ol>
<div class="card">
<section id="step-1" aria-label="Step 1 of 3: Contact">
  <h2>Step 1 of 3: Contact</h2>
  <label>Full name <input id="name" required></label>
  <label>Address <input id="address" required></label>
  <p id="step-1-error" role="alert" hidden style="color:#ff7b72">Fill in your name and address.</p>
  <button type="button" id="to-shipping" class="primary">Continue to shipping</button>
</section>
<section id="step-2" aria-label="Step 2 of 3: Shipping" hidden>
  <h2>Step 2 of 3: Shipping</h2>
  <label>Shipping <select id="shipping"><option value="standard">Standard · 5–7 days (+$5.00)</option><option value="express">Express · 1–2 days (+$15.00)</option></select></label>
  <button type="button" id="to-review" class="primary">Continue to review</button>
</section>
<section id="step-3" aria-label="Step 3 of 3: Review" hidden>
  <h2>Step 3 of 3: Review</h2>
  <p style="color:var(--muted);margin-top:0">Ship to <b style="color:var(--text)" id="review-name"></b>, <span id="review-address"></span> by <b style="color:var(--text)" id="review-shipping"></b> delivery.</p>
  <p>Total: <strong id="total" style="font-size:22px"></strong></p>
  <button type="button" id="pay" class="primary"></button>
</section>
<p id="result" role="status" style="margin:0;font-size:18px;font-weight:600"></p>
</div></div>
<aside class="card" style="padding:20px">
  <div style="display:flex;gap:14px;align-items:center;margin-bottom:16px">${PAN}<div><b>Cast-iron pan</b><div style="color:var(--muted);font-size:13px">10 inch · seasoned</div></div></div>
  <table style="font-size:14px"><tr><td style="color:var(--muted)">Subtotal</td><td style="text-align:right">$27.00</td></tr>
  <tr><td style="color:var(--muted)">Shipping</td><td style="text-align:right" id="s-ship">–</td></tr>
  <tr><td><b>Total</b></td><td style="text-align:right"><b id="s-total">$27.00</b></td></tr></table>
</aside></div></main>`, `
const $ = (id) => document.getElementById(id);
const fee = { standard: 5, express: 15 };
const total = () => '$' + (27 + fee[$('shipping').value]).toFixed(2);
const show = (n) => {
  for (const i of [1, 2, 3]) $('step-' + i).hidden = i !== n;
  for (const li of document.querySelectorAll('#stepper [data-n]')) { const on = Number(li.dataset.n) <= n; li.style.color = on ? '#f0f6fc' : ''; li.style.fontWeight = Number(li.dataset.n) === n ? '700' : ''; }
};
show(1);
$('to-shipping').onclick = () => {
  if (!$('name').value.trim() || !$('address').value.trim()) { $('step-1-error').hidden = false; return; }
  show(2);
};
$('shipping').onchange = () => { $('s-ship').textContent = '$' + fee[$('shipping').value].toFixed(2) ; $('s-total').textContent = total(); };
$('to-review').onclick = () => {
  $('review-name').textContent = $('name').value; $('review-address').textContent = $('address').value;
  $('review-shipping').textContent = $('shipping').value; $('total').textContent = total(); $('pay').textContent = 'Pay ' + total();
  $('s-ship').textContent = '$' + fee[$('shipping').value].toFixed(2); $('s-total').textContent = total();
  show(3);
};
$('pay').onclick = async () => {
  $('pay').disabled = true;
  const response = await fetch('/api/pay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: $('name').value, address: $('address').value, shipping: $('shipping').value }) });
  const order = await response.json();
  for (const i of [1, 2, 3]) $('step-' + i).hidden = true;
  $('result').innerHTML = '<span style="color:#3fb950">✓</span> Order confirmed: #' + order.id + ', ' + order.total + ' paid.';
};`);

const projectsPage = (projects: string[]) => shell('Projects', 'projects', `<main>
<h1>Projects</h1><p class="sub">Everything your team is shipping.</p>
<div class="card" style="padding:20px 24px">
<label>Filter projects <input id="filter" type="search" placeholder="Search by name"></label>
<p id="count" role="status" style="color:var(--muted);font-size:13px;margin:0 0 6px"></p>
<ul id="list" style="list-style:none;margin:0;padding:0"></ul></div></main>`, `
let projects = ${JSON.stringify(projects)};
const render = () => {
  const query = document.getElementById('filter').value.trim().toLowerCase();
  const shown = projects.filter((name) => name.toLowerCase().includes(query));
  const list = document.getElementById('list');
  list.replaceChildren(...shown.map((name, index) => {
    const row = document.createElement('li');
    row.style.cssText = 'display:flex;align-items:center;gap:14px;padding:11px 0;border-top:1px solid #30363d';
    row.innerHTML = '<span class="name" style="flex:1;font-weight:600"></span><span class="pill ok">Active</span><span style="color:#9198a1;font-size:13px;white-space:nowrap;text-align:right"></span><button type="button" class="ghost">Archive</button>';
    row.querySelector('.name').textContent = name;
    row.children[2].textContent = 'Updated ' + ((name.charCodeAt(0) % 6) + 1) + 'd ago';
    row.querySelector('button').setAttribute('aria-label', 'Archive ' + name);
    row.querySelector('button').onclick = async () => {
      await fetch('/api/projects/' + encodeURIComponent(name) + '/archive', { method: 'POST' });
      projects = projects.filter((other) => other !== name);
      render();
      document.getElementById('count').textContent += ' Archived ' + name + '.';
    };
    return row;
  }));
  document.getElementById('count').textContent = 'Showing ' + shown.length + ' of ' + projects.length + ' projects.';
};
let timer;
document.getElementById('filter').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(render, 150); });
render();
setTimeout(render, 400);`);

const cookie = (request: IncomingMessage, name: string) => request.headers.cookie?.split(';').map((part) => part.trim().split('=')).find(([key]) => key === name)?.[1];

export type DemoSite = { origin: string; close(): Promise<void> };

/** Serves the styled pages and forwards everything else to `upstream` (the bench fixture site). */
export async function startDemoSite(upstream: string): Promise<DemoSite> {
  const server: Server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://demo.invalid');
      const method = request.method ?? 'GET';
      const html = (body: string) => { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(body); };
      if (method === 'GET') {
        const user = cookie(request, 'session');
        if (url.pathname === '/login') return html(loginPage());
        if (url.pathname === '/account') {
          if (!user) { response.writeHead(303, { location: '/login' }); return response.end(); }
          return html(accountPage(user));
        }
        if (url.pathname === '/checkout') return html(checkoutPage());
        if (url.pathname === '/spa') return html(projectsPage(PROJECTS));
      }
      const chunks: Buffer[] = [];
      if (method !== 'GET' && method !== 'HEAD') for await (const chunk of request) chunks.push(chunk as Buffer);
      const headers: Record<string, string> = {};
      for (const name of ['content-type', 'cookie']) if (request.headers[name]) headers[name] = String(request.headers[name]);
      const forwarded = await fetch(new URL(url.pathname + url.search, upstream), { method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: 'manual' });
      const out: Record<string, string | string[]> = {};
      forwarded.headers.forEach((value, name) => { if (!['set-cookie', 'content-encoding', 'content-length', 'transfer-encoding'].includes(name)) out[name] = value; });
      const cookies = forwarded.headers.getSetCookie();
      if (cookies.length) out['set-cookie'] = cookies;
      response.writeHead(forwarded.status, out);
      response.end(Buffer.from(await forwarded.arrayBuffer()));
    })().catch((error: unknown) => { if (!response.headersSent) response.writeHead(500); response.end(String(error)); });
  });
  const listening = Promise.withResolvers<void>();
  server.once('error', listening.reject);
  server.listen(0, '127.0.0.1', listening.resolve);
  await listening.promise;
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    close: async () => {
      const closed = Promise.withResolvers<void>();
      server.closeAllConnections();
      server.close(() => closed.resolve());
      await closed.promise;
    },
  };
}
