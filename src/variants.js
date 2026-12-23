'use strict';
/**
 * Варианты товара (объём/мл и т. п.) и пол — для магазина парфюмерии.
 *
 *  gender   — 'male' | 'female' | 'unisex' | '' (не указан: старые товары, фильтр «ყველა» их показывает)
 *  variants — [{ id, label, price, inStock }]: свой текст варианта (например «50 მლ»), своя цена в ₾ и наличие.
 *             Пустой список — товар продаётся как раньше, по базовой цене товара.
 * Цену варианта сервер берёт только из своей базы (каталог админки) — из корзины цена не принимается.
 */
const GENDERS = ['male', 'female', 'unisex'];
const MAX_VARIANTS = 30;
const ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

const cleanGender = v => (GENDERS.includes(v) ? v : '');
const cleanLabel = v => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f<>"'`\\&]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);

function cleanVariants(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const ids = new Set();
  for (const v of list) {
    if (!v || typeof v !== 'object') continue;
    const id = String(v.id == null ? '' : v.id).trim();
    const label = cleanLabel(v.label);
    const price = Number(v.price);
    if (!ID_RE.test(id) || ids.has(id) || !label || !Number.isFinite(price) || price <= 0 || price > 100000) continue;
    ids.add(id);
    out.push({ id, label, price: Math.round(price * 100) / 100, inStock: v.inStock !== false });
    if (out.length >= MAX_VARIANTS) break;
  }
  return out;
}

/** id варианта из заказа: '' (не указан), id или null (недопустимое значение) */
function cleanVariantId(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  return ID_RE.test(s) ? s : null;
}

/** «Название (50 მლ)» — для банка и уведомлений */
const withVariant = (name, label) => (label ? `${name} (${label})` : name);

module.exports = { GENDERS, cleanGender, cleanVariants, cleanVariantId, withVariant, MAX_VARIANTS };
