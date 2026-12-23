/* Панель управления магазином.
 *
 * Этот файл лежит вне папки public и по обычному адресу не открывается. Сервер вставляет его в страницу
 * только по скрытому адресу (ADMIN_PATH) и только если запрос пришёл с верным токеном (см. src/admin-gate.js).
 * Код витрины (public/index.html) выполняется раньше: отсюда доступны его state, msg(), byId(), persist() и другие.
 */

/* ---------- доступ ---------- */
// Токен и роль (admin | staff) передаёт страница входа (admin/gate.html). Они живут только в памяти этой вкладки:
// обновили или закрыли страницу — токен нужно ввести снова
const ACCESS = window.__access || { key: '', role: '' };
try { delete window.__access; } catch (e) { window.__access = null; }
const PANEL_API = location.pathname.replace(/\/+$/, '') + '/api';

// Любой запрос панели к серверу: токен доступа уходит в заголовке, никогда — в адресе
async function panelFetch(path, opts, timeoutMs) {
    const o = opts || {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs || 12000);
    try {
        const res = await fetch(PANEL_API + path, Object.assign({ signal: ctrl.signal, cache: 'no-store' }, o, { headers: Object.assign({ 'X-Access-Key': ACCESS.key }, o.headers) }));
        let data = null;
        try { data = await res.json(); } catch (e) {}
        return { ok: res.ok, status: res.status, data };
    } finally { clearTimeout(timer); }
}
// На неверный токен сервер отвечает 404 — так же, как на несуществующий адрес или заказ.
// Чтобы отличить одно от другого, проверяем токен отдельным запросом
async function tokenRejected(r, checkPath, token) {
    if (r.status !== 404) return false;
    const chk = await panelFetch(checkPath, { headers: { Authorization: 'Bearer ' + token } }, 8000);
    return chk.status === 404;
}

/* ---------- данные этого устройства: журнал и настройки панели ---------- */
const DEVICE_KEYS = ['admins', 'securityLogs', 'loginAttempts'];
function normalizeDevice(s) {
    DEVICE_KEYS.forEach(k => { if (s[k] === undefined && state && state[k] !== undefined) s[k] = state[k]; });
    if (!Array.isArray(s.admins)) s.admins = [];
    if (!Array.isArray(s.securityLogs)) s.securityLogs = [];
    if (!s.loginAttempts) s.loginAttempts = { count: 0, lockoutUntil: 0 };
    delete s.settings.apiSecret;
    delete s.settings.pins;
    return s;
}
(function loadDeviceData() {
    const saved = readJSON(STATE_VERSION_KEY, {});
    DEVICE_KEYS.forEach(k => { if (saved[k] !== undefined) state[k] = saved[k]; });
    normalizeDevice(state);
})();

function tgEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

/* ---------- состояние ---------- */
const DEFAULT_PINS = ['7777', '8888'];
let loggedInAdminRole = null;
let loggedInAdminName = '';
let loggedInAdminId = null;
let selectedAdminChatSessionId = null;
let adminChatFilter = 'all';

/* ---------- Telegram и журнал ---------- */
function sendTelegramMessage(text, force) {
    if (isPanel()) return; // в защищённом режиме уведомления шлёт только сервер, токена в браузере нет
    const s = state.settings || {};
    if (!force && s.tgAlerts !== true) return;
    if (!s.tgToken || !s.tgChatId) return;
    fetch('https://api.telegram.org/bot' + encodeURIComponent(s.tgToken) + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: s.tgChatId, text: text, parse_mode: 'HTML' })
    }).catch(err => console.log('TG send error:', err));
}

// Тексты уведомлений в Telegram, которые отправляет браузер администратора — на языке его интерфейса
const TG_T = {
    ka: { newOrder: 'ახალი შეკვეთა', total: 'ჯამი', cancelled: id => '❌ <b>შეკვეთა ' + id + ' გააუქმა მყიდველმა</b> (გადახდა არ ყოფილა)', urgent: id => '🔴 <b>სასწრაფო ჩატი #' + id + '</b>: მყიდველმა ცოცხალი ოპერატორი მოითხოვა!',
          important: '🔴 <b>მნიშვნელოვანი ჩატი</b> ', category: 'კატეგორია', login: '🟢 ადმინ-პანელში შესვლა: ', loginFail: n => '🔴 <b>ყურადღება!</b> ადმინ-პანელში შესვლა ვერ მოხერხდა. დარჩენილი მცდელობა: ' + n, review: '⭐ ახალი შეფასება (მოდერაციაზე): ' },
    en: { newOrder: 'New order', total: 'Total', cancelled: id => '❌ <b>Order ' + id + ' cancelled by the customer</b> (no payment was made)', urgent: id => '🔴 <b>URGENT CHAT #' + id + '</b>: the customer asked for a live operator!',
          important: '🔴 <b>IMPORTANT CHAT</b> ', category: 'Category', login: '🟢 Admin panel login: ', loginFail: n => '🔴 <b>WARNING!</b> Failed admin login. Attempts left: ' + n, review: '⭐ New review (awaiting moderation): ' },
    ru: { newOrder: 'Новый заказ', total: 'Итого', cancelled: id => '❌ <b>Заказ ' + id + ' отменён покупателем</b> (оплаты не было)', urgent: id => '🔴 <b>СРОЧНЫЙ ЧАТ #' + id + '</b>: Покупатель позвал живого оператора!',
          important: '🔴 <b>ВАЖНЫЙ ЧАТ</b> ', category: 'Категория', login: '🟢 Вход в админку: ', loginFail: n => '🔴 <b>ВНИМАНИЕ!</b> Неудачный вход в админку. Осталось попыток: ' + n, review: '⭐ Новый отзыв (на модерации): ' }
};
const tgT = () => TG_T[currentLang] || TG_T.ka;

function logSecurityEvent(type, details) {
    if (!state.securityLogs) state.securityLogs = [];
    state.securityLogs.unshift({ id: Date.now() + Math.random(), type, details, time: new Date().toLocaleString() });
    if (state.securityLogs.length > 200) state.securityLogs.length = 200;
    persist();
}

// Токен Telegram подставляется в поля только после ввода ADMIN_TOKEN
function fillTelegramFields() {
    const s = state.settings || {};
    const open = gateOpen();
    byId('settingTgToken').value = open ? (s.tgToken || '') : '';
    byId('settingTgChatId').value = open ? (s.tgChatId || '') : '';
    byId('toggleTgAlerts').checked = open && s.tgAlerts === true;
}

function liveUpdateTg() {
    if (!loggedInAdminRole || !gateOpen()) return;
    if (!state.settings) state.settings = {};
    state.settings.tgToken = byId('settingTgToken').value.trim();
    state.settings.tgChatId = byId('settingTgChatId').value.trim();
    state.settings.tgAlerts = byId('toggleTgAlerts').checked;
    persist();
}

function saveTelegramSettingsNow() {
    if (!requireAccess('notifTab')) return;
    liveUpdateTg();
    saveData(); // → база сервера (закрытые настройки), а не только память этого браузера
    alert(msg('tgSaved'));
}

function testTelegramNotification() {
    if (!requireAccess('notifTab')) return;
    const token = byId('settingTgToken').value.trim();
    const chatId = byId('settingTgChatId').value.trim();
    if (!token || !chatId) { alert(msg('tgNeedKeys')); return; }
    fetch('https://api.telegram.org/bot' + encodeURIComponent(token) + '/sendMessage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text: '🔔 <b>' + tgEsc(getLocalized(state.settings.siteName)) + ':</b> test OK', parse_mode: 'HTML' })
    }).then(res => alert(res.ok ? msg('tgTestOk') : msg('tgTestFail'))).catch(() => alert(msg('tgConnErr')));
}

function clearSecurityLogs() {
    if (!requireAccess('notifTab')) return;
    state.securityLogs = [];
    persist();
    renderAdmin();
}

function toggleGatewayFields() {
    const gateway = byId('settingGateway').value;
    // Когда работает сервер магазина, ключи вводятся на сервере — старые поля для ключей не нужны
    byId('apiKeysContainer').style.display = (!serverCfg && gateway && gateway !== 'none') ? 'block' : 'none';
}
// Режим сервера: panel (ключи в панели, мастер-пароль при каждом действии) или env (прежний режим). null — ещё не выяснили
let panelInfo = null, panelModePromise = null, secretsView = null, pnResult = '', srvOrdersLoaded = false, ordersHideTimer = null, secretsHideTimer = null;
const isPanel = () => !!(panelInfo && panelInfo.mode === 'panel');
let srvToken = ''; // ADMIN_TOKEN — только в памяти этой вкладки, не в localStorage и не в sessionStorage
let srvVerified = false;
// Сотрудник (младший администратор): STAFF_TOKEN тоже только в памяти
let staffToken = '', staffOrders = [], staffLoading = false, staffError = '', staffOnlyNew = true;

/* ---------- галереи и загрузка фото ---------- */
let currentModalImages = [];
let currentHeroBgs = [];

