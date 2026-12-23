'use strict';
// Версия сайта БЕЗ размеров: у всех товаров «без размеров», заказ оформляется без выбора размера.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeConfig } = require('../src/config');
const { openDb } = require('../src/db');
const { makeService } = require('../src/service');
const { makeContentStore, cleanContent } = require('../src/content-store');
const { cleanSizes } = require('../src/sizes');
const { buildKnowledge } = require('../src/knowledge');

const PHONE = '+995 555 11 22 33';
// как будто в базе остались товары с размерами от прежней версии сайта
const catalog = () => ({ products: [
  { id: 1, price: 20, name: { ru: 'Футболка' }, sizeType: 'clothing', sizes: ['S', 'M'] },
  { id: 2, price: 90, name: { ru: 'Кеды' }, sizeType: 'shoes', sizes: ['40'] },
  { id: 3, price: 5, name: { ru: 'Носки' } }
] });

test('размеры отключены: у любого товара «без размеров»', () => {
  assert.deepEqual(cleanSizes('clothing', ['S', 'M']), { sizeType: 'none', sizes: [] });
  assert.deepEqual(cleanSizes('shoes', ['40']), { sizeType: 'none', sizes: [] });
  assert.ok(cleanContent(catalog()).products.every(p => p.sizeType === 'none' && p.sizes.length === 0));
  const kb = buildKnowledge(cleanContent(catalog()), '');
  assert.ok(!/Размеры/.test(kb), 'ИИ-помощник не упоминает размеры');
});

test('заказ без размера проходит, в том числе у товаров, где раньше были размеры', async () => {
  const db = openDb(':memory:');
  const store = makeContentStore(db);
  store.seed(catalog(), 'seed:embedded');
  const service = makeService({ db, cfg: makeConfig({}), payments: { enabledNames: () => [], get: () => null }, telegram: { newOrder() {} }, live: { getState: async () => store.get(['products']).content } });
  const r = await service.createOrder({ customer: { name: 'Ника', phone: PHONE, address: 'Тбилиси, ул. 1' }, items: [{ id: 1, qty: 2 }, { id: 2, qty: 1 }, { id: 3, qty: 1 }], method: 'courier', lang: 'ru' });
  assert.equal(r.totalTetri, (20 * 2 + 90 + 5) * 100);
  const items = service.admin.orders().find(o => o.id === r.orderId).items;
  assert.ok(items.every(i => !i.size), 'в заказе нет размеров');
  // если старая корзина прислала размер — он просто игнорируется
  const r2 = await service.createOrder({ customer: { name: 'Ника', phone: PHONE, address: 'Тбилиси, ул. 1' }, items: [{ id: 1, qty: 1, size: 'M' }], method: 'courier', lang: 'ru' });
  assert.ok(!service.admin.orders().find(o => o.id === r2.orderId).items[0].size);
});

test('на странице нет выбора размеров ни в админке, ни у покупателя', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  assert.ok(!html.includes('id="prodSizeBox"') && !html.includes('name="prodSizeType"'), 'в форме товара нет «Размерной сетки»');
  assert.match(html, /const hasSizes = \(\) => false;/);
});
