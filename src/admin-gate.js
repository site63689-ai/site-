'use strict';
/**
 * Защита панели управления и всего её API.
 *
 *  1. Адрес. Панель и её API живут только под скрытым адресом (ADMIN_PATH). Если он не задан, адрес вычисляется
 *     из ADMIN_TOKEN: у каждого магазина свой, угадать его нельзя, а при смене токена он меняется.
 *  2. Токен. Каждый запрос под этим адресом проходит gate(). Без верного токена ответ — 404, такой же,
 *     как на любой несуществующий адрес: по ответу нельзя понять, что здесь что-то есть.
 *
 * Токен принимается в заголовке X-Access-Key или Authorization: Bearer … и никогда — в адресе страницы
 * (адреса попадают в журналы сервера и историю браузера).
 */
const crypto = require('node:crypto');
const { safeEqual } = require('./util');

const PATH_RE = /^[A-Za-z0-9_-]{16,128}$/;
const GUESSABLE_RE = /admin|panel|dashboard|login|manage|backoffice|cabinet/i;

/** Адрес из ADMIN_PATH: '/xxxx…' либо '' — если он короткий, содержит угадываемое слово или недопустимые символы */
function cleanAdminPath(raw) {
  const s = String(raw || '').trim().replace(/^\/+|\/+$/g, '');
  if (!PATH_RE.test(s) || GUESSABLE_RE.test(s) || new Set(s.toLowerCase()).size < 8) return '';
  return '/' + s;
}

// scrypt намеренно медленный: даже зная адрес, подобрать по нему токен перебором не получится
const derived = new Map();
function deriveAdminPath(token) {
  if (!derived.has(token)) derived.set(token, '/' + crypto.scryptSync(token, 'online-store:admin-path:v1', 16).toString('hex'));
  return derived.get(token);
}

const notFound = res => res.status(404).json({ error: 'not_found' });

function bearer(req) {
  const m = /^Bearer (.+)$/.exec((req.headers && req.headers.authorization) || '');
  return m ? m[1] : '';
}

function makeAdminGate(cfg) {
  const isAdminKey = k => !!k && !!cfg.adminToken && safeEqual(k, cfg.adminToken);
  const isStaffKey = k => !!k && !!cfg.staffToken && safeEqual(k, cfg.staffToken);

  /** 'admin' — ADMIN_TOKEN, 'staff' — STAFF_TOKEN (если владелец его задал), '' — токена нет или он неверный */
  function roleOf(req) {
    const key = String((req.headers && req.headers['x-access-key']) || '') || bearer(req);
    return isAdminKey(key) ? 'admin' : isStaffKey(key) ? 'staff' : '';
  }
  /** Общий вход: стоит первым на КАЖДОМ маршруте панели */
  function gate(req, res, next) {
    if (!roleOf(req)) return notFound(res);
    next();
  }
  /** Маршруты владельца: только ADMIN_TOKEN (STAFF_TOKEN сюда не подходит) */
  function requireAdmin(req, res, next) {
    if (!isAdminKey(bearer(req))) return notFound(res);
    next();
  }
  /** Маршруты сотрудника: только STAFF_TOKEN */
  function requireStaff(req, res, next) {
    if (!isStaffKey(bearer(req))) return notFound(res);
    next();
  }
  return { roleOf, gate, requireAdmin, requireStaff };
}

module.exports = { makeAdminGate, cleanAdminPath, deriveAdminPath, bearer, notFound };
