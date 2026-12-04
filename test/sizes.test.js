'use strict';
// Размеры одежды и обуви: включаются в настройках магазина, у товара — сетка и галочки «в наличии».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeConfig } = require('../src/config');
const { openDb } = require('../src/db');
const { makeService } = require('../src/service');
const { makeContentStore, cleanContent } = require('../src/content-store');
const { cleanSizes, cleanOrderSize, productHasSizes, SIZE_GRIDS } = require('../src/sizes');
const { buildKnowledge } = require('../src/knowledge');
const { makeOfflineAnswers } = require('../src/offline-answers');

const PHONE = '+995 555 11 22 33';
const catalog = (settings = {}) => ({ settings, products: [
  { id: 1, price: 20, name: { ru: 'Футболка', ka: 'მაისური' }, sizeType: 'clothing', sizes: ['S', 'M', 'one size'] },
  { id: 2, price: 90, name: { ru: 'Кеды', ka: 'კედები' }, sizeType: 'shoes', sizes: ['40', '41'] },
  { id: 3, price: 5, name: { ru: 'Сумка', ka: 'ჩანთა' } }
] });
const customer = { name: 'Ника', phone: PHONE, address: 'Тбилиси, ул. Руставели 1' };

function setup(settings) {
  const db = openDb(':memory:');
  const store = makeContentStore(db);
  store.seed(catalog(settings), 'seed:embedded');
  const service = makeService({ db, cfg: makeConfig({}), payments: { enabledNames: () => [], get: () => null }, telegram: { newOrder() {} }, live: { getState: async () => store.get(['products', 'settings']).content } });
  return { store, service };
}
const order = items => ({ customer, items, method: 'courier', lang: 'ru' });

test('сетки: одежда XXS–XXXL + One Size, обувь EU 35–46', () => {
  assert.deepEqual(SIZE_GRIDS.clothing, ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '4XL', 'One Size']);
  assert.deepEqual(SIZE_GRIDS.shoes, ['35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46']);
  assert.deepEqual(cleanSizes('clothing', ['m', 'xxs', 'ONE SIZE', '3XL', 'bad']), { sizeType: 'clothing', sizes: ['XXS', 'M', 'XXXL', 'One Size'] });
  assert.deepEqual(cleanSizes('shoes', ['46', '35', '47']), { sizeType: 'shoes', sizes: ['35', '46'] });
  assert.deepEqual(cleanSizes('hats', ['M']), { sizeType: 'none', sizes: [] });
  assert.equal(cleanOrderSize('one size'), 'One Size');
  assert.equal(cleanOrderSize('<b>'), null);
});

test('настройки: по умолчанию размеры включены, сетка «обе»; отмеченные размеры у товаров сохраняются', () => {
  const c = cleanContent(catalog());
  assert.equal(c.settings.sizesEnabled, true);
  assert.equal(c.settings.sizeGrids, 'both');
  assert.deepEqual(c.products[0].sizes, ['S', 'M', 'One Size']);
  assert.equal(cleanContent(catalog({ sizesEnabled: false, sizeGrids: 'hats' })).settings.sizesEnabled, false);
  assert.equal(cleanContent(catalog({ sizeGrids: 'hats' })).settings.sizeGrids, 'both');
  assert.equal(cleanContent(catalog({ sizesEnabled: true, sizeGrids: 'shoes' })).settings.sizeGrids, 'shoes');
  const p = c.products[0];
  assert.equal(productHasSizes(p, { sizesEnabled: false }), false);
  assert.equal(productHasSizes(p, { sizesEnabled: true }), true);
  assert.equal(productHasSizes(p, {}), true, 'по умолчанию включено');
  assert.equal(productHasSizes({ sizeType: 'none', sizes: [] }, {}), false, 'товар без сетки — без размеров');
  assert.equal(productHasSizes(p, { sizesEnabled: true, sizeGrids: 'shoes' }), false);
});

test('размеры выключены: заказ без размера, как раньше; присланный размер игнорируется', async () => {
  const { service } = setup({ sizesEnabled: false });
  const r = await service.createOrder(order([{ id: 1, qty: 2 }, { id: 2, qty: 1, size: '40' }, { id: 3, qty: 1 }]));
  assert.equal(r.totalTetri, (40 + 90 + 5) * 100);
  assert.ok(service.admin.orders().find(o => o.id === r.orderId).items.every(i => !i.size));
});

test('размеры включены: размер обязателен, только из отмеченных, попадает в заказ', async () => {
  const { service } = setup({ sizesEnabled: true, sizeGrids: 'both' });
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1 }])), e => e.code === 'size_required');
  await assert.rejects(() => service.createOrder(order([{ id: 1, qty: 1, size: 'XL' }])), e => e.code === 'size_unavailable');
  await assert.rejects(() => service.createOrder(order([{ id: 2, qty: 1, size: '46' }])), e => e.code === 'size_unavailable');
  const r = await service.createOrder(order([{ id: 1, qty: 1, size: 'm' }, { id: 1, qty: 1, size: 'One Size' }, { id: 2, qty: 2, size: '41' }, { id: 3, qty: 1 }]));
  const items = service.admin.orders().find(o => o.id === r.orderId).items;
  assert.deepEqual(items.map(i => [i.qty, i.size || '']), [[1, 'M'], [1, 'One Size'], [2, '41'], [1, '']]);
  assert.equal(r.totalTetri, (20 + 20 + 180 + 5) * 100);
});

test('сетка «только одежда»: у обуви размер не спрашивается', async () => {
  const { service } = setup({ sizesEnabled: true, sizeGrids: 'clothing' });
  const r = await service.createOrder(order([{ id: 2, qty: 1 }, { id: 1, qty: 1, size: 'S' }]));
  const items = service.admin.orders().find(o => o.id === r.orderId).items;
  assert.equal(items.find(i => i.id === 2).size, undefined);
  assert.equal(items.find(i => i.id === 1).size, 'S');
});

test('ИИ-помощник знает, какие размеры есть и каких нет (только когда размеры включены)', () => {
  const off = buildKnowledge(cleanContent(catalog({ sizesEnabled: false })), '');
  assert.ok(!/Размеры/.test(off));
  const kb = buildKnowledge(cleanContent(catalog({ sizesEnabled: true })), '');
  assert.match(kb, /Размеры \(одежды\) в наличии: S, M, One Size/);
  assert.match(kb, /Нет в наличии размеров: XXS, XS, L, XL, XXL, XXXL, 4XL/);
  assert.match(kb, /Размеры \(обуви \(EU\)\) в наличии: 40, 41/);
  const off2 = makeOfflineAnswers(kb, '');
  assert.ok(off2, 'офлайн-ответы разбирают базу знаний с размерами');
});

test('страница: тумблер в настройках, галочки в карточке товара, неактивные размеры у покупателя', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  for (const id of ['toggleSizesEnabled', 'settingSizeGrids', 'prodSizeBox', 'prodSizeGrid']) assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /name="prodSizeType" value="shoes"/);
  assert.match(html, /'sizesEnabled', 'sizeGrids'\]/, 'настройки размеров синхронизируются с сервером');
  assert.match(html, /size-chip off" disabled/);
  assert.ok(!html.includes('const hasSizes = () => false'));
});
