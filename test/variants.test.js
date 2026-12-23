'use strict';
// Парфюмерия: варианты товара (объём — своя цена и наличие) и пол. Цена заказа — строго цена выбранного варианта.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeConfig } = require('../src/config');
const { openDb } = require('../src/db');
const { makeService } = require('../src/service');
const { makeContentStore, cleanContent } = require('../src/content-store');
const { cleanVariants, cleanGender, cleanVariantId } = require('../src/variants');
const { buildKnowledge } = require('../src/knowledge');
const { makeTelegram } = require('../src/telegram');

const catalog = () => ({ products: [
  { id: 1, price: 120, name: { ka: 'ვარდის სუნამო', ru: 'Розовый аромат' }, gender: 'female', variants: [
    { id: 'v30', label: '30 მლ', price: 120, inStock: true },
    { id: 'v50', label: '50 მლ', price: 180.5, inStock: true },
    { id: 'v100', label: '100 მლ + 10 მლ', price: 260, inStock: false }
  ] },
  { id: 2, price: 90, name: { ka: 'ხის სუნამო' }, gender: 'male' },
  { id: 3, price: 5, name: { ka: 'ჩანთა' } } // старый товар: без пола и вариантов
] });
const customer = { name: 'ნინო', phone: '+995 555 11 22 33', address: 'თბილისი, რუსთაველის 12' };
function setup() {
  const db = openDb(':memory:');
  const store = makeContentStore(db);
  store.seed(catalog(), 'seed:embedded');
  const sent = [];
  const service = makeService({ db, cfg: makeConfig({}), payments: { enabledNames: () => [], get: () => null }, telegram: { newOrder: o => sent.push(o) }, live: { getState: async () => store.get(['products', 'settings']).content } });
  return { service, sent, store };
}
const order = (items, extra = {}) => ({ customer, items, method: 'courier', lang: 'ka', ...extra });

test('модель: безопасные значения для старых товаров, чистка вариантов и пола', () => {
  const c = cleanContent(catalog());
  assert.equal(c.products[2].gender, '');
  assert.deepEqual(c.products[2].variants, []);
  assert.equal(c.products[0].variants[1].price, 180.5);
  assert.deepEqual(cleanVariants([{ id: 'a', label: ' 10 მლ ', price: '40' }, { id: 'a', label: 'dup', price: 1 }, { id: 'b', label: '', price: 5 }, { id: 'c', label: 'x', price: 0 }, { id: 'bad id', label: 'y', price: 3 }, { id: 'd', label: '<b>5 მლ</b>', price: 9, inStock: false }]),
    [{ id: 'a', label: '10 მლ', price: 40, inStock: true }, { id: 'd', label: 'b5 მლ/b', price: 9, inStock: false }]);
  assert.equal(cleanGender('unisex'), 'unisex');
  assert.equal(cleanGender('other'), '');
  assert.equal(cleanVariantId('v 1'), null);
  assert.equal(cleanVariantId(''), '');
});

test('заказ: цена — строго цена выбранного варианта; 30 მლ и 50 მლ — отдельные позиции', async () => {
  const { service, sent } = setup();
  const items = [{ id: 1, qty: 2, variantId: 'v30' }, { id: 1, qty: 1, variantId: 'v50' }, { id: 1, qty: 1, variantId: 'v30' }, { id: 2, qty: 1 }, { id: 3, qty: 1 }];
  const expected = (3 * 12000) + 18050 + 9000 + 500;
  const r = await service.createOrder(order(items, { expectedTotalTetri: expected }));
  assert.equal(r.totalTetri, expected);
  const o = service.admin.orders().find(x => x.id === r.orderId);
  assert.deepEqual(o.items.map(i => [i.id, i.variant || '', i.priceTetri, i.qty]), [[1, '30 მლ', 12000, 3], [1, '50 მლ', 18050, 1], [2, '', 9000, 1], [3, '', 500, 1]]);
  assert.ok(o.items.every(i => Number.isInteger(i.priceTetri) && i.priceTetri > 0));
  // Telegram: название, вариант, цена и количество
  const tg = makeTelegram(makeConfig({ TELEGRAM_BOT_TOKEN: '1:x', TELEGRAM_CHAT_ID: '1', NOTIFY_LANG: 'ka' }));
  const msgs = []; const orig = global.fetch;
  global.fetch = async (u, opt) => { msgs.push(JSON.parse(opt.body).text); return { ok: true, json: async () => ({ ok: true }) }; };
  try { await tg.newOrder(sent[0]); } finally { global.fetch = orig; }
  assert.match(msgs[0], /ვარდის სუნამო — <b>50 მლ<\/b> × 1 — 180\.50 ₾/);
  assert.match(msgs[0], /ვარდის სუნამო — <b>30 მლ<\/b> × 3 — 360\.00 ₾/);
});

