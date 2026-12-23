'use strict';
// Защита панели: скрытый адрес, токен на каждом маршруте, 404 без токена, никаких следов панели на витрине.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const mini = require('./helpers/mini-express');
const { openDb } = require('../src/db');
const { makeConfig } = require('../src/config');
const { makeContentStore } = require('../src/content-store');
const { makePrivateStore } = require('../src/private-store');
const { cleanAdminPath, deriveAdminPath } = require('../src/admin-gate');
const { loadAdminFiles } = require('../src/admin-page');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const TOKEN = 'test-token-0123456789-abcdef', STAFF = 'test-staff-0123456789-abcdef';

/** Настоящий app.js по HTTP; routes — список всех зарегистрированных маршрутов */
async function start(env = {}, extra = {}) {
  const cfg = makeConfig({ ADMIN_TOKEN: TOKEN, STAFF_TOKEN: STAFF, ...env });
  const routes = [];
  const spy = Object.assign(() => {
    const app = mini();
    for (const m of ['get', 'post', 'put', 'delete']) { const orig = app[m]; app[m] = (p, ...h) => { routes.push({ method: m.toUpperCase(), path: p }); return orig(p, ...h); }; }
    return app;
  }, mini);
  const orig = Module._load;
  Module._load = function (req, ...r) { return req === 'express' ? spy : orig.call(this, req, ...r); };
  let createApp;
  try { delete require.cache[require.resolve('../src/app')]; ({ createApp } = require('../src/app')); } finally { Module._load = orig; }
  const db = openDb(':memory:');
  const content = makeContentStore(db); content.seed({ products: [] }, 'seed:embedded');
  const service = { publicMethods: () => ({ online: [], offline: [] }), admin: { orders: () => [{ secret: 'ЗАКАЗ' }] }, staff: { orders: () => [] } };
  const panel = extra.panel ? { store: { hasMaster: () => false, locked: false }, auth: { hasMaster: () => false }, runtime: {}, env: {} } : null;
  const server = createApp({ cfg, service, siteHtml: HTML, content, privateStore: makePrivateStore(db), adminFiles: loadAdminFiles(), panel }).listen(0);
  await new Promise(r => server.on('listening', r));
  let n = 0; // у каждого запроса свой адрес клиента, чтобы не сработало ограничение частоты
  const call = async (method, p, headers = {}) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`, { method, headers: { 'X-Forwarded-For': '10.0.' + (n >> 8) + '.' + (n++ & 255), ...headers } });
    return { status: res.status, headers: res.headers, text: await res.text() };
  };
  return { cfg, routes, call, close: () => server.close() };
}

test('каждый маршрут панели без токена и с неверным токеном отвечает так же, как несуществующий адрес', async () => {
  for (const extra of [{}, { panel: true }]) {
    const t = await start({}, extra);
    try {
      const missing = await t.call('GET', '/no-such-page');
      assert.equal(missing.status, 404);
      const list = t.routes.filter(r => r.path.startsWith(t.cfg.adminPath + '/'));
      assert.ok(list.length >= (extra.panel ? 30 : 23), 'маршрутов: ' + list.length);
      for (const r of list) {
        const p = r.path.replace(/:\w+/g, '1');
        for (const h of [{}, { 'X-Access-Key': 'wrong-token-0123456789' }, { Authorization: 'Bearer ' + TOKEN + 'x' }, { 'X-Access-Key': TOKEN.slice(0, -1) }]) {
          const out = await t.call(r.method, p, h);
          assert.equal(out.status, 404, `${r.method} ${p}`);
          assert.equal(out.text, missing.text, `${r.method} ${p}: ответ не отличается от обычного 404`);
        }
        assert.equal((await t.call(r.method, p + '?token=' + TOKEN + '&key=' + TOKEN)).status, 404, 'токен в адресе не принимается');
      }
    } finally { t.close(); }
  }
});

test('других административных маршрутов нет: всё, что связано с панелью, лежит под скрытым адресом', async () => {
  const t = await start({}, { panel: true });
  try {
    const outside = t.routes.filter(r => !r.path.startsWith(t.cfg.adminPath));
    assert.deepEqual(outside.filter(r => /admin|staff|panel|secret|private|setup/i.test(r.path)), []);
    for (const p of ['/admin', '/admin/', '/admin.html', '/administrator', '/panel', '/dashboard', '/admin/panel.js', '/admin/panel.html', '/assets/panel.js', '/api/v1/admin/session', '/api/v1/admin/orders', '/api/v1/admin/mode', '/api/v1/staff/orders']) {
      assert.equal((await t.call('GET', p, { 'X-Access-Key': TOKEN, Authorization: 'Bearer ' + TOKEN })).status, 404, p + ' — старый или стандартный адрес закрыт даже с верным токеном');
    }
  } finally { t.close(); }
});

test('верный токен открывает своё: ADMIN_TOKEN — заказы, STAFF_TOKEN — только раздел сотрудника', async () => {
  const t = await start();
  try {
    const api = t.cfg.adminPath + '/api', B = k => ({ 'X-Access-Key': k, Authorization: 'Bearer ' + k });
    assert.equal((await t.call('GET', api + '/session', B(TOKEN))).status, 200);
    assert.match((await t.call('GET', api + '/orders', B(TOKEN))).text, /ЗАКАЗ/);
    assert.equal((await t.call('GET', api + '/orders', B(STAFF))).status, 404);
    assert.equal((await t.call('GET', api + '/staff/orders', B(STAFF))).status, 200);
    assert.equal((await t.call('GET', api + '/staff/orders', B(TOKEN))).status, 404);
  } finally { t.close(); }
});

test('страница панели: без токена — код 404 и пустая форма, с токеном — панель', async () => {
  const t = await start();
  try {
    for (const h of [{}, { 'X-Access-Key': 'wrong-token-0123456789' }]) {
      const out = await t.call('GET', t.cfg.adminPath, h);
      assert.equal(out.status, 404);
      assert.match(out.headers.get('x-robots-tag'), /noindex/);
      assert.equal(out.headers.get('x-access-role'), null);
      assert.ok(!/adminView|adminDashboard|\/api|магазин|shop/i.test(out.text), 'форма ничего не рассказывает о панели');
    }
    const ok = await t.call('GET', t.cfg.adminPath, { 'X-Access-Key': TOKEN });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('x-access-role'), 'admin');
    for (const x of ['id="adminView"', 'id="adminDashboard"', 'function checkAdminAuth', 'const PANEL_MSG']) assert.equal(ok.text.split(x).length, 2, x);
    assert.ok(!ok.text.includes(TOKEN), 'сам токен в страницу не попадает');
    assert.equal((await t.call('GET', t.cfg.adminPath, { 'X-Access-Key': STAFF })).headers.get('x-access-role'), 'staff');
  } finally { t.close(); }
});

test('витрина: ни ссылок на панель, ни её кода, ни скрытого адреса', async () => {
  const t = await start();
  try {
    const { text } = await t.call('GET', '/');
    assert.ok(!text.includes(t.cfg.adminPath));
    for (const re of [/adminView|adminDashboard|adminLogin|navAdmin|switchView\('admin'\)/, /\/api\/v1\/(admin|staff)/, /ADMIN_TOKEN|STAFF_TOKEN|X-Access-Key/i, /pin-login|checkAdminAuth|loggedInAdmin/, /админк|админ-|панель управления|администратор/i, /ადმინ/, /admin(istrator)?\s?(panel|page|login)|administrator/i]) {
      const m = re.exec(text);
      assert.equal(m, null, m && text.slice(Math.max(0, m.index - 60), m.index + 60));
    }
  } finally { t.close(); }
});

test('без ADMIN_TOKEN (или с коротким) панели и её маршрутов нет совсем', async () => {
  for (const bad of ['', 'short', 'очень-длинный-пароль-кириллицей']) {
    const t = await start({ ADMIN_TOKEN: bad });
    try {
      assert.equal(t.cfg.adminPath, '');
      assert.deepEqual(t.routes.filter(r => /\/api\/(session|orders|pin-login)$/.test(r.path)), []);
      assert.equal((await t.call('GET', '/')).status, 200, 'магазин при этом работает');
    } finally { t.close(); }
  }
});

test('скрытый адрес: свой из ADMIN_PATH или вычисленный из токена; угадываемые варианты отклоняются', () => {
  const auto = makeConfig({ ADMIN_TOKEN: TOKEN }).adminPath;
  assert.match(auto, /^\/[0-9a-f]{32}$/);
  assert.equal(auto, deriveAdminPath(TOKEN), 'после перезапуска адрес тот же');
  assert.notEqual(auto, deriveAdminPath(TOKEN + '1'), 'новый токен — новый адрес');
  assert.equal(makeConfig({ ADMIN_TOKEN: TOKEN, ADMIN_PATH: '/k7Qm2ZxT9vB4nR8w/' }).adminPath, '/k7Qm2ZxT9vB4nR8w');
  for (const bad of ['admin', '/admin', 'my-secret-admin-page', 'super-panel-2026-xyz', 'aaaaaaaaaaaaaaaaaaaa', 'short', 'с-кириллицей-внутри-адреса', 'a/b/c/d/e/f/g/h/i/j', '../../etc/passwd-1234']) {
    assert.equal(cleanAdminPath(bad), '', bad);
    const c = makeConfig({ ADMIN_TOKEN: TOKEN, ADMIN_PATH: bad });
    assert.equal(c.adminPath, auto); assert.equal(c.adminPathRejected, true);
  }
});