function handleMultipleUpload(inputEl, targetType) {
    const files = Array.from(inputEl.files);
    if (!files.length) return;
    const MAX_SIZE = targetType === 'hero' ? 1400 : 800;
    files.forEach(file => {
        const reader = new FileReader();
        reader.onload = function (e) {
            const img = new Image();
            img.onload = function () {
                const canvas = document.createElement('canvas');
                let w = img.width, h = img.height;
                if (w > h) { if (w > MAX_SIZE) { h *= MAX_SIZE / w; w = MAX_SIZE; } }
                else { if (h > MAX_SIZE) { w *= MAX_SIZE / h; h = MAX_SIZE; } }
                canvas.width = Math.round(w); canvas.height = Math.round(h);
                canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
                if (targetType === 'product') { currentModalImages.push(dataUrl); renderGalleryGrid('product'); }
                else { currentHeroBgs.push(dataUrl); renderGalleryGrid('hero'); }
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
    inputEl.value = '';
}

function addUrlToGallery(targetType, inputId) {
    const input = byId(inputId);
    const url = input.value.trim();
    if (!/^https?:\/\//i.test(url)) return;
    if (targetType === 'product') { currentModalImages.push(url); renderGalleryGrid('product'); }
    else { currentHeroBgs.push(url); renderGalleryGrid('hero'); }
    input.value = '';
}

function removeGalleryImage(targetType, index) {
    if (targetType === 'product') { currentModalImages.splice(index, 1); renderGalleryGrid('product'); }
    else { currentHeroBgs.splice(index, 1); renderGalleryGrid('hero'); }
}

let currentSiteLogo = '';

function renderAdminLogoPreview() {
    const box = byId('adminLogoPreviewBox');
    if (!box) return;
    if (currentSiteLogo && /^data:image\//i.test(currentSiteLogo)) {
        box.innerHTML = '<img src="' + esc(currentSiteLogo) + '" style="width:100%; height:100%; object-fit:contain;" alt="Logo">';
    } else {
        box.textContent = '🛍️';
    }
}

function handleLogoUpload(inputEl) {
    if (!requireAccess('settingsTab')) return;
    const file = inputEl.files && inputEl.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function (e) {
        const img = new Image();
        img.onload = function () {
            const MAX_LOGO = 256;
            const canvas = document.createElement('canvas');
            let w = img.width, h = img.height;
            if (w > h) { if (w > MAX_LOGO) { h *= MAX_LOGO / w; w = MAX_LOGO; } }
            else { if (h > MAX_LOGO) { w *= MAX_LOGO / h; h = MAX_LOGO; } }
            canvas.width = Math.max(1, Math.round(w));
            canvas.height = Math.max(1, Math.round(h));
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            currentSiteLogo = canvas.toDataURL('image/png');
            state.settings.logo = currentSiteLogo;
            renderAdminLogoPreview();
            saveData();
            toast(msg('saved'));
        };
        img.src = e.target.result;
    };
    reader.readAsDataURL(file);
    inputEl.value = '';
}

function resetSiteLogo() {
    if (!requireAccess('settingsTab')) return;
    currentSiteLogo = '';
    state.settings.logo = '';
    renderAdminLogoPreview();
    saveData();
    toast(msg('saved'));
}

function renderGalleryGrid(targetType) {
    const arr = targetType === 'product' ? currentModalImages : currentHeroBgs;
    const grid = byId(targetType === 'product' ? 'prodGalleryGrid' : 'heroGalleryGrid');
    if (!grid) return;
    if (!arr.length) {
        grid.innerHTML = '<div style="grid-column:1/-1; text-align:center; color:var(--text-light); font-size:0.85rem; padding:0.75rem;">' + esc(msg('noPhoto')) + '</div>';
        return;
    }
    grid.innerHTML = arr.map((src, idx) => `
        <div class="gallery-item">
            <img src="${esc(safeImg(src))}" alt="">
            <span class="gallery-badge">${idx + 1}</span>
            <button type="button" class="gallery-remove" onclick="removeGalleryImage('${targetType}', ${idx})">✕</button>
        </div>`).join('');
}
const LEGACY_CAT = { 'Доставка': 'delivery', 'Оплата': 'payment', 'Проблема/Претензия': 'problem', 'Общий вопрос': 'general' };
function catLabel(c) { const code = LEGACY_CAT[c] || c; return MSG.ru['cat_' + code] ? msg('cat_' + code) : c; }

function setAdminChatFilter(filter, btn) {
    adminChatFilter = ['all', 'high', 'normal'].includes(filter) ? filter : 'all';
    document.querySelectorAll('.chat-filter-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    renderAdminChats();
}

function selectAdminChatSession(sessionId) {
    selectedAdminChatSessionId = sessionId;
    const sess = (state.chatSessions || []).find(s => s.id === sessionId);
    if (sess && sess.unreadForAdmin) {
        sess.unreadForAdmin = false;
        saveData();
    } else {
        renderAdminChats();
    }
}

function toggleSelectedChatPriority() {
    if (!requireAccess('adminChatTab') || !selectedAdminChatSessionId) return;
    const sess = (state.chatSessions || []).find(s => s.id === selectedAdminChatSessionId);
    if (!sess) return;
    sess.priority = sess.priority === 'high' ? 'normal' : 'high';
    logSecurityEvent('CHAT_PRIORITY', 'Чат #' + shortSessionCode(sess.id) + ' -> ' + sess.priority + ' (' + loggedInAdminName + ')');
    saveData();
}

function deleteSelectedChatSession() {
    if (!requireAccess('adminChatTab') || !selectedAdminChatSessionId) return;
    const sess = (state.chatSessions || []).find(s => s.id === selectedAdminChatSessionId);
    if (!sess) return;
    if (!confirm(msg('chatConfirmDelete'))) return;
    state.chatSessions = (state.chatSessions || []).filter(s => s.id !== selectedAdminChatSessionId);
    logSecurityEvent('CHAT_DELETE', 'Удалён чат #' + shortSessionCode(sess.id) + ' (' + loggedInAdminName + ')');
    selectedAdminChatSessionId = null;
    saveData();
    toast(msg('chatDeleted'));
}

function sendAdminMessage() {
    const input = byId('adminChatInput');
    const text = input.value.trim();
    if (!text || !requireAccess('adminChatTab') || !selectedAdminChatSessionId) return;
    const sess = (state.chatSessions || []).find(s => s.id === selectedAdminChatSessionId);
    if (!sess) return;
    const now = Date.now();
    const roleTag = loggedInAdminRole === 'super' ? msg('roleSuper') : (loggedInAdminRole === 'senior' ? msg('roleSenior') : msg('roleJunior'));
    const operatorLabel = (loggedInAdminName || msg('chatOperatorPrefix')) + ' (' + roleTag + ')';
    sess.lastActivityAt = now;
    sess.unreadForAdmin = false;
    sess.messages.push({
        id: now,
        sender: 'admin',
        senderName: operatorLabel,
        text,
        time: new Date(now).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        ts: now
    });
    if (sess.messages.length > 200) sess.messages.splice(0, sess.messages.length - 200);
    input.value = '';
    saveData();
}

/* ---------- публикация изменений в центральную базу ---------- */
// Разница между тем, что сейчас на экране, и последним содержимым с сервера — только изменённые товары/отзывы/поля
function diffContent(base, cur) {
    const ops = {};
    const byKey = arr => new Map((arr || []).map(x => [String(x.id), x]));
    ['products', 'reviews'].forEach(sec => {
        const b = byKey(base[sec]), c = byKey(cur[sec]);
        const create = [], upsert = [], del = [];
        c.forEach((item, id) => { const bi = b.get(id); if (!bi) create.push(item); else if (JSON.stringify(bi) !== JSON.stringify(item)) upsert.push(item); });
        b.forEach((item, id) => { if (!c.has(id)) del.push(item.id); });
        if (create.length || upsert.length || del.length) ops[sec] = { create, upsert, delete: del };
    });
    const set = {};
    PUBLIC_SETTING_KEYS.forEach(k => { if (JSON.stringify(base.settings[k]) !== JSON.stringify(cur.settings[k])) set[k] = cur.settings[k] === undefined ? null : cur.settings[k]; });
    if (Object.keys(set).length) ops.settings = { set };
    const st = {};
    ['title', 'subtitle', 'bgs'].forEach(k => { if (JSON.stringify((base.story || {})[k]) !== JSON.stringify((cur.story || {})[k])) st[k] = cur.story[k]; });
    if (Object.keys(st).length) ops.story = { set: st };
    return ops;
}
function revertToServer() {
    if (!serverContent) return;
    applyServerContent(cloneJ(serverContent));
    persist(); renderPublic();
    if (loggedInAdminRole) { renderAdmin(); fillAdminForms(); }
}
// Окно ввода токена (ADMIN_TOKEN или STAFF_TOKEN). Значение живёт только в памяти этой вкладки
function askSecretDialog(title, hint, placeholder) {
    return new Promise(resolve => {
        const ov = document.createElement('div');
        ov.className = 'pn-overlay';
        ov.innerHTML = '<div class="pn-dialog" role="dialog" aria-modal="true"><h4>🔐 ' + esc(title) + '</h4><p class="srv-note">' + esc(hint) + '</p>' +
            '<input type="password" autocomplete="off" spellcheck="false" placeholder="' + esc(placeholder) + '">' +
            '<div class="pn-actions"><button type="button" class="btn btn-outline btn-sm" data-x="cancel">' + esc(msg('pnCancel')) + '</button><button type="button" class="btn btn-sm" data-x="ok">' + esc(msg('pnOk')) + '</button></div></div>';
        document.body.appendChild(ov);
        const inp = ov.querySelector('input');
        inp.focus();
        const done = v => { inp.value = ''; ov.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
        const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); done(null); } else if (e.key === 'Enter' && e.target === inp && inp.value.trim()) { e.preventDefault(); done(inp.value.trim()); } };
        ov.addEventListener('click', e => {
            const x = e.target.getAttribute && e.target.getAttribute('data-x');
            if (x === 'ok' && inp.value.trim()) done(inp.value.trim()); else if (x === 'cancel' || e.target === ov) done(null);
        });
        document.addEventListener('keydown', onKey, true);
    });
}
async function sendOps(ops) {
    const staffSectionsOnly = Object.keys(ops).every(k => k === 'products' || k === 'reviews');
    const body = { ops, by: loggedInAdminName || '' };
    if (isMainAdmin()) {
        // главный/старший: тот же ADMIN_TOKEN, что открывает защищённые вкладки (один ввод на сессию)
        if (!isPanel() && !(srvToken && srvVerified)) {
            const t = await askSecretDialog(msg('pubAdminTitle'), msg('pubAdminHint'), 'ADMIN_TOKEN');
            if (!t) return null;
            await srvConnect(t);
            if (!(srvToken && srvVerified)) return null;
        }
        return withMaster(() => srvAdmin('POST', '/state/ops', body));
    }
    if (!staffSectionsOnly) return { ok: false, status: 403, data: { error: 'section_forbidden' } };
    if (!staffToken) {
        const t = await askSecretDialog(msg('pubStaffTitle'), msg('pubStaffHint'), 'STAFF_TOKEN');
        if (!t) return null;
        staffToken = t; staffError = '';
        await refreshStaffOrders();
        if (!staffToken) { alert(staffError || msg('staffBad')); return null; }
    }
    const r = await staffFetch('POST', '/state/ops', body);
    if (r.status === 401) { staffToken = ''; renderStaffOrders(); }
    return r;
}
async function publishContent() {
    if (!SERVER_MODE || !serverContent) return;
    const ops = diffContent(serverContent, extractContent(state));
    if (!Object.keys(ops).length) return;
    // посетитель не может менять общий каталог — локальные правки (например, из консоли) откатываются
    if (!loggedInAdminRole) { revertToServer(); return; }
    let r = null;
    try { r = await sendOps(ops); } catch (e) { r = { ok: false, status: 0 }; }
    if (r && r.ok && r.data && r.data.content) {
        applyServerContent(r.data.content, r.data.v);
        persist(); renderPublic(); renderAdmin();
        // Проверка: перечитываем версию из базы мимо любых кэшей — изменение действительно записано
        let v = null;
        try { const chk = await srvFetch('/api/v1/state/version', null, 8000); if (chk.ok && chk.data) v = chk.data.v; } catch (e) {}
        toast(v !== null && v >= r.data.v ? msg('pubSavedV', { v }) : msg('pubSaved'));
        return;
    }
    const code = r && r.data && r.data.error;
    const reason = !r ? msg('pubCancelled') : r.status === 0 ? msg('pubOffline') : (code === 'section_forbidden' || r.status === 403) ? msg('pubForbidden')
        : r.status === 401 ? msg('srvBadToken') : srvErrText(r.data);
    revertToServer();
    alert(msg('pubFailed') + '\n' + reason);
}
/* ---------- закрытые настройки в базе сервера: администраторы, Telegram, IBAN, ключ API ---------- */
const PRIVATE_KEYS = ['tgToken', 'tgChatId', 'tgAlerts', 'adminCard', 'apiKey'];
const ADMIN_PERMS = ['canManageAdmins', 'canEditProducts', 'canManageReviews', 'canManageSettings'];
let serverPrivate = null, privateLoading = null, pendingPrivate = null, privateRevert = null, privateMigrateDeclined = false;
function extractPrivate(st) {
    const s = st.settings || {};
    return cloneJ({
        admins: (st.admins || []).map(a => { const o = { id: a.id, name: a.name || '', email: String(a.email || '').toLowerCase(), role: a.role || 'junior', pin: a.pin ? String(a.pin) : '' }; ADMIN_PERMS.forEach(k => { o[k] = !!a[k]; }); return o; }),
        settings: { tgToken: s.tgToken || '', tgChatId: s.tgChatId || '', tgAlerts: s.tgAlerts === true, adminCard: s.adminCard || '', apiKey: s.apiKey || '' }
    });
}
let privateBaseline = extractPrivate(state);
function diffPrivate(base, cur) {
    const ops = {};
    const b = new Map(base.admins.map(a => [a.id, a])), c = new Map(cur.admins.map(a => [a.id, a]));
    const upsert = [], del = [];
    const noPin = a => JSON.stringify(Object.assign({}, a, { pin: '' }));
    c.forEach((a, id) => {
        const ba = b.get(id);
        const pinChanged = !!a.pin && (!ba || a.pin !== ba.pin);
        if (!ba || noPin(ba) !== noPin(a) || pinChanged) upsert.push(pinChanged ? a : Object.assign({}, a, { pin: '' }));
    });
    b.forEach((a, id) => { if (!c.has(id)) del.push(id); });
    if (upsert.length || del.length) ops.admins = { upsert, delete: del };
    const set = {};
    PRIVATE_KEYS.forEach(k => { if (JSON.stringify(base.settings[k]) !== JSON.stringify(cur.settings[k])) set[k] = cur.settings[k]; });
    if (Object.keys(set).length) ops.settings = { set };
    return ops;
}
function applyPrivateOpsLocal(ops) {
    if (ops.admins) {
        const del = new Set(ops.admins.delete || []);
        state.admins = (state.admins || []).filter(a => !del.has(a.id));
        (ops.admins.upsert || []).forEach(u => {
            const i = state.admins.findIndex(a => a.id === u.id);
            const o = Object.assign({}, u);
            if (i >= 0) { if (!o.pin) o.pin = state.admins[i].pin; state.admins[i] = o; } else state.admins.push(o);
        });
    }
    if (ops.settings && ops.settings.set) Object.assign(state.settings, ops.settings.set);
}
// Изменения, сделанные кнопкой «Сохранить», копятся в очереди до подтверждения сервером
function capturePrivateChanges() {
    if (!SERVER_MODE) return;
    const cur = extractPrivate(state);
    const ch = diffPrivate(privateBaseline, cur);
    if (!Object.keys(ch).length) return;
    if (!pendingPrivate) { pendingPrivate = { admins: { upsert: [], delete: [] }, settings: { set: {} } }; privateRevert = privateBaseline; }
    if (ch.admins) {
        ch.admins.delete.forEach(id => { pendingPrivate.admins.upsert = pendingPrivate.admins.upsert.filter(a => a.id !== id); if (!pendingPrivate.admins.delete.includes(id)) pendingPrivate.admins.delete.push(id); });
        ch.admins.upsert.forEach(a => {
            const i = pendingPrivate.admins.upsert.findIndex(x => x.id === a.id);
            if (i >= 0) { if (!a.pin) a.pin = pendingPrivate.admins.upsert[i].pin; pendingPrivate.admins.upsert[i] = a; } else pendingPrivate.admins.upsert.push(a);
        });
    }
    if (ch.settings) Object.assign(pendingPrivate.settings.set, ch.settings.set);
    privateBaseline = cur;
}
function applyServerPrivate(view) {
    serverPrivate = view;
    state.admins = (view.admins || []).map(a => { const o = { id: a.id, name: a.name, email: a.email, role: a.role, pin: '' }; ADMIN_PERMS.forEach(k => { o[k] = !!a[k]; }); return o; });
    state.settings = Object.assign({}, state.settings, view.settings || {});
    if (pendingPrivate) applyPrivateOpsLocal(pendingPrivate); // несохранённые правки остаются на экране до ответа сервера
    persist();
    privateBaseline = extractPrivate(state);
}
function refreshPrivateUi() {
    renderAdmin(); fillTelegramFields();
    const ac = byId('settingAdminCard');
    if (ac && document.activeElement !== ac) ac.value = (state.settings && state.settings.adminCard) || '';
}
// Загрузка из базы; при первом запуске — перенос администраторов (с PIN) и настроек из этого браузера на сервер
function loadPrivate() {
    if (!SERVER_MODE || !isMainAdmin() || !gateOpen() || (!isPanel() && !srvToken)) return Promise.resolve(null);
    if (privateLoading) return privateLoading;
    privateLoading = (async () => {
        try {
            const r = await withMaster(() => srvAdmin('GET', '/private'));
            if (!r || !r.ok || !r.data) return null;
            let view = r.data;
            const ownLocal = b => b.admins.some(a => a.pin && !DEFAULT_PINS.includes(String(a.pin)));
            if (!view.admins.length || (view.seeded && ownLocal(privateRevert || privateBaseline) && !privateMigrateDeclined)) {
                const base = privateRevert || privateBaseline;
                if (!base.admins.some(a => a.pin) || privateMigrateDeclined) { if (view.admins.length) { applyServerPrivate(view); return view; } return null; }
                // Однократный перенос: показываем, кто именно будет перенесён — вдруг настоящие администраторы на другом устройстве
                if (!confirm(msg('privMigrateConfirm', { list: base.admins.map(a => '• ' + a.name + ' (' + a.role + ')').join('\n') }))) { privateMigrateDeclined = true; if (view.admins.length) { applyServerPrivate(view); return view; } return null; }
                const m = await withMaster(() => srvAdmin('POST', '/private/migrate', base));
                if (!m || !m.ok || !m.data) return null;
                view = m.data;
                logSecurityEvent('PRIVATE_MIGRATE', 'Администраторы и настройки перенесены в базу сервера');
                toast(msg('privMigrated'));
            }
            applyServerPrivate(view);
            return view;
        } catch (e) { return null; } finally { setTimeout(() => { privateLoading = null; }, 0); }
    })();
    return privateLoading;
}
function revertPrivate() {
    pendingPrivate = null;
    if (serverPrivate) applyServerPrivate(serverPrivate);
    else if (privateRevert) {
        const rb = privateRevert;
        state.admins = cloneJ(rb.admins);
        Object.assign(state.settings, rb.settings);
        privateBaseline = rb; persist();
    }
    privateRevert = null;
    refreshPrivateUi();
}
async function publishPrivate() {
    if (!pendingPrivate) return;
    if (!loggedInAdminRole || !isMainAdmin()) { revertPrivate(); return; }
    if (!isPanel() && !(srvToken && srvVerified)) {
        const t = await askSecretDialog(msg('pubAdminTitle'), msg('pubAdminHint'), 'ADMIN_TOKEN');
        if (t) await srvConnect(t);
        if (!(srvToken && srvVerified)) { revertPrivate(); alert(msg('pubFailed') + '\n' + msg('pubCancelled')); return; }
    }
    await loadPrivate();
    if (!serverPrivate) { revertPrivate(); alert(msg('pubFailed') + '\n' + msg('serverErr')); return; }
    const ops = cloneJ(pendingPrivate);
    if (!ops.admins.upsert.length && !ops.admins.delete.length) delete ops.admins;
    if (!Object.keys(ops.settings.set).length) delete ops.settings;
    let r = null;
    try { r = await withMaster(() => srvAdmin('POST', '/private/ops', { ops })); } catch (e) { r = { ok: false, status: 0 }; }
    if (r && r.ok && r.data) {
        pendingPrivate = null; privateRevert = null;
        applyServerPrivate(r.data);
        refreshPrivateUi();
        toast(msg('privSaved', { v: r.data.v }));
        return;
    }
    const code = r && r.data && r.data.error;
    const reason = { pin_taken: msg('pinTaken'), last_super: msg('lastAdmin'), email_taken: msg('privEmailTaken'), bad_pin: msg('badPin'), pin_required: msg('badPin'), private_conflict: msg('privConflict') }[code]
        || (!r ? msg('pubCancelled') : r.status === 0 ? msg('pubOffline') : srvErrText(r.data));
    revertPrivate();
    alert(msg('pubFailed') + '\n' + reason);
}

// Публикации выполняются строго по очереди: каждая считает разницу от свежего содержимого сервера
let publishChain = Promise.resolve();
function queuePublish() {
    if (!SERVER_MODE) return;
    capturePrivateChanges(); // закрытые настройки фиксируем сразу — до любых обновлений с сервера
    publishChain = publishChain.then(publishContent).then(publishPrivate).catch(e => console.error('publish', e));
}
let adminOrdersTimer = null;
function adminOrdersSoon() {
    clearTimeout(adminOrdersTimer);
    adminOrdersTimer = setTimeout(() => {
        const busy = el => document.activeElement && document.activeElement.closest && document.activeElement.closest(el) && /input|select|textarea/i.test(document.activeElement.tagName);
        const ordTab = byId('ordersAdminTab');
        if (!isPanel() && srvToken && gateOpen() && ordTab && ordTab.classList.contains('active') && !busy('#ordersAdminBody')) {
            srvAdmin('GET', '/orders').then(r => { if (r.ok && Array.isArray(r.data)) { srvOrders = r.data; renderOrdersAdmin(); } }).catch(() => {});
        }
        const stTab = byId('staffOrdersTab');
        if (staffToken && stTab && stTab.classList.contains('active') && !busy('#staffOrdersBody')) refreshStaffOrders();
    }, 300);
}

/* ---------- роли ---------- */
const ALL_TABS = ['productsTab', 'rolesTab', 'storyTab', 'deliveryTab', 'settingsTab', 'notifTab', 'apiTab', 'ordersAdminTab', 'staffOrdersTab', 'adminReviewsTab', 'adminChatTab', 'exportTab'];
// staffOrdersTab — облегчённый список заказов для уведомления клиентов (младшие администраторы, STAFF_TOKEN)
const ROLE_TABS = {
    super: ALL_TABS.filter(t => t !== 'staffOrdersTab'),
    senior: ALL_TABS.filter(t => t !== 'rolesTab' && t !== 'staffOrdersTab'),
    junior: ['productsTab', 'staffOrdersTab', 'adminReviewsTab', 'adminChatTab']
};
// Вкладки, которые открываются только после проверки ADMIN_TOKEN сервером (один ввод — все четыре)
const PROTECTED_TABS = ['apiTab', 'ordersAdminTab', 'rolesTab', 'notifTab'];
const TAB_BTN = { productsTab: 'tabProd', rolesTab: 'tabRoles', storyTab: 'tabStory', deliveryTab: 'tabDeliveryAdmin', settingsTab: 'tabSettings', notifTab: 'tabNotif', apiTab: 'tabApi', ordersAdminTab: 'tabOrdersAdmin', adminReviewsTab: 'tabReviews', adminChatTab: 'tabChat', exportTab: 'tabExport', staffOrdersTab: 'tabStaffOrders' };

function can(tabId) { return !!loggedInAdminRole && (ROLE_TABS[loggedInAdminRole] || []).includes(tabId); }
function requireAccess(tabId) {
    if (!can(tabId)) { alert(msg('noRights')); return false; }
    if (PROTECTED_TABS.includes(tabId) && !gateOpen()) { alert(msg('gateNeedToken')); return false; }
    return true;
}

function applyRoleUI() {
    ALL_TABS.forEach(t => { byId(TAB_BTN[t]).style.display = can(t) ? '' : 'none'; });
    byId('superAdminOnlyControls').style.display = loggedInAdminRole === 'super' ? 'block' : 'none';
    applyGates();
}

function switchAdminTab(tabId, btn) {
    if (!can(tabId)) return;
    // Защищённый режим: уходя с вкладки «Оплата и API», закрываем форму ключей и статус банков — при возврате снова нужен мастер-пароль
    if (isPanel() && tabId !== 'apiTab' && (secretsView || srvPayments)) closeSecretsView();
    document.querySelectorAll('.admin-section').forEach(sec => sec.classList.remove('active'));
    document.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
    byId(tabId).classList.add('active');
    if (btn) btn.classList.add('active');
    if (tabId === 'adminChatTab') {
        hydrateFromCloud();
        renderAdminChats();
    }
    if (tabId === 'ordersAdminTab') { renderServerBoxes(); refreshAdminOrders(); }
    if (tabId === 'apiTab') { renderGatewayPanel(); loadBankTransfer(); }
    if (tabId === 'notifTab') { ensurePanelMode(); applyTelegramPanelMode(); }
    if (tabId === 'rolesTab') renderAdminsList();
    if (tabId === 'staffOrdersTab') { if (staffToken) refreshStaffOrders(); else renderStaffOrders(); }
    if (PROTECTED_TABS.includes(tabId)) applyGates();
}

/* ---------- авторизация ---------- */
let lockTimer = null;
function updateLockoutUI() {
    const m = byId('lockoutTimerMsg');
    if (!m) return;
    const until = (state.loginAttempts && state.loginAttempts.lockoutUntil) || 0;
    const rem = until - Date.now();
    if (rem > 0) {
        const total = Math.ceil(rem / 1000);
        m.style.display = 'block';
        m.textContent = msg('loginLocked', { t: String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0') });
        if (!lockTimer) lockTimer = setInterval(updateLockoutUI, 1000);
    } else {
        m.style.display = 'none';
        if (lockTimer) { clearInterval(lockTimer); lockTimer = null; }
        if (until) { state.loginAttempts = { count: 0, lockoutUntil: 0 }; persist(); }
    }
}

function adminLoginSuccess(admin, defaultPin) {
    state.loginAttempts = { count: 0, lockoutUntil: 0 };
    loggedInAdminRole = ['super', 'senior', 'junior'].includes(admin.role) ? admin.role : 'junior';
    loggedInAdminName = admin.name;
    loggedInAdminId = admin.id;
    logSecurityEvent('LOGIN_SUCCESS', 'Вход администратора: ' + admin.name + ' (' + loggedInAdminRole + ')');
    sendTelegramMessage(tgT().login + tgEsc(admin.name) + ' (' + loggedInAdminRole + ')');
    byId('adminLoginBox').style.display = 'none';
    byId('adminDashboard').style.display = 'block';
    applyRoleUI();
    renderAdmin();
    fillAdminForms();
    switchAdminTab('productsTab', byId('tabProd'));
    hydrateFromCloud();
    useAccessKey();
    if (defaultPin) alert(msg('defaultPinWarn'));
}
function adminLoginFail(entered) {
    state.loginAttempts.count = (state.loginAttempts.count || 0) + 1;
    const left = Math.max(0, 3 - state.loginAttempts.count);
    logSecurityEvent('LOGIN_FAIL', 'Неудачный вход (длина ввода: ' + entered.length + '). Осталось попыток: ' + left);
    sendTelegramMessage(tgT().loginFail(left));
    if (state.loginAttempts.count >= 3) {
        state.loginAttempts.lockoutUntil = Date.now() + 10 * 60 * 1000;
        persist(); updateLockoutUI();
        alert(msg('lockedNow'));
    } else {
        persist();
        alert(msg('loginBad', { n: left }));
    }
}
// Токен, с которым открыта эта страница, уже проверен сервером — второй раз его вводить не нужно.
// Права прежние: ADMIN_TOKEN действует только для главного и старшего администратора, STAFF_TOKEN — только для вкладки сотрудника
async function useAccessKey() {
    if (ACCESS.role === 'staff') { if (can('staffOrdersTab') && !staffToken) staffToken = ACCESS.key; return; }
    ensurePanelMode();
    await panelModePromise;
    if (panelInfo && !isPanel() && isMainAdmin() && !srvToken) await srvConnect(ACCESS.key);
}
async function checkAdminAuth() {
    updateLockoutUI();
    if (state.loginAttempts.lockoutUntil > Date.now()) return;
    const input = byId('adminAuthInput');
    const raw = input.value.trim();
    const entered = raw.toLowerCase();
    input.value = '';
    // Администраторы хранятся в базе сервера: PIN проверяет сервер, вход работает с любого устройства
    if (SERVER_MODE && serverBase() && entered) {
        let r = null;
        try { r = await panelFetch('/pin-login', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ login: raw }) }, 10000); } catch (e) { r = null; }
        if (r && r.ok && r.data && r.data.admin) { adminLoginSuccess(r.data.admin, !!r.data.admin.pinDefault); return; }
        if (r && r.status === 401) { adminLoginFail(entered); return; }
        if (r && r.status === 429) { alert(msg('lockedNow')); return; }
        // сервер недоступен: проверка по данным этого устройства, как раньше (данные магазина без сервера всё равно не откроются)
    }
    // PIN-коды больше не лежат открытым текстом в коде страницы. С сервером их проверяет только сервер;
    // без сервера (статичный сайт) стартовые администраторы входят по PIN по умолчанию, как раньше
    const pinOf = a => (a.pin ? String(a.pin) : (!SERVER_MODE && (a.id === 1 || a.id === 2) ? DEFAULT_PINS[a.id - 1] : ''));
    const emailLoginOk = a => a.email && a.email.toLowerCase() === entered && !/@example\.(com|org|net)$/.test(a.email.toLowerCase());
    const admin = entered ? state.admins.find(a => (pinOf(a) && pinOf(a).toLowerCase() === entered) || emailLoginOk(a)) : null;
    if (admin) adminLoginSuccess(admin, !!(pinOf(admin) && DEFAULT_PINS.includes(pinOf(admin))));
    else adminLoginFail(entered);
}

function logoutAdmin() {
    logSecurityEvent('LOGOUT', 'Выход администратора: ' + loggedInAdminName);
    loggedInAdminRole = null; loggedInAdminName = ''; loggedInAdminId = null; selectedAdminChatSessionId = null;
    // Полный сброс защищённой сессии: ADMIN_TOKEN и STAFF_TOKEN забываются, данные защищённых вкладок убираются со страницы
    srvSetToken(''); srvVerified = false; srvPayments = null; srvOrders = []; srvOrdersLoaded = false;
    staffToken = ''; staffOrders = []; staffError = '';
    applyGates(); fillTelegramFields(); renderOrdersAdmin(); renderStaffOrders(); renderAdminsList(); btClear(); byId('btStatus').textContent = '';
    location.reload(); // страница с панелью закрывается полностью: для нового входа снова нужен токен
}

/* ---------- администраторы ---------- */
function addNewAdmin() {
    if (loggedInAdminRole !== 'super') { alert(msg('noRights')); return; }
    if (!gateOpen()) { alert(msg('gateNeedToken')); return; }
    const name = byId('newAdminName').value.trim();
    const email = byId('newAdminEmail').value.trim().toLowerCase();
    const pin = byId('newAdminPin').value.trim();
    const role = byId('newAdminRole').value;
    if (!name || !pin) { alert(msg('fillNamePin')); return; }
    if (!/^\d{4,6}$/.test(pin)) { alert(msg('badPin')); return; }
    const finalEmail = email || (name.toLowerCase().replace(/\s+/g, '') + '@example.com');
    if (state.admins.some(a => String(a.pin) === pin || (a.email || '').toLowerCase() === finalEmail)) { alert(msg('pinTaken')); return; }
    const newId = state.admins.reduce((m, a) => Math.max(m, a.id), 0) + 1;
    state.admins.push({ id: newId, name, email: finalEmail, pin, role: role === 'senior' ? 'senior' : 'junior' });
    logSecurityEvent('ADMIN_ADD', 'Добавлен администратор: ' + name + ' (' + role + ')');
    saveData();
    ['newAdminName', 'newAdminEmail', 'newAdminPin'].forEach(id => { byId(id).value = ''; });
    alert(msg('adminAdded'));
}

function deleteAdmin(id) {
    if (loggedInAdminRole !== 'super') { alert(msg('noRights')); return; }
    if (!gateOpen()) { alert(msg('gateNeedToken')); return; }
    const a = state.admins.find(x => x.id === id);
    if (!a || a.role === 'super' || state.admins.length <= 1) { alert(msg('lastAdmin')); return; }
    if (confirm(msg('confirmDelAdmin'))) {
        state.admins = state.admins.filter(x => x.id !== id);
        logSecurityEvent('ADMIN_DELETE', 'Удалён администратор: ' + a.name);
        saveData();
    }
}

function changeAdminPin(id) {
    if (loggedInAdminRole !== 'super') { alert(msg('noRights')); return; }
    if (!gateOpen()) { alert(msg('gateNeedToken')); return; }
    const a = state.admins.find(x => x.id === id);
    if (!a) return;
    const pin = (prompt(msg('newPinPrompt')) || '').trim();
    if (!pin) return;
    if (!/^\d{4,6}$/.test(pin)) { alert(msg('badPin')); return; }
    if (state.admins.some(x => x.id !== id && String(x.pin) === pin)) { alert(msg('pinTaken')); return; }
    a.pin = pin;
    logSecurityEvent('ADMIN_PIN', 'Сменён PIN: ' + a.name);
    saveData();
    alert(msg('pinChanged'));
}

function renderAdminsList() {
    const c = byId('adminsListContainer');
    if (!c) return;
    if (!gateOpen()) { c.innerHTML = ''; return; } // PIN-коды не попадают на страницу до ввода ADMIN_TOKEN
    if (!state.admins.length) { c.innerHTML = '<p style="color:var(--text-light); text-align:center; padding:1rem;">' + esc(msg('noAdmins')) + '</p>'; return; }
    const roleLabel = r => r === 'super' ? msg('roleSuper') : (r === 'senior' ? msg('roleSenior') : msg('roleJunior'));
    const roleColor = r => r === 'super' ? ['var(--blue-bg)', 'var(--blue)'] : (r === 'senior' ? ['var(--green-bg)', 'var(--green)'] : ['var(--orange-bg)', 'var(--orange)']);
    const isSuper = loggedInAdminRole === 'super';
    c.innerHTML = state.admins.map(a => {
        const col = roleColor(a.role);
        return `
        <div class="admin-product-item">
            <div>
                <strong>${esc(a.name)}</strong> <span style="font-size:0.8rem; background:${col[0]}; color:${col[1]}; padding:2px 6px; border-radius:4px; font-weight:600;">${esc(roleLabel(a.role))}</span>
                <div style="font-size:0.85rem; color:var(--text-light); margin-top:2px;">✉️ ${esc(a.email || '—')}${isSuper ? ' | 🔑 PIN: <code>' + esc(a.pin || '••••') + '</code>' : ''}</div>
            </div>
            ${isSuper ? `<div style="display:flex; gap:0.5rem;"><button type="button" class="btn btn-outline btn-sm" onclick="changeAdminPin(${jsNum(a.id)})">${esc(msg('changePin'))}</button>${a.role !== 'super' ? `<button type="button" class="btn btn-outline btn-danger-text btn-sm" onclick="deleteAdmin(${jsNum(a.id)})">${esc(msg('del'))}</button>` : ''}</div>` : ''}
        </div>`;
    }).join('');
}

function fillAdminForms() {
    const s = state.settings;
    ['Ru', 'Ka', 'En'].forEach(L => { byId('settingSiteName' + L).value = s.siteName[L.toLowerCase()] || ''; });
    currentSiteLogo = s.logo || '';
    renderAdminLogoPreview();
    byId('settingPhone').value = s.phone || '';
    byId('settingEmail').value = s.email || '';
    byId('settingAdminCard').value = s.adminCard || '';
    fillTelegramFields();
    byId('toggleShowDelivery').checked = s.showDelivery !== false;
    [['editBannerDesc', 'bannerDesc'], ['editDelZone', 'delZone'], ['editDelPrice', 'delPrice']].forEach(([id, key]) => {
        byId(id).value = s[key][currentLang] || '';
        // подсказка, если для текущего языка текста нет: текст на другом языке (сначала грузинский, затем английский)
        byId(id).placeholder = ['ka', 'en', 'ru'].filter(l => l !== currentLang).map(l => s[key][l]).find(Boolean) || '';
    });
    byId('settingGateway').value = s.gateway || 'none';
    toggleGatewayFields();
    byId('settingApiKey').value = s.apiKey || '';
    byId('toggleShowPayCard').checked = s.showPayCard !== false;
    byId('toggleShowPayCourier').checked = s.showPayCourier !== false;
    byId('toggleShowPayCash').checked = s.showPayCash !== false;
    byId('editHeroTitle').value = state.story.title[currentLang] || '';
    byId('editHeroSubtitle').value = state.story.subtitle[currentLang] || '';
    currentHeroBgs = [...state.story.bgs];
    renderGalleryGrid('hero');
    byId('editLangNote').textContent = msg('editLangNote', { l: currentLang.toUpperCase() });
}

function renderAdmin() {
    renderAdminsList();
    byId('adminProductList').innerHTML = state.products.map(p => `
        <div class="admin-product-item">
            <div class="admin-product-info">
                <img src="${esc(safeImg(p.images[0]))}" class="admin-product-thumb" alt="">
                <div>
                    <strong>${esc(getLocalized(p.name))}</strong>${p.inStock === false ? '<span class="stock-tag">' + esc(msg('outOfStock')) + '</span>' : ''}${hasSizes(p) ? '<span class="size-tag">📏 ' + esc(p.sizes.length ? p.sizes.join(', ') : msg('sizesNone')) + '</span>' : ''}${p.gender ? '<span class="size-tag">' + esc(msg('gender_' + p.gender)) + '</span>' : ''}${hasVariants(p) ? '<span class="size-tag">🧴 ' + esc(p.variants.map(v => v.label + ' — ' + fmtPrice(v.price) + ' ₾' + (v.inStock ? '' : ' ✗')).join(' · ')) + '</span>' : ''}
                    <div style="font-size:0.85rem; color:var(--text-light);">${esc(p.price)} ₾ • ${esc(msg('photos'))}: ${p.images.length}</div>
                </div>
            </div>
            <div style="display:flex; gap:0.5rem;">
                <button type="button" class="btn btn-outline btn-sm" onclick="openProductModal(${jsNum(p.id)})">${esc(msg('edit'))}</button>
                <button type="button" class="btn btn-outline btn-danger-text btn-sm" onclick="deleteProduct(${jsNum(p.id)})">${esc(msg('del'))}</button>
            </div>
        </div>`).join('');

    const lc = byId('securityLogContainer');
    if (!state.securityLogs.length) {
        lc.innerHTML = '<div style="text-align:center; color:var(--text-light); padding:1rem; font-size:0.9rem;">' + esc(msg('logsEmpty')) + '</div>';
    } else {
        lc.innerHTML = state.securityLogs.map(log => {
            const color = /FAIL|DECLINED|ERROR/.test(log.type) ? 'var(--red)' : (/SUCCESS|ORDER/.test(log.type) ? 'var(--green)' : 'var(--primary)');
            return `<div class="log-item" style="border-left-color:${color};">
                <div><strong style="color:${color};">[${esc(log.type)}]</strong> <span>${esc(trLog(log.details))}</span></div>
                <div style="font-size:0.75rem; color:var(--text-light); white-space:nowrap;">${esc(log.time)}</div>
            </div>`;
        }).join('');
    }

    if (!gateOpen()) lc.innerHTML = ''; // журнал безопасности — только после ADMIN_TOKEN

    byId('adminReviewsList').innerHTML = state.reviews.map(r => `
        <div class="admin-product-item">
            <div><strong>${esc(r.author)}</strong> (${esc(r.rating)}⭐): ${esc(r.text)}</div>
            <div style="display:flex; gap:0.5rem;">
                <button type="button" class="btn btn-sm" style="background:${r.approved ? '#6e6e73' : 'var(--orange)'};" onclick="toggleReview(${jsNum(r.id)})">${esc(r.approved ? msg('hide') : msg('approve'))}</button>
                <button type="button" class="btn btn-outline btn-danger-text btn-sm" onclick="deleteReview(${jsNum(r.id)})">${esc(msg('del'))}</button>
            </div>
        </div>`).join('');
    renderAdminChats();
}

function renderAdminChats() {
    const listEl = byId('adminChatSessionsList');
    const msgEl = byId('adminChatMessages');
    const headerEl = byId('adminChatActiveHeader');
    const inputAreaEl = byId('adminChatInputArea');
    const countBadge = byId('chatSessionsCountBadge');
    if (!listEl || !msgEl) return;

    pruneExpiredChatSessions(state);
    const allSessions = Array.isArray(state.chatSessions) ? [...state.chatSessions] : [];
    allSessions.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority === 'high' ? -1 : 1;
        return (Number(b.lastActivityAt) || 0) - (Number(a.lastActivityAt) || 0);
    });

    if (countBadge) countBadge.textContent = String(allSessions.length);

    const filtered = allSessions.filter(s => {
        if (adminChatFilter === 'high') return s.priority === 'high';
        if (adminChatFilter === 'normal') return s.priority !== 'high';
        return true;
    });

    if (selectedAdminChatSessionId && !allSessions.some(s => s.id === selectedAdminChatSessionId)) {
        selectedAdminChatSessionId = null;
    }
    if (!selectedAdminChatSessionId && filtered.length) {
        selectedAdminChatSessionId = filtered[0].id;
        if (filtered[0].unreadForAdmin) {
            filtered[0].unreadForAdmin = false;
            persist();
            syncStateToCloud();
        }
    }

    if (!filtered.length) {
        listEl.innerHTML = `<div style="text-align:center; color:var(--text-light); padding:1.5rem 0.75rem; font-size:0.88rem;">${esc(msg('chatNoSessions'))}</div>`;
    } else {
        const now = Date.now();
        listEl.innerHTML = filtered.map(s => {
            const isActive = s.id === selectedAdminChatSessionId;
            const isHigh = s.priority === 'high';
            const title = (s.customerName ? s.customerName + ' ' : msg('chatGuestLabel') + ' ') + '#' + shortSessionCode(s.id);
            const lastMsg = s.messages[s.messages.length - 1];
            const preview = lastMsg ? lastMsg.text : '';
            const hrsLeft = Math.max(1, Math.ceil((CHAT_TTL_MS - (now - (Number(s.lastActivityAt) || now))) / 3600000));
            return `
            <div class="chat-session-card ${isActive ? 'active' : ''} ${isHigh ? 'is-important' : 'is-less-important'}" onclick="selectAdminChatSession(${jsArg(s.id)})">
                <div class="chat-session-top">
                    <span class="chat-session-name">${esc(title)}</span>
                    <span class="priority-badge ${isHigh ? 'priority-high' : 'priority-normal'}">${isHigh ? '🔴' : '🟡'}</span>
                </div>
                <div class="chat-session-preview">${esc(preview)}</div>
                <div class="chat-session-meta">
                    <span>⏳ ${esc(msg('chatTtlLeft', { h: hrsLeft }))}</span>
                    ${s.unreadForAdmin ? `<span style="background:var(--red); color:#fff; padding:1px 6px; border-radius:999px; font-weight:600;">${esc(msg('chatUnreadBadge'))}</span>` : `<span>${esc(lastMsg ? lastMsg.time : '')}</span>`}
                </div>
            </div>`;
        }).join('');
    }

    const activeSess = allSessions.find(s => s.id === selectedAdminChatSessionId);
    if (!activeSess) {
        if (headerEl) headerEl.style.display = 'none';
        if (inputAreaEl) inputAreaEl.style.display = 'none';
        msgEl.innerHTML = `<div style="margin:auto; text-align:center; color:var(--text-light); padding:2rem;">${esc(msg('chatSelectPrompt'))}</div>`;
        return;
    }

    if (headerEl) headerEl.style.display = 'flex';
    if (inputAreaEl) inputAreaEl.style.display = 'flex';
    const isHigh = activeSess.priority === 'high';
    const hrsLeft = Math.max(1, Math.ceil((CHAT_TTL_MS - (Date.now() - (Number(activeSess.lastActivityAt) || Date.now()))) / 3600000));
    byId('adminActiveSessionTitle').textContent = (activeSess.customerName ? activeSess.customerName + ' ' : msg('chatGuestLabel') + ' ') + '#' + shortSessionCode(activeSess.id);
    const activeBadge = byId('adminActiveSessionBadge');
    activeBadge.className = 'priority-badge ' + (isHigh ? 'priority-high' : 'priority-normal');
    activeBadge.textContent = isHigh ? msg('high') : msg('normal');
    byId('adminActiveSessionSub').textContent = 'ID: ' + activeSess.id + ' • ⏳ ' + msg('chatTtlLeft', { h: hrsLeft });

    const toggleBtn = byId('btnToggleSessionPriority');
    toggleBtn.className = 'btn-priority-toggle ' + (isHigh ? 'normal' : 'important');
    toggleBtn.textContent = isHigh ? msg('chatMakeNormal') : msg('chatMakeHigh');

    msgEl.innerHTML = activeSess.messages.map(m => {
        let badge = '';
        if (m.aiAnalysis) {
            const mHigh = m.aiAnalysis.priority === 'high';
            badge = `<div style="margin-bottom:0.25rem;"><span class="ai-badge">🤖 ${esc(msg('aiCat'))}: ${esc(catLabel(m.aiAnalysis.category))}</span> <span class="priority-badge ${mHigh ? 'priority-high' : 'priority-normal'}">${esc(mHigh ? msg('high') : msg('normal'))}</span></div>`;
        }
        const cls = m.sender === 'ai' ? 'ai' : (m.sender === 'admin' ? 'operator' : 'customer');
        const senderLabel = m.sender === 'ai'
            ? msg('aiLabel')
            : (m.sender === 'admin' ? (m.senderName || msg('chatOperatorPrefix')) : (m.senderName || msg('chatGuestLabel')));
        return `<div class="chat-msg ${cls}">${badge}<div class="chat-sender-tag"><span>${esc(senderLabel)}</span><span>${esc(m.time || '')}</span></div><div>${esc(m.text)}</div></div>`;
    }).join('');
    msgEl.scrollTop = msgEl.scrollHeight;
}

/* ---------- товары ---------- */
function openProductModal(id) {
    if (!requireAccess('productsTab')) return;
    byId('productModal').style.display = 'flex';
    byId('prodFileInput').value = '';
    byId('prodImageUrl').value = '';
    const p = id ? state.products.find(x => x.id === id) : null;
    byId('modalTitle').textContent = p ? '✏️ ' + msg('prodModalEdit') : '➕ ' + msg('prodModalNew');
    byId('editProductId').value = p ? p.id : '';
    ['Ru', 'Ka', 'En'].forEach(L => {
        byId('prodName' + L).value = p ? (p.name[L.toLowerCase()] || '') : '';
        byId('prodDesc' + L).value = p ? (p.desc[L.toLowerCase()] || '') : '';
    });
    byId('prodPrice').value = p ? p.price : '';
    byId('prodInStock').checked = p ? p.inStock !== false : true; // новый товар — «В наличии» по умолчанию
    currentModalImages = p ? [...p.images] : [];
    renderGalleryGrid('product');
    byId('prodGender').value = p && p.gender ? p.gender : '';
    modalVariants = p && hasVariants(p) ? p.variants.map(v => Object.assign({}, v)) : [];
    renderVariantRows();
}
function closeProductModal() { byId('productModal').style.display = 'none'; }

function readAdminSizes() { return { sizeType: 'none', sizes: [] }; }

// Варианты в окне товара: свой текст (например «50 მლ»), цена в ₾, «В наличии», «Удалить»
let modalVariants = [];
const newVariantId = () => 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
function syncVariantRows() {
    document.querySelectorAll('#prodVariantRows .variant-row').forEach((row, i) => {
        const v = modalVariants[i]; if (!v) return;
        v.label = row.querySelector('[data-f="label"]').value;
        v.price = row.querySelector('[data-f="price"]').value;
        v.inStock = row.querySelector('[data-f="stock"]').checked;
    });
}
function renderVariantRows() {
    byId('prodVariantRows').innerHTML = modalVariants.map((v, i) => `
        <div class="variant-row">
            <input type="text" data-f="label" maxlength="40" value="${esc(v.label)}" placeholder="${esc(msg('variantLabelPh'))}" aria-label="${esc(msg('variantLabelPh'))}">
            <input type="number" data-f="price" min="0" step="0.01" value="${esc(v.price)}" placeholder="₾" aria-label="${esc(msg('variantPricePh'))}">
            <label class="checkbox-group"><input type="checkbox" data-f="stock"${v.inStock !== false ? ' checked' : ''}> ${esc(msg('variantInStock'))}</label>
            <button type="button" class="btn btn-outline btn-danger-text btn-sm" onclick="removeVariantRow(${i})">${esc(msg('variantRemove'))}</button>
        </div>`).join('');
}
function addVariantRow() { syncVariantRows(); modalVariants.push({ id: newVariantId(), label: '', price: '', inStock: true }); renderVariantRows(); const rows = document.querySelectorAll('#prodVariantRows [data-f="label"]'); if (rows.length) rows[rows.length - 1].focus(); }
function removeVariantRow(i) { syncVariantRows(); modalVariants.splice(i, 1); renderVariantRows(); }
// null — есть незаполненная строка (сохранение остановится с подсказкой)
function readAdminVariants() {
    syncVariantRows();
    const rows = modalVariants.filter(v => String(v.label).trim() || String(v.price).trim());
    if (rows.some(v => !String(v.label).trim() || !(Number(v.price) > 0))) return null;
    return cleanClientVariants(rows.map(v => ({ id: v.id, label: v.label, price: Number(v.price), inStock: v.inStock !== false })));
}

function saveProduct() {
    if (!requireAccess('productsTab')) return;
    const name = {}, desc = {};
    ['Ru', 'Ka', 'En'].forEach(L => { name[L.toLowerCase()] = byId('prodName' + L).value.trim(); desc[L.toLowerCase()] = byId('prodDesc' + L).value.trim(); });
    const variants = readAdminVariants();
    if (variants === null) { alert(msg('variantInvalid')); return; }
    const gender = ['male', 'female', 'unisex'].includes(byId('prodGender').value) ? byId('prodGender').value : '';
    let price = parseFloat(byId('prodPrice').value);
    // у товара с вариантами основная цена необязательна: берётся минимальная цена варианта
    if (variants.length && !(price > 0)) price = Math.min(...variants.map(v => v.price));
    if (!Object.values(name).some(Boolean) || !isFinite(price) || price < 0) { alert(msg('fillNamePrice')); return; }
    const images = currentModalImages.length ? [...currentModalImages] : [FALLBACK_IMG];
    const inStock = byId('prodInStock').checked;
    const { sizeType, sizes } = readAdminSizes();
    if (sizeType !== 'none' && !sizes.length && !confirm(msg('sizesNoneConfirm'))) return;
    const id = byId('editProductId').value;
    if (id) {
        const p = state.products.find(x => x.id == id);
        if (p) { p.name = name; p.desc = desc; p.price = price; p.images = images; p.inStock = inStock; p.sizeType = sizeType; p.sizes = sizes; p.gender = gender; p.variants = variants; }
    } else {
        const newId = state.products.reduce((m, x) => Math.max(m, x.id), 0) + 1;
        state.products.push({ id: newId, name, price, desc, images, rating: 5, reviewsCount: 0, inStock, sizeType, sizes, gender, variants });
    }
    saveData(); closeProductModal();
}

function deleteProduct(id) {
    if (!requireAccess('productsTab')) return;
    if (confirm(msg('confirmDelProd'))) {
        state.products = state.products.filter(x => x.id !== id);
        cart = cart.filter(c => c.id !== id); persistCart();
        saveData();
    }
}

/* ---------- настройки ---------- */
function saveStory() {
    if (!requireAccess('storyTab')) return;
    state.story.title[currentLang] = byId('editHeroTitle').value.trim();
    state.story.subtitle[currentLang] = byId('editHeroSubtitle').value.trim();
    state.story.bgs = currentHeroBgs.length ? [...currentHeroBgs] : [FALLBACK_HERO];
    heroSlideIndex = 0;
    saveData(); fillAdminForms(); alert(msg('saved'));
}

function saveDeliveryInfo() {
    if (!requireAccess('deliveryTab')) return;
    const s = state.settings;
    s.showDelivery = byId('toggleShowDelivery').checked;
    s.bannerDesc[currentLang] = byId('editBannerDesc').value.trim();
    s.delZone[currentLang] = byId('editDelZone').value.trim();
    s.delPrice[currentLang] = byId('editDelPrice').value.trim();
    saveData(); fillAdminForms(); alert(msg('saved'));
}

function saveSettings() {
    if (!requireAccess('settingsTab')) return;
    const s = state.settings;
    const names = {};
    ['Ru', 'Ka', 'En'].forEach(L => { names[L.toLowerCase()] = byId('settingSiteName' + L).value.trim(); });
    const base = names.ka || names.en || names.ru || 'DEMO SAIT';
    LANGS.forEach(l => { if (!names[l]) names[l] = base; });
    s.siteName = names;
    s.logo = currentSiteLogo || '';
    s.phone = byId('settingPhone').value.trim();
    s.email = byId('settingEmail').value.trim();
    s.adminCard = byId('settingAdminCard').value.trim();
    saveData(); fillAdminForms(); alert(msg('saved'));
}

// Реквизиты для перевода: живут в базе сервера (GET/POST /bank-transfer), а не в браузере
let btLoaded = false;
function btFill(d) {
    byId('toggleShowPayTransfer').checked = !!d.enabled;
    byId('btIban').value = d.account || '';
    byId('btRecipient').value = d.recipient || '';
    byId('btBank').value = d.bankName || '';
    byId('btCard').value = (d.cardNumber || '').replace(/(\d{4})(?=\d)/g, '$1 ');
    byId('btNote').value = d.note || '';
    let note = d.updatedAt ? msg('btLoaded') + ' · ' + msg('btUpdated') + ' ' + fmtDate(d.updatedAt) : '';
    // перенос: если на сервере ещё пусто, подставим IBAN из вкладки «Настройки»
    if (!d.account && !d.cardNumber && state.settings && state.settings.adminCard && state.settings.adminCard !== EMBEDDED_DEFAULT_STATE.settings.adminCard) {
        const m = String(state.settings.adminCard).toUpperCase().match(/[A-Z]{2}\d{2}[A-Z0-9 ]{10,40}/);
        if (m) { byId('btIban').value = m[0].replace(/\s+/g, ''); note = msg('btFromSettings'); }
    }
    byId('btStatus').textContent = note;
}
function btClear() { ['btIban', 'btRecipient', 'btBank', 'btCard', 'btNote'].forEach(id => { const el = byId(id); if (el) el.value = ''; }); const t = byId('toggleShowPayTransfer'); if (t) t.checked = false; btLoaded = false; }
async function loadBankTransfer(userInitiated) {
    const st = byId('btStatus');
    if (!st) return;
    if (!serverBase() || !gateOpen()) { btClear(); st.textContent = ''; return; }
    if (isPanel() && !userInitiated) {
        if (!btLoaded) st.innerHTML = '<button type="button" class="btn btn-outline btn-sm" data-bt="load">' + esc(msg('btLoad')) + '</button>';
        return;
    }
    try {
        const r = await withMaster(() => srvAdmin('GET', '/bank-transfer'));
        if (r && r.ok && r.data) { btFill(r.data); btLoaded = true; }
        else if (r && r.status !== 401) st.textContent = msg('serverErr');
    } catch (e) { st.textContent = msg('serverErr'); }
}
async function saveBankTransfer() {
    if (!serverBase() || !gateOpen()) return { ok: true, skipped: true };
    if (!btLoaded) return isPanel() ? { ok: true, skipped: true } : { ok: false, error: msg('btNeedLoad') };
    const body = {
        enabled: byId('toggleShowPayTransfer').checked, account: byId('btIban').value.trim(), recipient: byId('btRecipient').value.trim(),
        bankName: byId('btBank').value.trim(), cardNumber: byId('btCard').value.trim(), note: byId('btNote').value.trim()
    };
    const r = await withMaster(() => srvAdmin('POST', '/bank-transfer', body));
    if (!r) return { ok: false, error: '' };
    if (r.ok) { btFill(r.data); await loadServerConfig(true); return { ok: true }; }
    const code = r.data && r.data.error;
    const text = { bad_card: msg('btBadCard'), bad_account: msg('btBadAccount'), transfer_details_required: msg('btNeedDetails') }[code] || srvErrText(r.data);
    return { ok: false, error: text };
}

async function saveApiSettings() {
    if (!requireAccess('apiTab')) return;
    const s = state.settings;
    s.gateway = byId('settingGateway').value;
    s.apiKey = byId('settingApiKey').value.trim();
    s.showPayCard = byId('toggleShowPayCard').checked;
    s.showPayCourier = byId('toggleShowPayCourier').checked;
    s.showPayCash = byId('toggleShowPayCash').checked;
    // переключатели «показывать в корзине» для TBC / Банк Грузии / Stripe
    const gwIds = ONLINE_GATEWAYS.filter(id => byId('toggleGw_' + id));
    if (gwIds.length) { s.payGateways = Object.assign({}, s.payGateways); gwIds.forEach(id => { s.payGateways[id] = byId('toggleGw_' + id).checked; }); }
    saveData();
    const bt = await saveBankTransfer();
    if (bt.ok) alert(msg('saved') + (bt.skipped ? '' : '\n' + msg('btSaved')));
    else if (bt.error) alert(msg('saved') + '\n\n' + msg('btNotSaved') + bt.error);
}

/* ---------- админка: подключение к серверу, платёжные шлюзы, заказы и доставка ---------- */
const GW_LABEL = { tbc: 'TBC Bank', bog: 'Bank of Georgia', stripe: 'Stripe' };
const STAGES = ['new', 'confirmed', 'packing', 'shipped', 'delivered', 'cancelled'];
let srvPayments = null, srvOrders = [], srvOrdersFilter = 'active', srvOrdersLoading = false, srvOrdersError = '', srvSyncSig = '';

// Токен живёт только в переменной (память вкладки) — ни localStorage, ни sessionStorage
function srvSetToken(t) {
    srvToken = t || '';
    if (!srvToken) srvVerified = false;
}

/* --- единая защита вкладок «Оплата и API», «Заказы и доставка», «Роли администраторов», «Telegram и Инструкция» --- */
function isMainAdmin() { return loggedInAdminRole === 'super' || loggedInAdminRole === 'senior'; }
function gateOpen() { return !!loggedInAdminRole && isMainAdmin() && (isPanel() || (!!srvToken && srvVerified)); }
function gateHtml() {
    const head = '<div class="gate-title">🔒 ' + esc(msg('gateTitle')) + '</div>';
    if (!isMainAdmin()) return '<div class="srv-box">' + head + '<div class="srv-note">' + esc(msg('gateNoRights')) + '</div></div>';
    if (!serverBase()) return '<div class="srv-box">' + head + '<div class="srv-note warn">' + esc(msg('srvNoServer')) + '</div></div>';
    return '<div class="srv-box">' + head + '<label>' + esc(msg('srvTokenLabel')) + '</label>' +
        '<div style="display:flex; gap:0.5rem; flex-wrap:wrap;"><input type="password" class="srv-token-input" autocomplete="off" spellcheck="false" placeholder="ADMIN_TOKEN" style="flex:1; min-width:200px;">' +
        '<button type="button" class="btn btn-sm" data-srv="connect">' + esc(msg('srvConnect')) + '</button></div>' +
        '<div class="srv-note">' + esc(msg('gateHint')) + '</div></div>';
}
function applyGates() {
    const open = gateOpen();
    PROTECTED_TABS.forEach(id => {
        const sec = byId(id);
        if (!sec) return;
        let g = sec.querySelector(':scope > .token-gate');
        if (!g) { g = document.createElement('div'); g.className = 'token-gate'; sec.insertBefore(g, sec.firstChild); }
        sec.classList.toggle('gate-locked', !open);
        g.innerHTML = open ? '' : gateHtml();
    });
}
function afterGateChange() {
    applyGates(); renderServerBoxes(); renderGatewayPanel(); renderAdmin(); fillTelegramFields(); applyTelegramPanelMode();
    if (gateOpen() && srvToken) { refreshAdminOrders(); srvAutoSync(); } else renderOrdersAdmin();
    if (gateOpen()) loadPrivate().then(v => { if (v) refreshPrivateUi(); });
    loadBankTransfer();
}
// Запрос к админ-API сервера. Токен живёт только в памяти этой вкладки и никуда не сохраняется.
async function srvAdmin(method, path, body) {
    const r = await panelFetch(path, {
        method, headers: Object.assign({ Authorization: 'Bearer ' + srvToken }, body ? JSON_HEADERS : {}), body: body ? JSON.stringify(body) : undefined
    }, 20000);
    if (isPanel()) {
        // в защищённом режиме 401/409/429 означают проблему с мастер-паролем: withMaster() запросит пароль заново
        if (r.status === 401 || r.status === 429 || (r.status === 409 && r.data && r.data.error === 'setup_required')) throw new MasterError(r.status, r.data);
        return r;
    }
    if (path !== '/session' && await tokenRejected(r, '/session', srvToken)) {
        srvSetToken(''); srvPayments = null; renderServerBoxes(); applyGates();
        return { ok: false, status: 401, data: null };
    }
    return r;
}

function srvBoxHtml() {
    if (isPanel()) return '<div class="srv-box ok">🔐 ' + esc(msg('pnGuard')) + '</div>';
    if (!isMainAdmin()) return ''; // у младших администраторов поля ADMIN_TOKEN нет вообще
    if (!serverBase()) return '<div class="srv-note">' + esc(msg('srvNoServer')) + '</div>';
    if (srvToken) return '<div class="srv-box ok">✅ ' + esc(msg('srvConnected')) + ' <button type="button" class="btn btn-outline btn-sm" data-srv="disconnect">' + esc(msg('srvDisconnect')) + '</button></div>';
    return '<div class="srv-box"><label>' + esc(msg('srvTokenLabel')) + '</label>' +
        '<div style="display:flex; gap:0.5rem; flex-wrap:wrap;"><input type="password" class="srv-token-input" autocomplete="off" placeholder="ADMIN_TOKEN" style="flex:1; min-width:200px;">' +
        '<button type="button" class="btn btn-sm" data-srv="connect">' + esc(msg('srvConnect')) + '</button></div>' +
        '<div class="srv-note">' + esc(msg('srvTokenHint')) + '</div></div>';
}
function renderServerBoxes() { ensurePanelMode(); ['srvBoxPay', 'srvBoxOrders'].forEach(id => { const el = byId(id); if (el) el.innerHTML = srvBoxHtml(); }); }

// Проверка ADMIN_TOKEN сервером. Верный токен открывает сразу все 4 защищённые вкладки до выхода/обновления/закрытия страницы
async function srvConnect(token) {
    if (!isMainAdmin()) { alert(msg('noRights')); return; }
    token = String(token || '').trim();
    if (token.length < 8) { alert(msg('srvBadToken')); return; }
    srvSetToken(token); srvVerified = false;
    let r;
    try { r = await srvAdmin('GET', '/session'); } catch (e) { r = { ok: false, status: 0 }; }
    if (r.status === 404) { srvSetToken(''); alert(msg('srvBadToken')); }
    else if (!r.ok) { srvSetToken(''); alert(msg('serverErr')); }
    else {
        srvVerified = true;
        logSecurityEvent('ADMIN_TOKEN_OK', 'Защищённые вкладки открыты: ' + loggedInAdminName);
        try { const pr = await srvAdmin('GET', '/payments'); if (pr.ok) srvPayments = pr.data; } catch (e) {}
        await loadServerConfig(true);
    }
    afterGateChange();
}
function srvDisconnect() { srvSetToken(''); srvVerified = false; srvPayments = null; srvOrders = []; afterGateChange(); }

/* --- платёжные шлюзы и каталог --- */
// Сервер присылает подсказки и предупреждения по шлюзам на русском — показываем их на языке интерфейса
const SERVER_TEXTS = [
    [/^Кабинет мерчанта TBC → Website Management → Callback$/, () => msg('gwWhereTbc')],
    [/^Указывать в кабинете не нужно: сервер передаёт адрес в каждом платеже$/, () => msg('gwWhereBog')],
    [/^Stripe Dashboard → Developers → Webhooks → Add endpoint; события: (.+)$/, m => msg('gwWhereStripe', { events: m[1] })],
    [/^Сервер не читает переменные: (.+?) — проверьте имя/, m => msg('gwWarnUnknownVars', { vars: m[1] })],
    [/^PUBLIC_BASE_URL начинается не с https:\/\//, () => msg('gwWarnInsecure')],
    [/^BOG_CALLBACK_PUBLIC_KEY не задан/, () => msg('gwWarnBogKeyMissing')],
    [/^BOG_CALLBACK_PUBLIC_KEY не распознан как публичный ключ \((.*)\)\./, m => msg('gwWarnBogKeyBad', { err: m[1] })],
    [/^STRIPE_WEBHOOK_SECRET не задан/, () => msg('gwWarnStripeNoSecret')],
    [/^STRIPE_WEBHOOK_SECRET должен начинаться с whsec_/, () => msg('gwWarnStripeWhsec')]
];
function trServerText(text) {
    if (!text || currentLang === 'ru') return text;
    for (const [re, fn] of SERVER_TEXTS) { const m = String(text).match(re); if (m) return fn(m); }
    return text;
}
// Записи журнала безопасности хранятся на русском — показываем их на языке интерфейса (сами записи не меняются)
const LOG_TEXTS = [
    [/^Добавлен администратор: (.+) \((\w+)\)$/, m => msg('logAdminAdd', { name: m[1], role: m[2] })],
    [/^Удалён администратор: (.+)$/, m => msg('logAdminDelete', { name: m[1] })],
    [/^Сменён PIN: (.+)$/, m => msg('logAdminPin', { name: m[1] })],
    [/^Защищённые вкладки открыты: (.*)$/, m => msg('logGateOpen', { name: m[1] })],
    [/^Удалён чат #(\S+) \((.*)\)$/, m => msg('logChatDelete', { id: m[1], name: m[2] })],
    [/^Чат #(\S+) -> (\S+) \((.*)\)$/, m => msg('logChatPriority', { id: m[1], p: m[2], name: m[3] })],
    [/^Чат #(\S+): ([\s\S]*)$/, m => msg('logChat', { id: m[1], rest: m[2] })],
    [/^Срочный вызов оператора в чате #(\S+)$/, m => msg('logChatUrgent', { id: m[1] })],
    [/^Неудачный вход \(длина ввода: (\d+)\)\. Осталось попыток: (\d+)$/, m => msg('logLoginFail', { len: m[1], left: m[2] })],
    [/^Вход администратора: (.+) \((\w+)\)$/, m => msg('logLoginOk', { name: m[1], role: m[2] })],
    [/^Выход администратора: (.*)$/, m => msg('logLogout', { name: m[1] })],
    [/^Заказ (\S+) от ([\s\S]+?) \(([\s\S]*?)\), адрес: ([\s\S]*)\. Товары: ([\s\S]*)\. Сумма: ([\s\S]+?) ₾ \((\w+)\)$/, m => msg('logOrder', { id: m[1], name: m[2], phone: m[3], address: m[4], items: m[5], total: m[6], method: m[7] })],
    [/^Покупатель отменил заказ (\S+)$/, m => msg('logOrderCancel', { id: m[1] })],
    [/^Администраторы и настройки перенесены в базу сервера$/, () => msg('logPrivMigrate')],
    [/^Отзыв от ([\s\S]+?) \((\d)⭐\): ([\s\S]*)$/, m => msg('logReview', { name: m[1], rating: m[2], text: m[3] })]
];
function trLog(text) {
    if (!text || currentLang === 'ru') return text;
    for (const [re, fn] of LOG_TEXTS) { const m = String(text).match(re); if (m) return fn(m); }
    return text;
}
// Ошибка сервера → понятный текст на языке интерфейса (по коду ошибки)
function srvErrText(d) {
    const code = d && d.error;
    if (code && ((MSG[currentLang] && MSG[currentLang]['err_' + code]) || MSG.ru['err_' + code])) return msg('err_' + code);
    if (d && d.message && currentLang === 'ru') return d.message;
    return msg('serverErr');
}

async function renderGatewayPanel() {
    renderServerBoxes();
    renderSecretsPanel();
    const el = byId('gatewayPanel');
    if (!el) return;
    if (!serverBase()) { el.innerHTML = ''; return; }
    if (!serverCfg) await loadServerConfig(true);
    if (srvToken && !srvPayments) { const r = await srvAdmin('GET', '/payments'); if (r.ok) srvPayments = r.data; }
    const s = state.settings || {};
    let h = '<h4 style="margin-bottom:0.5rem; font-size:1.1rem;">' + esc(msg('gwTitle')) + '</h4><div class="srv-note" style="margin-bottom:0.75rem;">' + esc(msg('gwHint')) + '</div>';
    if (isPanel() && !srvPayments) h += '<div style="margin-bottom:0.75rem;"><button type="button" class="btn btn-outline btn-sm" data-pn="paystatus">🔐 ' + esc(msg('pnShowBanks')) + '</button></div>';
    if (!serverCfg) h += '<div class="srv-note">' + esc(msg('gwNoServer')) + '</div>';
    else {
        h += ONLINE_GATEWAYS.map(id => {
            const info = srvPayments && (srvPayments.gateways || []).find(g => g.name === id);
            const ready = info ? !!info.ready : serverCfg.online.includes(id);
            const on = !(s.payGateways && s.payGateways[id] === false);
            let c = '<div class="gw-card"><div class="gw-head"><strong>' + esc(GW_LABEL[id]) + '</strong><span class="ord-badge ' + (ready ? 'ok' : 'warn') + '">' + (ready ? '✅ ' + esc(msg('gwReady')) : '⚠️ ' + esc(msg('gwNoKeys'))) + (info && info.mode ? ' · ' + esc(info.mode) : '') + '</span></div>';
            c += '<label class="checkbox-group"><input type="checkbox" id="toggleGw_' + id + '"' + (on ? ' checked' : '') + '><span>' + esc(msg('gwShow')) + '</span></label>';
            if (info) {
                if (info.missing && info.missing.length) c += '<div class="srv-note warn">' + esc(msg('gwMissing')) + ': <code>' + info.missing.map(esc).join('</code>, <code>') + '</code></div>';
                (info.warnings || []).forEach(w => { c += '<div class="srv-note warn">⚠️ ' + esc(trServerText(w)) + '</div>'; });
                if (info.webhookUrl) c += '<div class="srv-note">' + esc(msg('gwWebhook')) + ': <code>' + esc(info.webhookUrl) + '</code><br>' + esc(trServerText(info.webhookWhere || '')) + '</div>';
                if (ready) c += '<button type="button" class="btn btn-outline btn-sm" data-gw="check" data-name="' + id + '">' + esc(msg('gwCheck')) + '</button>';
            } else if (!ready) c += '<div class="srv-note">' + esc(msg('gwConnectHint')) + '</div>';
            return c + '</div>';
        }).join('');
        h += '<div class="gw-card"><div class="gw-head"><strong>' + esc(msg('catTitle')) + '</strong><span class="ord-badge" id="catalogBadge">…</span></div>' +
            '<div class="srv-note">' + esc(msg('catHint')) + '</div><button type="button" class="btn btn-outline btn-sm" data-gw="sync">' + esc(msg('catSync')) + '</button></div>';
    }
    el.innerHTML = h;
    if (serverCfg) updateCatalogBadge();
}

function catalogPayload() { return (state.products || []).filter(p => p.price > 0).map(p => ({ id: p.id, price: p.price, name: p.name, inStock: p.inStock !== false })); }

async function updateCatalogBadge() {
    const badge = byId('catalogBadge');
    if (!badge) return;
    try {
        const r = await srvFetch('/api/v1/products', null, 8000);
        if (!r.ok || !Array.isArray(r.data)) throw new Error('x');
        const srv = new Map(r.data.map(p => [Number(p.id), Number(p.priceTetri)]));
        const srvStock = new Map(r.data.map(p => [Number(p.id), p.inStock !== false]));
        const local = catalogPayload();
        const same = local.length === srv.size && local.every(p => srv.get(p.id) === Math.round(p.price * 100) && srvStock.get(p.id) === p.inStock);
        badge.className = 'ord-badge ' + (same ? 'ok' : 'warn');
        badge.textContent = same ? '✅ ' + msg('catOk') : '⚠️ ' + msg('catDiff');
    } catch (e) { badge.textContent = '—'; }
}

async function srvSyncProducts(silent) {
    if (!isPanel() && !srvToken) { if (!silent) alert(msg('srvNeedToken')); return false; }
    const products = catalogPayload();
    if (!products.length) return false;
    const r = await withMaster(() => srvAdmin('POST', '/products/sync', { products }));
    if (!r) return false; // отменили ввод мастер-пароля
    if (r.ok) { srvSyncSig = JSON.stringify(products); if (!silent) alert(msg('catSynced')); updateCatalogBadge(); return true; }
    if (!silent) alert(msg('serverErr'));
    return false;
}
// Сохранили товар в админке — цены сразу уходят на сервер (если вы подключены к нему в этой вкладке)
let srvAutoSyncTimer = null;
function srvAutoSync() {
    if (!srvToken || !serverBase()) return;
    const sig = JSON.stringify(catalogPayload());
    if (sig === srvSyncSig) return;
    clearTimeout(srvAutoSyncTimer);
    srvAutoSyncTimer = setTimeout(() => srvSyncProducts(true), 1500);
}

async function srvCheckGateway(name) {
    const r = await withMaster(() => srvAdmin('POST', '/payments/' + encodeURIComponent(name) + '/check'));
    if (!r) return;
    if (!r.ok) { alert(msg('serverErr')); return; }
    alert(r.data && r.data.ok ? msg('gwCheckOk') + (r.data.mode ? ' (' + r.data.mode + ')' : '') : msg('gwCheckFail') + ((r.data && r.data.error) || ''));
}

/* --- заказы и доставка --- */
const money = t => (Number(t) / 100).toFixed(2) + ' ₾';
const fmtDate = iso => { try { return new Date(iso).toLocaleString(); } catch (e) { return ''; } };
const FILTERS = {
    active: o => !['delivered', 'cancelled', 'failed', 'refunded', 'pending_payment'].includes(o.display),
    refund: o => !!o.refundNeeded,
    pending: o => ['pending_payment', 'review'].includes(o.display),
    shipped: o => o.display === 'shipped',
    done: o => o.display === 'delivered',
    closed: o => ['cancelled', 'failed', 'refunded', 'cancelled_refund_pending', 'cancelled_refunded'].includes(o.display),
    all: () => true
};

function ordCardHtml(o) {
    if (!/^ORD-\d+$/.test(String(o.id))) return '';
    const frozen = ['pending_payment', 'review'].includes(o.status);
    const badOnline = ['failed', 'refunded'].includes(o.status);
    const stageBtns = STAGES.map(st => {
        const disabled = frozen || (badOnline && st !== 'cancelled');
        return '<button type="button" class="ord-stage-btn' + (o.stage === st ? ' active' : '') + '" data-ord="stage" data-stage="' + st + '"' + (disabled ? ' disabled' : '') + '>' + esc(msg('st_' + st)) + '</button>';
    }).join('');
    const t = o.tracking || {};
    const online = !!o.provider;
    const payBadge = o.paid ? '<span class="ord-badge ok">' + esc(msg('payPaid')) + '</span>' : '<span class="ord-badge warn">' + esc(msg(online ? 'st_' + o.display : 'payUnpaid')) + '</span>';
    const markPaid = (!online && !o.paid && o.stage !== 'cancelled') ? '<button type="button" class="btn btn-outline btn-sm" data-ord="paid">' + esc(msg('ordMarkPaid')) + '</button>' : '';
    // Отменён после оплаты → яркая плашка и ручное подтверждение возврата (автовозврата по API нет)
    const refund = o.refundNeeded
        ? '<div class="refund-flag">' + esc(msg('ordRefundNeeded')) + (o.cancelledBy ? ' <span style="font-weight:600; font-size:0.85rem;">(' + esc(msg('cancelledBy_' + o.cancelledBy)) + (o.cancelledAt ? ', ' + esc(fmtDate(o.cancelledAt)) : '') + ')</span>' : '') +
          ' <button type="button" class="btn btn-sm" data-ord="refund">' + esc(msg(o.refundState === 'pending' ? 'ordRefundBtn' : 'ordRefundMarkBtn')) + '</button></div><div class="srv-note warn">' + esc(msg('ordRefundManual')) + '</div>'
        : (o.refundState === 'done' ? '<div class="refund-done">✅ ' + esc(msg('st_cancelled_refunded')) + (o.refundConfirmedAt ? ' — ' + esc(fmtDate(o.refundConfirmedAt)) : '') + '</div>' : '');
    const hist = (o.history || []).map(h => '• ' + esc(msg('st_' + h.key)) + ' — ' + esc(fmtDate(h.at)) + (h.note ? ' (' + esc(h.note) + ')' : '')).join('<br>');
    const field = (key, label, val, ph) => '<div class="form-group" style="margin-bottom:0.5rem;"><label style="font-size:0.8rem;">' + esc(label) + '</label><input type="text" data-field="' + key + '" value="' + esc(val || '') + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '></div>';
    return '<div class="ord-card' + (o.refundNeeded ? ' refund-needed' : '') + '" data-id="' + esc(o.id) + '">' +
        '<div class="gw-head"><strong style="color:var(--primary);">#' + esc(o.id) + '</strong><span class="ord-badge">' + esc(msg('st_' + o.display)) + '</span></div>' +
        '<div style="font-size:0.85rem; color:var(--text-light); margin:0.25rem 0 0.6rem;">📅 ' + esc(fmtDate(o.createdAt)) + ' · ' + esc(msg('method_' + o.method)) + ' · ' + payBadge + '</div>' +
        '<div style="font-size:0.95rem; line-height:1.6;">👤 <strong>' + esc(o.name) + '</strong> · 📞 <a href="tel:' + esc(String(o.phone).replace(/[^\d+]/g, '')) + '">' + esc(o.phone) + '</a><br>📍 ' + esc(o.address) + '<br>🛒 ' +
        (o.items || []).map(i => itemTitleHtml(i) + ' × ' + esc(i.qty)).join(', ') + '<br>💰 <strong>' + esc(money(o.totalTetri)) + '</strong></div>' +
        '<div class="ord-stages">' + stageBtns + '</div>' + markPaid + refund + (o.stage !== 'cancelled' ? notifyBoxHtml(o, 'ord') : '') +
        '<div class="ord-track"><div style="font-weight:600; font-size:0.9rem; margin-bottom:0.5rem;">' + esc(msg('ordTrackTitle')) + '</div>' +
        field('courier', msg('ordCourier'), t.courier) + field('code', msg('ordCode'), t.code) + field('url', msg('ordUrl'), t.url, 'https://') + field('note', msg('ordNote'), t.note) +
        '<button type="button" class="btn btn-sm" data-ord="tracking">' + esc(msg('ordSaveTrack')) + '</button></div>' +
        (hist ? '<div class="srv-note" style="margin-top:0.6rem;"><strong>' + esc(msg('ordHistory')) + ':</strong><br>' + hist + '</div>' : '') + '</div>';
}

function renderOrdersAdmin() {
    renderServerBoxes();
    const body = byId('ordersAdminBody');
    if (!body) return;
    if (!isPanel() && !srvToken) { body.innerHTML = ''; return; }
    if (isPanel() && !srvOrdersLoaded) {
        body.innerHTML = '<div style="margin:1rem 0;"><button type="button" class="btn btn-sm" data-ord="refresh">🔐 ' + esc(msg('pnShowOrders')) + '</button><div class="srv-note" style="margin-top:0.5rem;">' + esc(msg('pnOrdersHint')) + '</div>' +
            (srvOrdersError ? '<div class="srv-note warn">' + esc(srvOrdersError) + '</div>' : '') + '</div>';
        return;
    }
    const opts = [['active', 'fActive'], ['refund', 'fRefund'], ['pending', 'fPending'], ['shipped', 'fShipped'], ['done', 'fDone'], ['closed', 'fClosed'], ['all', 'fAll']];
    const list = srvOrders.filter(FILTERS[srvOrdersFilter] || FILTERS.all);
    const refundN = srvOrders.filter(o => o.refundNeeded).length;
    body.innerHTML = (refundN ? '<div class="refund-alert">' + esc(msg('ordRefundCount', { n: refundN })) + '</div>' : '') + '<div style="display:flex; gap:0.5rem; flex-wrap:wrap; align-items:center; margin:1rem 0;">' +
        '<select data-ord-filter style="padding:0.45rem 0.6rem; border-radius:0.6rem; border:1px solid var(--border);">' + opts.map(([k, l]) => '<option value="' + k + '"' + (k === srvOrdersFilter ? ' selected' : '') + '>' + esc(msg(l)) + ' (' + srvOrders.filter(FILTERS[k]).length + ')</option>').join('') + '</select>' +
        '<button type="button" class="btn btn-outline btn-sm" data-ord="refresh">' + esc(msg('ordRefresh')) + '</button>' + (isPanel() ? '<button type="button" class="btn btn-outline btn-sm" data-ord="hide">' + esc(msg('pnHideOrders')) + '</button>' : '') + '</div>' +
        (srvOrdersError ? '<div class="srv-note warn">' + esc(srvOrdersError) + '</div>' : '') +
        (srvOrdersLoading && !srvOrders.length ? '<p class="srv-note">' + esc(msg('ordLoading')) + '</p>' : (list.length ? list.map(ordCardHtml).join('') : '<p class="srv-note">' + esc(msg('ordNone')) + '</p>'));
}

function hideOrdersPanel() { srvOrders = []; srvOrdersLoaded = false; srvOrdersError = ''; clearTimeout(ordersHideTimer); renderOrdersAdmin(); }
// Защищённый режим: заказы сами скрываются через 3 минуты без действий
function scheduleOrdersHide() { clearTimeout(ordersHideTimer); if (isPanel()) ordersHideTimer = setTimeout(hideOrdersPanel, 180000); }

async function refreshAdminOrders(userInitiated) {
    // В защищённом режиме мастер-пароль запрашивается только по нажатию кнопки, а не при открытии вкладки
    if (isPanel() && !userInitiated) { renderOrdersAdmin(); return; }
    if (!isPanel() && !srvToken) { renderOrdersAdmin(); return; }
    srvOrdersLoading = true; srvOrdersError = '';
    renderOrdersAdmin();
    try {
        const r = await withMaster(() => srvAdmin('GET', '/orders'));
        if (r && r.ok && Array.isArray(r.data)) { srvOrders = r.data; srvOrdersLoaded = true; scheduleOrdersHide(); }
        else if (r && r.status !== 401) srvOrdersError = r.status === 404 ? msg('srvNoAdmin') : msg('serverErr');
    } catch (e) { srvOrdersError = msg('serverErr'); }
    srvOrdersLoading = false;
    renderOrdersAdmin();
}

function replaceOrder(o) {
    const i = srvOrders.findIndex(x => x.id === o.id);
    if (i >= 0) srvOrders[i] = o; else srvOrders.unshift(o);
    const card = document.querySelector('#ordersAdminBody .ord-card[data-id="' + o.id + '"]');
    // если заказ после изменения перестал подходить под фильтр — перерисуем весь список, иначе заменим только карточку
    if (card && (FILTERS[srvOrdersFilter] || FILTERS.all)(o)) card.outerHTML = ordCardHtml(o); else renderOrdersAdmin();
}

async function ordAction(act, card, btn) {
    const id = card && card.getAttribute('data-id');
    const A = (m, p, b) => withMaster(() => srvAdmin(m, p, b)); // в режиме env — прямой вызов
    let r;
    if (act === 'stage') r = await A('POST', '/orders/' + encodeURIComponent(id) + '/stage', { stage: btn.getAttribute('data-stage') });
    else if (act === 'paid') r = await A('POST', '/orders/' + encodeURIComponent(id) + '/paid', {});
    else if (act === 'refund') {
        const o = srvOrders.find(x => x.id === id);
        if (!confirm(msg('ordRefundConfirm', { sum: o ? money(o.totalTetri) : '' }))) return;
        r = await A('POST', '/orders/' + encodeURIComponent(id) + '/refund-confirm', {});
        if (r && r.ok) toast(msg('ordRefundDone'));
    }
    else if (act === 'notified') r = await A('POST', '/orders/' + encodeURIComponent(id) + '/notified', { by: loggedInAdminName || '' });
    else if (act === 'copy') { copyText((card.querySelector('[data-field="notice"]') || {}).value || ''); return; }
    else if (act === 'tracking') {
        const v = k => (card.querySelector('[data-field="' + k + '"]') || {}).value || '';
        r = await A('POST', '/orders/' + encodeURIComponent(id) + '/tracking', { courier: v('courier'), code: v('code'), url: v('url'), note: v('note') });
    }
    if (!r) return;
    if (r.ok) { replaceOrder(r.data); scheduleOrdersHide(); if (act === 'tracking') toast(msg('ordSaved')); return; }
    const code = r.data && r.data.error;
    if (code === 'payment_not_final' || code === 'payment_invalid') alert(msg('ordPaymentNotFinal'));
    else if (code === 'bad_url') alert(msg('ordBadUrl'));
    else if (r.status !== 401) alert(msg('serverErr'));
}

/* --- уведомление клиента о принятии заказа (главные и младшие администраторы) --- */
function noticeText(o) {
    const lang = LANGS.includes(o.lang) ? o.lang : 'ru';
    const tpl = (MSG[lang] && MSG[lang].ntTpl) || MSG.ru.ntTpl;
    const sn = (state.settings && state.settings.siteName) || {};
    const shop = (typeof sn === 'object' ? (sn[lang] || sn.ru || sn.en) : sn) || 'DEMO SAIT';
    return tpl.split('{name}').join(String(o.name || '').trim() || '').split('{id}').join(o.id).split('{sum}').join(money(o.totalTetri)).split('{shop}').join(shop);
}
function notifyBoxHtml(o, kind) {
    const a = kind === 'staff' ? 'data-staff' : 'data-ord';
    const done = o.notifiedAt ? '<div style="margin:0.35rem 0;"><span class="notify-ok">' + esc(msg('ntSent')) + ' · ' + esc(fmtDate(o.notifiedAt)) + (o.notifiedBy ? ' · ' + esc(o.notifiedBy) : '') + '</span></div>' : '';
    return '<div class="notify-box"><div style="font-weight:600; font-size:0.9rem;">' + esc(msg('ntTitle')) + '</div>' + done +
        '<textarea data-field="notice" spellcheck="true">' + esc(noticeText(o)) + '</textarea>' +
        '<div class="srv-note" style="margin-top:0;">' + esc(msg('ntHint')) + '</div>' +
        '<div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:0.5rem;"><button type="button" class="btn btn-outline btn-sm" ' + a + '="copy">' + esc(msg('ntCopy')) + '</button>' +
        '<button type="button" class="btn btn-sm" style="background:var(--green);" ' + a + '="notified">' + esc(msg('ntBtn')) + '</button></div></div>';
}
async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast(msg('ntCopied')); return; } catch (e) { /* старый браузер или нет https */ }
    try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy'); ta.remove();
        toast(ok ? msg('ntCopied') : msg('ntCopyFail'));
    } catch (e) { alert(msg('ntCopyFail')); }
}

/* --- вкладка сотрудника: только список заказов и отметка «Клиент уведомлён» (STAFF_TOKEN) --- */
async function staffFetch(method, path, body) {
    const r = await panelFetch('/staff' + path, { method, headers: Object.assign({ Authorization: 'Bearer ' + staffToken }, body ? JSON_HEADERS : {}), body: body ? JSON.stringify(body) : undefined }, 15000);
    if (r.status === 404 && (path === '/orders' || await tokenRejected(r, '/staff/orders', staffToken))) return { ok: false, status: 401, data: null };
    return r;
}
function staffCardHtml(o) {
    if (!/^ORD-\d+$/.test(String(o.id))) return '';
    return '<div class="ord-card" data-id="' + esc(o.id) + '"><div class="gw-head"><strong style="color:var(--primary);">#' + esc(o.id) + '</strong><span class="ord-badge">' + esc(msg('st_' + o.display)) + '</span></div>' +
        '<div style="font-size:0.85rem; color:var(--text-light); margin:0.25rem 0 0.6rem;">📅 ' + esc(fmtDate(o.createdAt)) + ' · ' + esc(msg('method_' + o.method)) + '</div>' +
        '<div style="font-size:0.95rem; line-height:1.6;">👤 <strong>' + esc(o.name) + '</strong> · 📞 <a href="tel:' + esc(String(o.phone).replace(/[^\d+]/g, '')) + '">' + esc(o.phone) + '</a><br>🛒 ' +
        (o.items || []).map(i => itemTitleHtml(i) + ' × ' + esc(i.qty)).join(', ') + '<br>💰 <strong>' + esc(money(o.totalTetri)) + '</strong></div>' + notifyBoxHtml(o, 'staff') + '</div>';
}
function renderStaffOrders() {
    const el = byId('staffOrdersBody');
    if (!el) return;
    if (!loggedInAdminRole || !can('staffOrdersTab')) { el.innerHTML = ''; return; }
    if (!serverBase()) { el.innerHTML = '<div class="srv-note warn">' + esc(msg('srvNoServer')) + '</div>'; return; }
    const warn = staffError ? '<div class="srv-note warn">' + esc(staffError) + '</div>' : '';
    if (!staffToken) {
        el.innerHTML = '<div class="srv-box"><label>' + esc(msg('staffTokenLabel')) + '</label><div style="display:flex; gap:0.5rem; flex-wrap:wrap;">' +
            '<input type="password" class="staff-token-input" autocomplete="off" spellcheck="false" placeholder="STAFF_TOKEN" style="flex:1; min-width:200px;">' +
            '<button type="button" class="btn btn-sm" data-staff="connect">' + esc(msg('srvConnect')) + '</button></div><div class="srv-note">' + esc(msg('staffTokenHint')) + '</div>' + warn + '</div>';
        return;
    }
    const list = staffOrders.filter(o => !/^cancelled/.test(o.display) && !['failed', 'refunded'].includes(o.display) && (!staffOnlyNew || !o.notifiedAt));
    el.innerHTML = '<div class="srv-box ok">✅ ' + esc(msg('srvConnected')) + ' <button type="button" class="btn btn-outline btn-sm" data-staff="disconnect">' + esc(msg('srvDisconnect')) + '</button></div>' +
        '<div style="display:flex; gap:0.75rem; flex-wrap:wrap; align-items:center; margin:0.5rem 0 1rem;"><label style="display:flex; gap:0.4rem; align-items:center; font-size:0.9rem; font-weight:600; cursor:pointer;"><input type="checkbox" data-staff-filter' + (staffOnlyNew ? ' checked' : '') + '> ' + esc(msg('staffOnlyNew')) + '</label>' +
        '<button type="button" class="btn btn-outline btn-sm" data-staff="refresh">' + esc(msg('ordRefresh')) + '</button></div>' + warn +
        (staffLoading && !staffOrders.length ? '<p class="srv-note">' + esc(msg('ordLoading')) + '</p>' : (list.length ? list.map(staffCardHtml).join('') : '<p class="srv-note">' + esc(msg('ordNone')) + '</p>'));
}
async function refreshStaffOrders() {
    if (!staffToken) { renderStaffOrders(); return 0; }
    staffLoading = true; renderStaffOrders();
    let code = 0;
    try {
        const r = await staffFetch('GET', '/orders');
        code = r.status;
        if (r.ok && Array.isArray(r.data)) { staffOrders = r.data; staffError = ''; }
        else if (r.status === 401) { staffToken = ''; staffOrders = []; staffError = msg('staffBad'); }
        else staffError = msg('serverErr');
    } catch (e) { staffError = msg('serverErr'); }
    staffLoading = false; renderStaffOrders();
    return code;
}
async function staffAction(act, btn) {
    if (act === 'connect') {
        const inp = btn.closest('.srv-box').querySelector('input');
        const t = String((inp && inp.value) || '').trim();
        if (t.length < 8) { alert(msg('staffBad')); return; }
        staffToken = t; staffError = '';
        await refreshStaffOrders();
        return;
    }
    if (act === 'disconnect') { staffToken = ''; staffOrders = []; staffError = ''; renderStaffOrders(); return; }
    if (act === 'refresh') { refreshStaffOrders(); return; }
    const card = btn.closest('.ord-card');
    const id = card && card.getAttribute('data-id');
    if (!id) return;
    if (act === 'copy') { copyText((card.querySelector('[data-field="notice"]') || {}).value || ''); return; }
    if (act === 'notified') {
        try {
            const r = await staffFetch('POST', '/orders/' + encodeURIComponent(id) + '/notified', { by: loggedInAdminName || '' });
            if (r.ok && r.data) { const i = staffOrders.findIndex(x => x.id === id); if (i >= 0) staffOrders[i] = r.data; toast(msg('ntSent')); renderStaffOrders(); }
            else if (r.status === 401) { staffToken = ''; staffError = msg('staffBad'); renderStaffOrders(); }
            else alert(msg('serverErr'));
        } catch (e) { alert(msg('serverErr')); }
    }
}

/* ---------- защищённый режим: мастер-пароль при каждом действии, ключи на сервере ---------- */
class MasterError extends Error { constructor(status, data) { super('master ' + status); this.status = status; this.data = data || {}; } }

async function detectPanelMode() {
    try {
        const r = await panelFetch('/mode', null, 8000);
        if (r.ok && r.data && r.data.mode === 'panel') {
            panelInfo = r.data; srvToken = '';
        } else if (r.status === 404) panelInfo = { mode: 'env' };
    } catch (e) { /* сервер недоступен: попробуем при следующей отрисовке */ }
}
function ensurePanelMode() {
    if (panelInfo || !serverBase() || panelModePromise) return;
    panelModePromise = detectPanelMode().then(() => {
        panelModePromise = null;
        if (!panelInfo) return;
        renderServerBoxes(); renderGatewayPanel(); renderOrdersAdmin(); applyTelegramPanelMode(); applyGates();
    });
}

// Окно ввода мастер-пароля. Возвращает строку или null (отмена). Пароль живёт только в этой переменной на время действия
function askMasterPassword(note) {
    return new Promise(resolve => {
        const ov = document.createElement('div');
        ov.className = 'pn-overlay';
        ov.innerHTML = '<div class="pn-dialog" role="dialog" aria-modal="true"><h4>🔐 ' + esc(msg('pnTitle')) + '</h4><p class="srv-note">' + esc(msg('pnHint')) + '</p>' +
            (note ? '<p class="srv-note warn" id="pnNote">' + esc(note) + '</p>' : '') +
            '<input type="password" id="pnPwInput" autocomplete="off" spellcheck="false" placeholder="' + esc(msg('pnPwPlaceholder')) + '">' +
            '<div class="pn-actions"><button type="button" class="btn btn-outline btn-sm" data-pn-cancel>' + esc(msg('pnCancel')) + '</button><button type="button" class="btn btn-sm" data-pn-ok>' + esc(msg('pnOk')) + '</button></div></div>';
        document.body.appendChild(ov);
        const inp = ov.querySelector('input');
        inp.focus();
        const done = v => { inp.value = ''; ov.remove(); document.removeEventListener('keydown', onKey, true); resolve(v); };
        const onKey = e => {
            if (e.key === 'Escape') { e.preventDefault(); done(null); }
            else if (e.key === 'Enter' && e.target === inp) { e.preventDefault(); if (inp.value) done(inp.value); }
        };
        ov.addEventListener('click', e => {
            if (e.target.hasAttribute('data-pn-ok')) { if (inp.value) done(inp.value); }
            else if (e.target.hasAttribute('data-pn-cancel') || e.target === ov) done(null);
        });
        document.addEventListener('keydown', onKey, true);
    });
}

// Выполняет действие с админ-API. В режиме panel запрашивает мастер-пароль КАЖДЫЙ раз, держит его только на время действия
// и забывает сразу после. Вернёт результат действия или null, если ввод отменили.
async function withMaster(fn) {
    if (!isPanel()) return fn();
    let note = '';
    for (let attempt = 0; attempt < 5; attempt++) {
        const pw = await askMasterPassword(note);
        if (pw === null) return null;
        srvToken = pw;
        try { return await fn(); }
        catch (e) {
            if (!(e instanceof MasterError)) throw e;
            if (e.status === 401) { note = msg('pnWrong'); continue; }
            if (e.status === 409) { panelInfo.setupRequired = true; renderSecretsPanel(); alert(msg('pnNeedSetup')); return null; }
            alert(msg('pnTooMany', { min: Math.max(1, Math.ceil((e.data.retryAfterSec || 60) / 60)) }));
            return null;
        } finally { srvToken = ''; }
    }
    return null;
}

function closeSecretsView() { secretsView = null; pnResult = ''; srvPayments = null; clearTimeout(secretsHideTimer); renderSecretsPanel(); if (byId('gatewayPanel') && byId('gatewayPanel').innerHTML) renderGatewayPanel(); }
// Форма ключей и статус банков сами закрываются через 3 минуты
function scheduleSecretsHide() { clearTimeout(secretsHideTimer); secretsHideTimer = setTimeout(closeSecretsView, 180000); }

function renderSecretsPanel() {
    const el = byId('secretsPanel');
    if (!el) return;
    if (!isPanel()) { el.innerHTML = ''; return; }
    let h = '<h4 style="margin-bottom:0.5rem; font-size:1.1rem;">🔑 ' + esc(msg('pnSecretsTitle')) + '</h4><div class="srv-note" style="margin-bottom:0.75rem;">' + esc(msg('pnSecretsHint')) + '</div>';
    if (pnResult) h += '<div class="pn-result">' + pnResult + '</div>';
    if (panelInfo.locked || (secretsView && secretsView.locked)) h += '<div class="srv-note warn">⚠️ ' + esc(msg('pnLockedStore')) + '</div>';
    else if (panelInfo.setupRequired) {
        h += '<div class="gw-card"><strong>' + esc(msg('pnSetupTitle')) + '</strong><div class="srv-note" style="margin:0.4rem 0 0.7rem;">' + esc(msg('pnSetupHint')) + '</div>' +
            '<div class="pn-field"><label>' + esc(msg('pnSetupCode')) + '</label><input type="text" autocomplete="off" spellcheck="false" data-pn-setup="code" placeholder="XXXXX-XXXXX"></div>' +
            '<div class="pn-field"><label>' + esc(msg('pnSetupPw')) + '</label><input type="password" autocomplete="new-password" data-pn-setup="pw"></div>' +
            '<div class="pn-field"><label>' + esc(msg('pnSetupPw2')) + '</label><input type="password" autocomplete="new-password" data-pn-setup="pw2"></div>' +
            '<button type="button" class="btn btn-sm" data-pn="setup">' + esc(msg('pnSetupBtn')) + '</button></div>';
    } else if (!secretsView) {
        h += '<button type="button" class="btn btn-sm" data-pn="open">🔐 ' + esc(msg('pnOpen')) + '</button>';
    } else {
        h += secretsView.groups.map(g => '<div class="gw-card"><div class="gw-head"><strong>' + esc(g.title) + '</strong></div>' + g.fields.map(f =>
            '<div class="pn-field"><label>' + esc(f.label) + ' <span class="ord-badge ' + (f.set ? 'ok' : 'warn') + '">' + esc(f.set ? msg('pnSet') : msg('pnNotSet')) + '</span></label>' +
            (f.multiline
                ? '<textarea rows="4" spellcheck="false" autocomplete="off" data-pn-field="' + esc(f.name) + '" placeholder="' + esc(f.set ? msg('pnKeepPh') : msg('pnNewPh')) + '"></textarea>'
                : '<input type="password" autocomplete="off" spellcheck="false" data-pn-field="' + esc(f.name) + '" placeholder="' + esc(f.set ? msg('pnKeepPh') : msg('pnNewPh')) + '">') +
            (f.hint ? '<div class="srv-note">' + esc(f.hint) + '</div>' : '') +
            (f.set ? '<label class="pn-del"><input type="checkbox" data-pn-del="' + esc(f.name) + '"> ' + esc(msg('pnDelete')) + '</label>' : '') + '</div>').join('') + '</div>').join('');
        h += '<div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:1rem;"><button type="button" class="btn btn-sm" data-pn="save">💾 ' + esc(msg('pnSave')) + '</button>' +
            '<button type="button" class="btn btn-outline btn-sm" data-pn="import">' + esc(msg('pnImport')) + '</button>' +
            '<button type="button" class="btn btn-outline btn-sm" data-pn="close">' + esc(msg('pnClose')) + '</button></div>' +
            '<div class="gw-card"><strong>' + esc(msg('pnChangeTitle')) + '</strong><div class="pn-field" style="margin-top:0.5rem;"><label>' + esc(msg('pnNewPw')) + '</label><input type="password" autocomplete="new-password" data-pn-chpw="pw"></div>' +
            '<div class="pn-field"><label>' + esc(msg('pnSetupPw2')) + '</label><input type="password" autocomplete="new-password" data-pn-chpw="pw2"></div>' +
            '<button type="button" class="btn btn-outline btn-sm" data-pn="chpw">' + esc(msg('pnChangeBtn')) + '</button></div>' +
            '<div class="srv-note">' + esc(msg('pnKeySource', { src: secretsView.keySource === 'env' ? 'SECRETS_KEY' : 'secrets.key' })) + '</div>';
    }
    el.innerHTML = h;
}

function pnVal(sel) { const e = document.querySelector('#secretsPanel ' + sel); return e ? e.value : ''; }
function pnAfterSave(data, extra) {
    if (data && data.groups) { secretsView = data; scheduleSecretsHide(); }
    pnResult = extra || '';
    srvPayments = null;
    loadServerConfig(true).then(() => renderGatewayPanel());
    renderSecretsPanel();
}
function pnApiError(r) {
    const d = r.data || {};
    if (d.error === 'weak_password') alert(msg('pnWeak'));
    else if (d.message) alert(d.message);
    else alert(msg('serverErr'));
}

async function pnAction(act) {
    if (act === 'setup') {
        const code = pnVal('[data-pn-setup="code"]').trim(), pw = pnVal('[data-pn-setup="pw"]'), pw2 = pnVal('[data-pn-setup="pw2"]');
        if (pw !== pw2) { alert(msg('pnMismatch')); return; }
        if (pw.length < 12) { alert(msg('pnWeak')); return; }
        const r = await panelFetch('/setup', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ code, password: pw }) }, 20000);
        if (r.ok) { panelInfo.setupRequired = false; alert(msg('pnSetupDone')); renderSecretsPanel(); }
        else if (r.status === 403) alert(msg('pnBadCode'));
        else if (r.status === 429) alert(msg('pnTooMany', { min: Math.max(1, Math.ceil(((r.data || {}).retryAfterSec || 60) / 60)) }));
        else pnApiError(r);
        return;
    }
    if (act === 'open') {
        const r = await withMaster(() => srvAdmin('GET', '/secrets'));
        if (r && r.ok) { secretsView = r.data; pnResult = ''; renderSecretsPanel(); scheduleSecretsHide(); } else if (r) pnApiError(r);
        return;
    }
    if (act === 'close') { closeSecretsView(); return; }
    if (act === 'save') {
        const changes = {};
        document.querySelectorAll('#secretsPanel [data-pn-field]').forEach(inp => { const v = inp.value.trim(); if (v) changes[inp.getAttribute('data-pn-field')] = inp.value; });
        document.querySelectorAll('#secretsPanel [data-pn-del]').forEach(c => { if (c.checked) changes[c.getAttribute('data-pn-del')] = null; });
        if (!Object.keys(changes).length) { alert(msg('pnNothing')); return; }
        const r = await withMaster(() => srvAdmin('PUT', '/secrets', { changes }));
        if (!r) return;
        if (r.ok) {
            const warn = (r.data.warnings || []).length ? '<br><strong>' + esc(msg('pnWarnings')) + ':</strong><br>' + r.data.warnings.map(esc).join('<br>') : '';
            pnAfterSave(r.data, '✅ ' + esc(msg('pnSaved', { n: (r.data.saved || []).length })) + warn);
        } else pnApiError(r);
        return;
    }
    if (act === 'import') {
        const r = await withMaster(() => srvAdmin('POST', '/secrets/import-env'));
        if (!r) return;
        if (r.ok) pnAfterSave(r.data, (r.data.imported || []).length ? '✅ ' + esc(msg('pnImported', { n: r.data.imported.join(', ') })) : esc(msg('pnImportNone')));
        else pnApiError(r);
        return;
    }
    if (act === 'chpw') {
        const pw = pnVal('[data-pn-chpw="pw"]'), pw2 = pnVal('[data-pn-chpw="pw2"]');
        if (pw !== pw2) { alert(msg('pnMismatch')); return; }
        if (pw.length < 12) { alert(msg('pnWeak')); return; }
        const r = await withMaster(() => srvAdmin('POST', '/password', { newPassword: pw }));
        if (!r) return;
        if (r.ok) { secretsView = null; pnResult = '✅ ' + esc(msg('pnChanged')); renderSecretsPanel(); } else pnApiError(r);
        return;
    }
    if (act === 'paystatus') {
        const r = await withMaster(() => srvAdmin('GET', '/payments'));
        if (r && r.ok) { srvPayments = r.data; renderGatewayPanel(); scheduleSecretsHide(); } else if (r) pnApiError(r);
        return;
    }
    if (act === 'tgtest') {
        const r = await withMaster(() => srvAdmin('POST', '/telegram/test'));
        if (!r) return;
        if (r.ok && r.data && r.data.ok) alert(msg('pnTgTestOk'));
        else if (r.status === 409) alert(msg('pnTgNone'));
        else alert(msg('pnTgTestFail'));
        return;
    }
    if (act === 'tgopen') { switchAdminTab('apiTab', byId('tabApi')); return; }
    if (act === 'tgwipe') {
        if (state.settings) { state.settings.tgToken = ''; state.settings.tgChatId = ''; state.settings.tgAlerts = false; persist(); }
        const a = byId('settingTgToken'), b = byId('settingTgChatId'), c = byId('toggleTgAlerts');
        if (a) a.value = ''; if (b) b.value = ''; if (c) c.checked = false;
        alert(msg('pnTgWiped')); applyTelegramPanelMode();
    }
}

