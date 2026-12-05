'use strict';
// Размеры (одежда, штаны/джинсы, обувь EU, свои) и крой/посадка: модель товара, заказ, уведомления, страница.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeConfig } = require('../src/config');
const { openDb } = require('../src/db');
const { makeService } = require('../src/service');
const { makeContentStore, cleanContent } = require('../src/content-store');
const { cleanSizes, cleanFits, cleanOrderFit, withSize, SIZE_GRIDS, FITS } = require('../src/sizes');
const { buildKnowledge } = require('../src/knowledge');

const PHONE = '+995 555 11 22 33';
const CUSTOMER = { name: 'Ника', phone: PHONE, address: 'Тбилиси, ул. 1' };
const catalog = () => ({ products: [
  { id: 1, price: 20, name: { ru: 'Футболка' }, sizeType: 'clothing', sizes: ['S', 'M', '3XL'], fits: ['oversize', 'Regular'] },
  { id: 2, price: 90, name: { ru: 'Кеды' }, sizeType: 'shoes', sizes: ['40', 'EU 41'] },
  { id: 3, price: 5, name: { ru: 'Носки' } },
  { id: 4, price: 60, name: { ru: 'Джинсы' }, sizeType: 'pants', sizes: ['30', '32', 'M'], fits: ['Baggy', 'Slim', 'Skinny'] },
  { id: 5, price: 15, name: { ru: 'Шапка' }, sizeType: 'custom', sizes: ['One size', ' 56-58 ', 'one size', '<b>'] }
] });

function setup() {
  const db = openDb(':memory:');
  const store = makeContentStore(db);
  store.seed(catalog(), 'seed:embedded');
  const sent = [];
  const service = makeService({ db, cfg: makeConfig({}), payments: { enabledNames: () => [], get: () => null }, telegram: { newOrder(o) { sent.push(o); } }, live: { getState: async () => store.get(['products']).content } });
  return { service, sent };
}

test('сетки размеров и список кроя', () => {
  assert.deepEqual(SIZE_GRIDS.clothing, ['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL']);
  assert.deepEqual(SIZE_GRIDS.pants, ['28', '30', '32', '34', '36', '38', 'XS', 'S', 'M', 'L', 'XL', 'XXL']);
  assert.equal(SIZE_GRIDS.shoes[0], 'EU 36');
  assert.equal(SIZE_GRIDS.shoes.at(-1), 'EU 46');
  assert.deepEqual(FITS, ['Baggy', 'Slim', 'Regular', 'Oversize', 'Relaxed', 'Straight']);
});

test('товар: размеры и крой приводятся к допустимому виду', () => {
  const [tee, shoes, socks, jeans, hat] = cleanContent(catalog()).products;
  assert.deepEqual([tee.sizeType, tee.sizes, tee.fits], ['clothing', ['S', 'M', 'XXXL'], ['Regular', 'Oversize']]);
  assert.deepEqual([shoes.sizeType, shoes.sizes, shoes.fits], ['shoes', ['EU 40', 'EU 41'], []]);
  assert.deepEqual([socks.sizeType, socks.sizes, socks.fits], ['none', [], []]);
  assert.deepEqual([jeans.sizeType, jeans.sizes, jeans.fits], ['pants', ['30', '32', 'M'], ['Baggy', 'Slim']]);
  assert.deepEqual([hat.sizeType, hat.sizes], ['custom', ['ONE SIZE', '56-58']]);
  assert.deepEqual(cleanSizes('weird', ['M']), { sizeType: 'none', sizes: [] });
  assert.deepEqual(cleanFits(['x', 'STRAIGHT']), ['Straight']);
  assert.equal(cleanOrderFit('bad'), null);
});

test('заказ: размер и крой обязательны, сохраняются и уходят в уведомление', async () => {
  const { service, sent } = setup();
  const r = await service.createOrder({ customer: CUSTOMER, items: [
    { id: 1, qty: 1, size: 'M', fit: 'Oversize' }, { id: 1, qty: 1, size: 'M', fit: 'Regular' },
    { id: 2, qty: 1, size: 'EU 40' }, { id: 3, qty: 1 }, { id: 4, qty: 2, size: '32', fit: 'baggy' }, { id: 5, qty: 1, size: '56-58' }
  ], method: 'courier', lang: 'ru' });
  assert.equal(r.totalTetri, (20 + 20 + 90 + 5 + 60 * 2 + 15) * 100);
  const items = service.admin.orders().find(o => o.id === r.orderId).items;
  assert.equal(items.length, 6, 'разный крой — разные строки');
  assert.deepEqual(items.map(i => [i.size || '', i.fit || '']), [['M', 'Oversize'], ['M', 'Regular'], ['EU 40', ''], ['', ''], ['32', 'Baggy'], ['56-58', '']]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].items[4].fit, 'Baggy');

  const bad = async (items, code) => assert.rejects(service.createOrder({ customer: CUSTOMER, items, method: 'courier', lang: 'ru' }), e => e.code === code);
  await bad([{ id: 1, qty: 1, size: 'M' }], 'fit_required');
  await bad([{ id: 1, qty: 1, fit: 'Regular' }], 'size_required');
  await bad([{ id: 1, qty: 1, size: 'M', fit: 'Slim' }], 'fit_unavailable');
  await bad([{ id: 4, qty: 1, size: '36', fit: 'Slim' }], 'size_unavailable');
  await bad([{ id: 1, qty: 1, size: 'M', fit: 'Skinny' }], 'bad_items');
  // у товара без кроя/размеров присланные значения просто игнорируются
  const r2 = await service.createOrder({ customer: CUSTOMER, items: [{ id: 3, qty: 1, size: 'M', fit: 'Slim' }], method: 'courier', lang: 'ru' });
  const it = service.admin.orders().find(o => o.id === r2.orderId).items[0];
  assert.ok(!it.size && !it.fit);
});

test('название позиции для оплаты и ИИ-помощник знают размер и крой', () => {
  assert.equal(withSize('Джинсы', '32', 'ru', 'Baggy'), 'Джинсы (размер 32, крой Baggy)');
  assert.equal(withSize('Носки', '', 'en'), 'Носки');
  const kb = buildKnowledge(cleanContent(catalog()), '');
  assert.match(kb, /Размеры \(брюк \/ джинсов\) в наличии: 30, 32, M/);
  assert.match(kb, /Крой \/ посадка на выбор: Baggy, Slim/);
});

test('на странице есть выбор размеров и кроя в админке и у покупателя', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(html.includes('id="prodSizeBox"') && html.includes('name="prodSizeType"') && html.includes('value="pants"') && html.includes('value="custom"'));
  assert.ok(html.includes('id="prodFitBox"') && html.includes('function fitPickerHtml('));
  assert.match(html, /const hasSizes = p => /);
});
