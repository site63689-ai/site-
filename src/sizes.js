'use strict';
/**
 * Размерные сетки товаров. Тип сетки и отмеченные админом размеры хранятся вместе с товаром
 * (центральная база содержимого сайта), покупатель выбирает только из отмеченных.
 */
const SIZE_GRIDS = Object.freeze({
  clothing: Object.freeze(['XS', 'S', 'M', 'L', 'XL', 'XXL', '3XL', '4XL']),
  shoes: Object.freeze(['36', '37', '38', '39', '40', '41', '42', '43', '44', '45'])
});
const SIZE_TYPES = ['none', 'clothing', 'shoes'];
const SIZES_DISABLED = true;
const ALL_SIZES = new Set([...SIZE_GRIDS.clothing, ...SIZE_GRIDS.shoes]);

/** Приводит тип сетки и список размеров к допустимому виду (порядок — как в стандартной сетке) */
function cleanSizes(type, sizes) {
  // В этой версии сайта размеры отключены: у любого товара — «без размеров»
  if (SIZES_DISABLED) return { sizeType: 'none', sizes: [] };
  const sizeType = SIZE_GRIDS[type] ? type : 'none';
  if (sizeType === 'none') return { sizeType, sizes: [] };
  const want = new Set((Array.isArray(sizes) ? sizes : []).map(s => String(s).trim().toUpperCase()));
  return { sizeType, sizes: SIZE_GRIDS[sizeType].filter(s => want.has(s)) };
}
/** Размер из заказа: пустая строка или одно из стандартных значений; иначе null (ошибка) */
function cleanOrderSize(v) {
  const s = String(v == null ? '' : v).trim().toUpperCase();
  if (!s) return '';
  return ALL_SIZES.has(s) ? s : null;
}
const SIZE_WORD = { ru: 'размер', ka: 'ზომა', en: 'size' };
const withSize = (name, size, lang = 'ru') => (size ? `${name} (${SIZE_WORD[lang] || SIZE_WORD.ru} ${size})` : name);

module.exports = { SIZE_GRIDS, SIZE_TYPES, cleanSizes, cleanOrderSize, withSize, SIZE_WORD };
