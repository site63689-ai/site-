'use strict';
/**
 * Размерные сетки товаров (одежда и обувь).
 *
 * Как устроено:
 *  - в настройках магазина: sizesEnabled (вкл/выкл, по умолчанию включено) и sizeGrids ('clothing' | 'shoes' | 'both');
 *  - у товара: sizeType ('none' | 'clothing' | 'shoes') и sizes — размеры, которые админ отметил как «в наличии».
 *    Размер без галочки = «нет в наличии»: покупатель видит его неактивным и выбрать не может.
 *  - Пока размеры выключены в настройках, магазин работает как раньше (без выбора размера), а отмеченные
 *    у товаров размеры просто сохраняются — после включения ничего не нужно отмечать заново.
 */
const SIZE_GRIDS = Object.freeze({
  clothing: Object.freeze(['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', '4XL', 'One Size']),
  shoes: Object.freeze(['35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46'])
});
const SIZE_TYPES = ['none', 'clothing', 'shoes'];
const GRID_MODES = ['clothing', 'shoes', 'both'];
// Старые обозначения (прежние версии сайта и разные написания) → стандартные
const ALIASES = { '3XL': 'XXXL', 'XXXXL': '4XL', ONESIZE: 'One Size', 'ONE SIZE': 'One Size', OS: 'One Size' };
const CANON = new Map();
for (const s of [...SIZE_GRIDS.clothing, ...SIZE_GRIDS.shoes]) CANON.set(s.toUpperCase(), s);
for (const [k, v] of Object.entries(ALIASES)) CANON.set(k, v);

/** Стандартное написание размера или '' (неизвестный) */
function canonSize(v) {
  const s = String(v == null ? '' : v).trim().replace(/\s+/g, ' ').toUpperCase();
  return CANON.get(s) || CANON.get(s.replace(/ /g, '')) || '';
}

/** Приводит тип сетки и список размеров к допустимому виду (порядок — как в стандартной сетке) */
function cleanSizes(type, sizes) {
  const sizeType = SIZE_GRIDS[type] ? type : 'none';
  if (sizeType === 'none') return { sizeType, sizes: [] };
  const want = new Set((Array.isArray(sizes) ? sizes : []).map(canonSize).filter(Boolean));
  return { sizeType, sizes: SIZE_GRIDS[sizeType].filter(s => want.has(s)) };
}

/** Настройки размеров магазина */
const cleanSizesEnabled = v => v !== false; // по умолчанию включено; выключается тумблером в админке
const cleanSizeGrids = v => (GRID_MODES.includes(v) ? v : 'both');

/** Нужно ли покупателю выбирать размер у этого товара при текущих настройках магазина */
function productHasSizes(product, settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  if (s.sizesEnabled === false || !product) return false;
  const t = product.sizeType;
  if (t !== 'clothing' && t !== 'shoes') return false;
  const mode = cleanSizeGrids(s.sizeGrids);
  return mode === 'both' || mode === t;
}

/** Размер из заказа: пустая строка или одно из стандартных значений; иначе null (ошибка) */
function cleanOrderSize(v) {
  const raw = String(v == null ? '' : v).trim();
  if (!raw) return '';
  return canonSize(raw) || null;
}
const SIZE_WORD = { ru: 'размер', ka: 'ზომა', en: 'size' };
const withSize = (name, size, lang = 'ru') => (size ? `${name} (${SIZE_WORD[lang] || SIZE_WORD.ru} ${size})` : name);

module.exports = { SIZE_GRIDS, SIZE_TYPES, GRID_MODES, canonSize, cleanSizes, cleanSizesEnabled, cleanSizeGrids, productHasSizes, cleanOrderSize, withSize, SIZE_WORD };
