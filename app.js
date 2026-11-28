/* COMPLETIONIST site — логика без сборки.
   Всё общение с бэкендом идёт через window.SITE_CONFIG.apiBase. */

'use strict';

const CFG = window.SITE_CONFIG || {};
const API = String(CFG.apiBase || '').replace(/\/+$/, '');
const TOKEN_KEY = 'completionist.token';

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, cls, text) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
};
const esc = (v) =>
  String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v) => new Intl.NumberFormat('ru-RU').format(Number(v) || 0);
const mb = (bytes) => (Number(bytes) ? (Number(bytes) / 1048576).toFixed(1) + ' МБ' : '');

let toastTimer = null;
function toast(text, kind = '') {
  const node = $('#toast');
  node.textContent = text;
  node.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.className = 'toast'), kind === 'err' ? 6000 : 3200);
}

function api(path, options = {}) {
  if (!API) throw new Error('API не подключён');
  const headers = Object.assign({ Accept: 'application/json' }, options.headers || {});
  const token = localStorage.getItem(TOKEN_KEY);
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`${API}${path}`, Object.assign({}, options, { headers, credentials: 'omit' })).then(async (res) => {
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) throw new Error((data && (data.error || data.message)) || `HTTP ${res.status}`);
    return data;
  });
}

/* ---------------------------------------------------------------- релиз */
async function loadRelease() {
  const parts = [$('#dlVersion'), $('#dlMeta'), $('#dlNotes'), $('#heroMeta')];
  try {
    const res = await fetch(CFG.manifestUrl, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const info = await res.json();
    $('#dlVersion').textContent = `Версия ${info.version}`;
    $('#dlMeta').textContent = [mb(info.size), info.released_at ? `выпущена ${info.released_at}` : '']
      .filter(Boolean)
      .join(' · ');
    $('#dlNotes').textContent = info.notes || '';
    $('#dlSha').textContent = info.sha256 ? `sha256: ${info.sha256}` : '—';
    const href = info.url || `https://github.com/${CFG.releasesRepo}/releases/latest`;
    for (const id of ['#dlButton', '#heroDownload']) {
      const node = $(id);
      if (node) node.href = href;
    }
    $('#heroMeta').textContent = `v${info.version} · ${mb(info.size)} · Windows`.replace(' · ', ' · ');
  } catch (error) {
    for (const node of parts) if (node) node.textContent = '';
    $('#dlVersion').textContent = 'Не удалось узнать версию';
    $('#dlMeta').textContent = 'кнопка «Скачать» ведёт на страницу релизов';
    $('#dlButton').href = `https://github.com/${CFG.releasesRepo}/releases/latest`;
    $('#heroDownload').href = '#download';
    $('#heroMeta').textContent = '';
  }
}

/* ---------------------------------------------------------------- вход */
function loginUrl() {
  const back = `${location.origin}${location.pathname}`;
  return `${API}/api/login?return=${encodeURIComponent(back)}`;
}

function setLoginState(signedIn) {
  const login = $('#loginBtn');
  const logout = $('#logoutBtn');
  if (!API) {
    login.textContent = 'Вход через Steam скоро';
    login.href = '#';
    login.style.opacity = '.55';
    $('#loginHint').textContent = 'Бэкенд ещё не подключён — вход и лидерборд появятся, когда он будет развёрнут.';
    logout.classList.add('hidden');
    return;
  }
  login.classList.toggle('hidden', signedIn);
  logout.classList.toggle('hidden', !signedIn);
}

function consumeToken() {
  const hash = location.hash || '';
  if (!hash.startsWith('#token=')) return false;
  const token = decodeURIComponent(hash.slice('#token='.length));
  if (token) localStorage.setItem(TOKEN_KEY, token);
  history.replaceState(null, '', `${location.pathname}${location.search}#profile`);
  return true;
}

async function loadProfile() {
  const card = $('#profileCard');
  const token = localStorage.getItem(TOKEN_KEY);
  if (!API || !token) {
    setLoginState(false);
    card.className = 'card empty';
    card.textContent = 'Войди через Steam, чтобы сайт подтянул твою статистику и поставил тебя в лидерборд.';
    return;
  }
  card.className = 'card';
  card.textContent = 'загружаю профиль…';
  try {
    const me = await api('/api/me');
    setLoginState(true);
    card.innerHTML = `
      <div class="who">
        ${me.avatar ? `<img src="${esc(me.avatar)}" alt="">` : ''}
        <div>
          <h3>${esc(me.persona || 'Игрок')}</h3>
          <div class="sub">SteamID64 ${esc(me.steamid)}</div>
        </div>
      </div>
      <div class="stats">
        <div class="stat"><b>${num(me.level)}</b><span>уровень Steam</span></div>
        <div class="stat"><b>${num(me.games)}</b><span>игр с ачивками</span></div>
        <div class="stat"><b>${num(me.hours)}</b><span>часов в Steam</span></div>
        <div class="stat"><b>${num(me.xp)}</b><span>очков COMPLETIONIST</span></div>
      </div>`;
  } catch (error) {
    localStorage.removeItem(TOKEN_KEY);
    setLoginState(false);
    card.className = 'card empty';
    card.textContent = 'Сессия истекла — войди через Steam заново.';
    toggleLogin(true);
  }
}

function toggleLogin(force) {
  const login = $('#loginBtn');
  if (!API) return;
  login.href = loginUrl();
}

/* ---------------------------------------------------------------- лидерборд */
let boardSort = 'level';

async function loadBoard(sort = boardSort) {
  boardSort = sort;
  const body = $('#boardBody');
  const hint = $('#boardHint');
  document.querySelectorAll('.board-controls .chip').forEach((chip) => {
    chip.classList.toggle('active', chip.dataset.sort === sort);
  });
  if (!API) {
    body.innerHTML = '<tr><td colspan="6" class="empty-row">лидерборд появится, когда бэкенд будет развёрнут</td></tr>';
    hint.textContent = '';
    return;
  }
  body.innerHTML = '<tr><td colspan="6" class="empty-row">загружаю…</td></tr>';
  try {
    const data = await api(`/api/leaderboard?sort=${encodeURIComponent(sort)}&limit=${CFG.boardLimit || 100}`);
    const rows = data.players || [];
    if (!rows.length) {
      body.innerHTML = '<tr><td colspan="6" class="empty-row">пока никто не вошёл — будь первым</td></tr>';
      hint.textContent = '';
      return;
    }
    body.innerHTML = rows
      .map(
        (p, i) => `<tr>
          <td class="rank">${i + 1}</td>
          <td><div class="who-cell">${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : ''}<span>${esc(p.persona || 'Игрок')}</span></div></td>
          <td class="num">${num(p.level)}</td>
          <td class="num">${num(p.games)}</td>
          <td class="num">${num(p.hours)}</td>
          <td class="num">${num(p.xp)}</td>
        </tr>`
      )
      .join('');
    hint.textContent = `Всего игроков: ${num(data.total ?? rows.length)}. Данные обновляются при каждом входе на сайт.`;
  } catch (error) {
    body.innerHTML = `<tr><td colspan="6" class="empty-row">лидерборд недоступен: ${esc(error.message)}</td></tr>`;
    hint.textContent = '';
  }
}

/* ---------------------------------------------------------------- старт */
function init() {
  loadRelease();
  const hadToken = consumeToken();
  toggleLogin();
  loadProfile().then(() => {
    if (hadToken) toast('Вошёл через Steam', '');
  });
  loadBoard('level');

  $('#logoutBtn')?.addEventListener('click', () => {
    localStorage.removeItem(TOKEN_KEY);
    setLoginState(false);
    loadProfile();
    toast('Вышел');
  });

  document.querySelectorAll('.board-controls .chip').forEach((chip) => {
    chip.addEventListener('click', () => loadBoard(chip.dataset.sort));
  });

  const login = $('#loginBtn');
  login?.addEventListener('click', (event) => {
    if (!API) {
      event.preventDefault();
      toast('Вход через Steam ещё не подключён', 'err');
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