// Вкладка Telegram: в защищённом режиме поля токена в браузере скрыты, токен хранится на сервере
function applyTelegramPanelMode() {
    const pn = isPanel();
    [['settingTgToken', '.form-group'], ['settingTgChatId', '.form-group'], ['toggleTgAlerts', 'label']].forEach(([id, sel]) => { const el = byId(id), box = el && el.closest(sel); if (box) box.style.display = pn ? 'none' : ''; });
    ['btnSaveTg', 'btnTestTg'].forEach(id => { const b = byId(id); if (b) b.style.display = pn ? 'none' : ''; });
    const note = byId('tgPanelNote');
    if (!note) return;
    if (!pn) { note.innerHTML = ''; return; }
    const old = !!(state.settings && (state.settings.tgToken || state.settings.tgChatId));
    note.innerHTML = '<div class="srv-box">' + esc(msg('pnTgNote')) + '<div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-top:0.6rem;">' +
        '<button type="button" class="btn btn-sm" data-pn="tgopen">' + esc(msg('pnTgOpen')) + '</button>' +
        '<button type="button" class="btn btn-outline btn-sm" data-pn="tgtest">🔐 ' + esc(msg('pnTgTest')) + '</button>' +
        (old ? '<button type="button" class="btn btn-outline btn-sm" data-pn="tgwipe">' + esc(msg('pnTgWipe')) + '</button>' : '') + '</div></div>';
}

