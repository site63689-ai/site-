'use strict';
/**
 * Страница панели управления: витрина (public/index.html) + файлы из папки admin/.
 * Папка admin/ лежит вне public и по сети не раздаётся: её содержимое получает только тот, кто прислал верный токен.
 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'admin');

/** Файлы панели или null, если папки admin/ нет (тогда панель просто выключена, магазин работает) */
function loadAdminFiles(dir = DIR) {
  const read = f => fs.readFileSync(path.join(dir, f), 'utf8');
  try {
    return { gate: read('gate.html'), html: read('panel.html'), css: read('panel.css'), js: read('panel-i18n.js') + '\n' + read('panel.js') };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// Вставка перед последним вхождением метки (в скриптах страницы могут встречаться такие же строки)
function insertBefore(html, mark, text) {
  const i = html.lastIndexOf(mark);
  if (i < 0) throw new Error('В public/index.html не найдено: ' + mark);
  return html.slice(0, i) + text + html.slice(i);
}

function buildAdminPage(siteHtml, files) {
  let out = siteHtml.replace('</head>', () => '    <meta name="robots" content="noindex, nofollow">\n    <style>\n' + files.css + '    </style>\n</head>');
  // раздел панели — внутрь основного контейнера страницы, окно товара — рядом с окном корзины
  const [view, modal] = files.html.split('<!-- Product Modal -->');
  out = out.replace(/([ \t]*<\/div>\s*)(<!-- Cart Modal -->)/, (m, end, cart) => view + end + (modal || '').trim() + '\n\n    ' + cart);
  if (!out.includes('id="adminView"') || !out.includes(files.css)) throw new Error('Панель не удалось вставить: изменилась разметка public/index.html');
  return insertBefore(out, '</body>', '<script>\n' + files.js + '</script>\n');
}

module.exports = { loadAdminFiles, buildAdminPage };
