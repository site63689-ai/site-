'use strict';
/**
 * Размерные сетки и крой (посадка) товаров. Тип сетки, отмеченные админом размеры и варианты кроя
 * хранятся вместе с товаром (центральная база содержимого сайта), покупатель выбирает только из отмеченных.
 *   sizeType: 'none' | 'clothing' | 'pants' | 'shoes' | 'custom'
 *   sizes:    отмеченные размеры (для 'custom' — свои значения, заданные админом)
 *   fits:     отмеченные варианты кроя (пусто — у товара нет выбора кроя)
 */
const SIZE_GRIDS = Object.freeze({
  clothing: Object.freeze(['XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL']),
  pants: Object.freeze(['28', '30', '32', '34', '36', '38', 'XS', 'S', 'M', 'L', 'XL', 'XXL']),
  shoes: Object.freeze(['EU 36', 'EU 37', 'EU 38', 'EU 39', 'EU 40', 'EU 41', 'EU 42', 'EU 43', 'EU 44', 'EU 45', 'EU 46'])
});
const SIZE_TYPES = ['none', 'clothing', 'pants', 'shoes', 'custom'];
const FITS = Object.freeze(['Baggy', 'Slim', 'Regular', 'Oversize', 'Relaxed', 'Straight']);
const MAX_CUSTOM_SIZES = 30;
const SIZE_RE = /^[\p{L}\p{N}][\p{L}\p{N} .,/+\-½]{0,19}$/u;

/** Одно значение размера: обрезка пробелов, верхний регистр, только безопасные символы; иначе '' */
function normSize(v) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim().toUpperCase();
  return SIZE_RE.test(s) ? s : '';
}
// старые записи: «3XL» → «XXXL», размер обуви без «EU» → «EU 40»
const ALIASES = { '3XL': 'XXXL', '2XL': 'XXL' };
function normGridSize(type, v) {
  let s = normSize(v);
  if (ALIASES[s]) s = ALIASES[s];
  if (type === 'shoes' && /^\d{2}$/.test(s)) s = 'EU ' + s;
  if (type === 'shoes') s = s.replace(/^EU\s*/, 'EU ');
  return s;
}

/** Приводит тип сетки и список размеров к допустимому виду (порядок — как в стандартной сетке) */
function cleanSizes(type, sizes) {
  const sizeType = SIZE_TYPES.includes(type) ? type : 'none';
  const list = Array.isArray(sizes) ? sizes : [];
  if (sizeType === 'none') return { sizeType, sizes: [] };
  if (sizeType === 'custom') {
    const out = [];
    const seen = new Set();
    for (const v of list) {
      const s = normSize(v);
      if (s && !seen.has(s)) { seen.add(s); out.push(s); }
      if (out.length >= MAX_CUSTOM_SIZES) break;
    }
    return { sizeType, sizes: out };
  }
  const want = new Set(list.map(s => normGridSize(sizeType, s)));
  return { sizeType, sizes: SIZE_GRIDS[sizeType].filter(s => want.has(s)) };
}
/** Отмеченные варианты кроя (порядок — как в стандартном списке) */
function cleanFits(fits) {
  const want = new Set((Array.isArray(fits) ? fits : []).map(f => String(f == null ? '' : f).trim().toLowerCase()));
  return FITS.filter(f => want.has(f.toLowerCase()));
}
const hasSizeGrid = p => !!(p && SIZE_TYPES.includes(p.sizeType) && p.sizeType !== 'none');
const hasFits = p => !!(p && Array.isArray(p.fits) && p.fits.length);

/** Размер из заказа: пустая строка или безопасное значение; иначе null (ошибка) */
function cleanOrderSize(v) {
  if (v == null || String(v).trim() === '') return '';
  const s = normSize(v);
  return s || null;
}
/** Крой из заказа: пустая строка или одно из стандартных значений; иначе null (ошибка) */
function cleanOrderFit(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  return FITS.find(f => f.toLowerCase() === s) || null;
}
const SIZE_WORD = { ru: 'размер', ka: 'ზომა', en: 'size' };
const FIT_WORD = { ru: 'крой', ka: 'მორგება', en: 'fit' };
const withSize = (name, size, lang = 'ru', fit = '') => {
  const parts = [];
  if (size) parts.push(`${SIZE_WORD[lang] || SIZE_WORD.ru} ${size}`);
  if (fit) parts.push(`${FIT_WORD[lang] || FIT_WORD.ru} ${fit}`);
  return parts.length ? `${name} (${parts.join(', ')})` : name;
};

module.exports = { SIZE_GRIDS, SIZE_TYPES, FITS, cleanSizes, cleanFits, hasSizeGrid, hasFits, cleanOrderSize, cleanOrderFit, withSize, SIZE_WORD, FIT_WORD };