// Один обработчик на всю админку: кнопки помечены data-атрибутами (без onclick со вставкой данных)
(function bindAdminDelegates() {
    const root = byId('adminDashboard');
    root.addEventListener('click', e => {
        const btn = e.target.closest('[data-srv],[data-ord],[data-gw],[data-pn],[data-staff],[data-bt]');
        if (!btn || btn.disabled) return;
        if (btn.hasAttribute('data-bt')) { loadBankTransfer(true); return; }
        if (btn.hasAttribute('data-staff')) { staffAction(btn.getAttribute('data-staff'), btn); return; }
        if (btn.hasAttribute('data-srv')) {
            const act = btn.getAttribute('data-srv');
            if (act === 'disconnect') srvDisconnect();
            else { const inp = btn.closest('.srv-box').querySelector('input'); srvConnect(inp && inp.value); }
        } else if (btn.hasAttribute('data-pn')) {
            pnAction(btn.getAttribute('data-pn'), btn);
        } else if (btn.hasAttribute('data-gw')) {
            const act = btn.getAttribute('data-gw');
            if (act === 'sync') srvSyncProducts(false); else if (act === 'check') srvCheckGateway(btn.getAttribute('data-name'));
        } else {
            const act = btn.getAttribute('data-ord');
            if (act === 'refresh') refreshAdminOrders(true); else if (act === 'hide') hideOrdersPanel(); else ordAction(act, btn.closest('.ord-card'), btn);
        }
    });
    root.addEventListener('change', e => {
        if (e.target.matches('[data-ord-filter]')) { srvOrdersFilter = e.target.value; renderOrdersAdmin(); }
        if (e.target.matches('[data-staff-filter]')) { staffOnlyNew = e.target.checked; renderStaffOrders(); }
    });
    root.addEventListener('keydown', e => {
        if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('srv-token-input')) srvConnect(e.target.value);
        if (e.key === 'Enter' && e.target.classList && e.target.classList.contains('staff-token-input')) { const b = e.target.closest('.srv-box').querySelector('[data-staff="connect"]'); if (b) staffAction('connect', b); }
    });
    // новые заказы подтягиваем сами, пока открыта вкладка «Заказы» (не трогаем, если вы что-то вводите)
    setInterval(() => {
        const tab = byId('ordersAdminTab');
        if (!srvToken || !gateOpen() || !tab || !tab.classList.contains('active') || document.hidden) return;
        if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#ordersAdminBody') && /input|select|textarea/i.test(document.activeElement.tagName)) return;
        srvAdmin('GET', '/orders').then(r => { if (r.ok && Array.isArray(r.data)) { srvOrders = r.data; renderOrdersAdmin(); } }).catch(() => {});
    }, 30000);
})();