test('заказ: вариант обязателен, должен существовать и быть в наличии; базовая цена не подставляется', async () => {
  const { service } = setup();
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1 }])), e => e.code === 'variant_required');
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1, variantId: 'v100' }])), e => e.code === 'variant_unavailable');
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1, variantId: 'nope' }])), e => e.code === 'variant_unavailable');
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1, variantId: 'v 30' }])), e => e.code === 'bad_items');
  // корзина видела другую сумму (например, базовую цену) — заказ не создаётся
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1, variantId: 'v50' }], { expectedTotalTetri: 12000 })), e => e.code === 'total_mismatch');
  // у товара без вариантов присланный вариант игнорируется, цена — базовая
  const r = await service.createOrder(order([{ id: 3, qty: 2, variantId: 'v30' }], { expectedTotalTetri: 1000 }));
  assert.equal(r.totalTetri, 1000);
});

test('цена из корзины игнорируется; новая цена варианта из админки действует сразу', async () => {
  const { service, store } = setup();
  const r1 = await service.createOrder(order([{ id: 1, qty: 1, variantId: 'v50', price: 1, priceTetri: 1 }]));
  assert.equal(r1.totalTetri, 18050, 'цена, присланная корзиной, не используется');
  const p = store.get(['products']).content.products[0];
  p.variants[1].price = 199;
  p.variants[2].inStock = true;
  store.applyOps({ products: { upsert: [p] } });
  const r2 = await service.createOrder(order([{ id: 1, qty: 1, variantId: 'v50' }, { id: 1, qty: 1, variantId: 'v100' }], { customer: { ...customer, phone: '+995 555 99 88 77' } }));
  assert.equal(r2.totalTetri, 19900 + 26000);
});

test('ИИ-помощник знает пол, варианты, цены и наличие', () => {
  const kb = buildKnowledge(cleanContent(catalog()), '');
  assert.match(kb, /### ვარდის სუნამო — 120 ₾/);
  assert.match(kb, /Для кого: женский/);
  assert.match(kb, /- 50 მლ — 180\.5 ₾ — в наличии/);
  assert.match(kb, /- 100 მლ \+ 10 მლ — 260 ₾ — нет в наличии/);
  assert.match(kb, /Для кого: мужской/);
});

test('страница: пол и варианты в админке, фильтр, корзина по товару+варианту, переводы', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const panel = ['panel.html', 'panel-i18n.js'].map(f => fs.readFileSync(path.join(__dirname, '..', 'admin', f), 'utf8')).join('\n');
  for (const id of ['prodGender', 'prodVariantRows', 'btnAddVariant']) assert.ok(panel.includes(`id="${id}"`), id);
  assert.ok(html.includes('id="genderFilter"'));
  assert.match(html, /function variantPickerHtml/);
  assert.match(html, /const key = p\.id \+ '\|' \+ size \+ '\|' \+ variantId;/);
  assert.match(html, /expectedTotalTetri: lines\.reduce\(\(sum, l\) => sum \+ lineTetri\(l\), 0\)/);
  for (const w of ["gender_all: 'ყველა'", "gender_male: 'მამაკაცის'", "gender_female: 'ქალის'", "gender_unisex: 'უნისექსი'"]) assert.ok(html.includes(w), w);
  assert.ok(/variantInStock: ["']მარაგშია["']/.test(panel));
});