function toggleReview(id) {
    if (!requireAccess('adminReviewsTab')) return;
    const r = state.reviews.find(x => x.id === id);
    if (r) { r.approved = !r.approved; saveData(); }
}
function deleteReview(id) {
    if (!requireAccess('adminReviewsTab')) return;
    state.reviews = state.reviews.filter(x => x.id !== id);
    saveData();
}

/* ---------- экспорт ---------- */
// Скачивается та же страница, которую видят покупатели: без панели управления и без закрытых настроек
async function exportStandaloneSite() {
    if (!requireAccess('exportTab')) return;
    if (!confirm(msg('confirmExport'))) return;
    let html = '';
    try {
        const res = await fetch('/', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        html = await res.text();
    } catch (e) { alert(msg('serverErr')); return; }

    const pub = Object.assign(extractContent(state), { chatSessions: [], messages: [], customerOrders: [] });
    pub.reviews = pub.reviews.filter(r => r.approved); // файл предназначен для публикации
    const json = JSON.stringify(pub, null, 2).replace(/</g, '\\u003c');
    html = html.replace(/<script id="serverStateScript">[\s\S]*?<\/script>\s*/, '')
        .replace(/(<script id="embeddedStateScript">)[\s\S]*?(<\/script>)/, (m, a, b) => a + '\n        const EMBEDDED_DEFAULT_STATE = ' + json + ';\n    ' + b)
        .replace(/const STATE_VERSION_KEY = '[^']+';/, "const STATE_VERSION_KEY = 'shop_state_" + Date.now() + "';");

    const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'index.html';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

/* ---------- подключение к витрине ----------
 * Витрина о панели ничего не знает. Панель сама дополняет её функции: сначала выполняется код витрины, затем — панели. */
(function attachToShop() {
    const shop = { normalizeState, persist, applyTranslations, changeLanguage, switchView, pullState, onOrderEvent, refreshServerOrders, hydrateFromCloud, startLiveSync };

    normalizeState = s => normalizeDevice(shop.normalizeState(s));

    persist = function () {
        if (!shop.persist()) return false;
        try {
            const saved = readJSON(STATE_VERSION_KEY, {});
            DEVICE_KEYS.forEach(k => { saved[k] = state[k]; });
            localStorage.setItem(STATE_VERSION_KEY, JSON.stringify(saved));
            return true;
        } catch (e) { persistFailedWarn(); return false; }
    };

    saveData = function () {
        persist();
        renderPublic();
        if (loggedInAdminRole) renderAdmin();
        syncStateToCloud();
        try { srvAutoSync(); } catch (e) { /* сервер не подключён */ }
        queuePublish();
    };

    applyTranslations = function () {
        shop.applyTranslations();
        // в этой подсказке есть переносы строк
        const t = TRANSLATIONS[currentLang] || TRANSLATIONS.ka;
        const hint = byId('instrText1');
        if (hint) hint.innerHTML = t.instrText1 !== undefined ? t.instrText1 : TRANSLATIONS.ru.instrText1;
    };

    changeLanguage = function (lang) {
        shop.changeLanguage(lang);
        if (loggedInAdminRole) { renderAdmin(); fillAdminForms(); renderOrdersAdmin(); renderGatewayPanel(); applyGates(); renderStaffOrders(); }
        updateLockoutUI();
    };

    switchView = function (viewName) {
        const panel = viewName === 'admin';
        byId('adminView').style.display = panel ? 'block' : 'none';
        byId('navPanel').classList.toggle('active', panel);
        if (!panel) { shop.switchView(viewName); return; }
        document.querySelectorAll('.view').forEach(v => { if (v.id !== 'adminView') v.style.display = 'none'; });
        Object.values(NAV_IDS).forEach(id => byId(id).classList.remove('active'));
        if (awOpen) awToggle(false);
        byId('awRoot').hidden = true; // помощник для покупателей в панели не нужен
        updateLockoutUI();
        if (loggedInAdminRole) hydrateFromCloud();
        window.scrollTo(0, 0);
    };

    // Посетителям сервер отдаёт только одобренные отзывы, панели нужны и те, что на проверке
    fetchState = q => panelFetch('/state' + q, null, 20000);

    pullState = async function (sections) {
        await publishChain; // сначала дожидаемся своих публикаций, чтобы не потерять правку админа
        const a = document.activeElement;
        const typing = a && /input|textarea|select/i.test(a.tagName) && a.closest('#adminDashboard');
        await shop.pullState(sections);
        if (!loggedInAdminRole) return;
        renderAdmin();
        // поля форм обновляем, только если админ сейчас ничего не вводит (иначе его ввод затёрся бы)
        if (!typing && (!sections || sections.some(x => x === 'settings' || x === 'story'))) fillAdminForms();
    };

    onOrderEvent = function (d) { if (loggedInAdminRole) adminOrdersSoon(); return shop.onOrderEvent(d); };
    refreshServerOrders = function () { if (loggedInAdminRole) adminOrdersSoon(); return shop.refreshServerOrders(); };

    hydrateFromCloud = async function () {
        await shop.hydrateFromCloud();
        if (!supabaseClient || !loggedInAdminRole) return;
        try {
            const { data: orderRows, error: ordersErr } = await supabaseClient
                .from('orders')
                .select('*')
                .order('created_at', { ascending: false })
                .limit(100);

            if (!ordersErr && Array.isArray(orderRows) && orderRows.length) {
                const cloudOrders = orderRows.map(r => ({
                    id: r.id,
                    name: r.customer_name || '',
                    phone: r.phone || '',
                    address: r.address || '',
                    items: Array.isArray(r.items) ? r.items : [],
                    total: Number(r.total || 0),
                    method: r.method || 'courier',
                    status: LEGACY_STATUS[r.status] || r.status || 'new',
                    time: r.created_at_label || ''
                }));
                const byIdMap = new Map();
                (state.customerOrders || []).forEach(o => byIdMap.set(String(o.id), o));
                cloudOrders.forEach(o => {
                    if (!byIdMap.has(String(o.id))) byIdMap.set(String(o.id), o);
                });
                state.customerOrders = Array.from(byIdMap.values());
                try { localStorage.setItem(ORDERS_KEY, JSON.stringify(state.customerOrders)); } catch (e) {}
            }
            renderCustomerOrders();
        } catch (e) { console.error('Supabase orders error:', e); }
        renderAdmin();
        fillAdminForms();
    };

    // Закрытые настройки изменил другой администратор — перечитываем их
    let bound = false;
    const bindPrivate = () => {
        if (bound || !liveSource) return;
        bound = true;
        liveSource.addEventListener('private', () => {
            if (!pendingPrivate && isMainAdmin() && gateOpen()) loadPrivate().then(v => { if (v) refreshPrivateUi(); });
        });
    };
    startLiveSync = function () { shop.startLiveSync(); bindPrivate(); };
    bindPrivate();
    // Обновления успели включиться раньше панели: перечитываем содержимое уже по закрытому адресу
    if (liveSource) pullState(null);
})();

/* ---------- запуск ---------- */
let shownChats = 0;
setInterval(() => { // просроченные чаты удаляет витрина — убираем их и из списка
    if (loggedInAdminRole && state.chatSessions.length !== shownChats) { shownChats = state.chatSessions.length; renderAdminChats(); }
}, 60 * 1000);
setInterval(() => {
    if (loggedInAdminRole && byId('adminView').style.display !== 'none' && byId('adminChatTab').classList.contains('active')) hydrateFromCloud();
}, 12 * 1000);

(function start() {
    // Кнопка возврата в панель — только на этой странице
    const btn = document.createElement('button');
    btn.type = 'button'; btn.id = 'navPanel'; btn.textContent = '⚙️';
    btn.addEventListener('click', () => switchView('admin'));
    document.querySelector('.nav-actions').prepend(btn);
    byId('adminAuthInput').addEventListener('keydown', e => { if (e.key === 'Enter') checkAdminAuth(); });
    ensurePanelMode();
    applyTranslations();
    btn.title = msg('navPanelTitle'); btn.setAttribute('aria-label', btn.title);
    switchView('admin');
})();
