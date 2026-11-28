/**
 * COMPLETIONIST API — Cloudflare Worker.
 *
 * Что умеет:
 *   GET  /api/health                    — проверка живости
 *   GET  /api/login?return=<url>        — редирект на Steam OpenID
 *   GET  /api/callback                  — проверка OpenID, выдача JWT, запись в D1
 *   GET  /api/me                        — профиль по токену (Bearer)
 *   GET  /api/leaderboard?sort&limit    — таблица лидеров
 *   POST /api/xp  {xp}                  — заявка очков COMPLETIONIST от приложения
 *
 * Секреты (wrangler secret put): STEAM_API_KEY, JWT_SECRET
 * Переменная окружения: ALLOWED_ORIGINS (через запятую)
 */

const STEAM_OPENID = 'https://steamcommunity.com/openid/login';
const STEAM_API = 'https://api.steampowered.com';
const JWT_TTL = 30 * 24 * 3600; // 30 дней
const MAX_XP_PER_GAME = 8000;
const MAX_XP_FLOOR = 5000;

/* ---------------------------------------------------------------- утилиты */
const enc = new TextEncoder();

function b64url(bytes) {
  let bin = '';
  for (const byte of new Uint8Array(bytes)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(text) {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((text.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function json(body, status = 200, origin = '') {
  return new Response(JSON.stringify(body), {
    status,
    headers: Object.assign(
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      corsHeaders(origin)
    ),
  });
}

function allowedOrigins(env) {
  return String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((v) => v.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

function corsHeaders(origin) {
  if (!origin) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
    'verify',
  ]);
}

async function signToken(payload, secret) {
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(body));
  return `${body}.${b64url(sig)}`;
}

async function verifyToken(token, secret) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const ok = await crypto.subtle.verify('HMAC', await hmacKey(secret), b64urlDecode(sig), enc.encode(body));
  if (!ok) return null;
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(b64urlDecode(body)));
  } catch {
    return null;
  }
  // steamid проверяет отдельно bearer(): у state-токена его нет и быть не должно.
  if (!payload || (payload.exp || 0) < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

async function bearer(request, env) {
  const header = request.headers.get('authorization') || '';
  if (!header.toLowerCase().startsWith('bearer ')) return null;
  const claims = await verifyToken(header.slice(7).trim(), env.JWT_SECRET);
  if (!claims || !claims.steamid) return null;
  return claims;
}

/* ---------------------------------------------------------------- Steam */
async function steamJson(path, params, key) {
  const query = new URLSearchParams(Object.assign({ key, format: 'json' }, params));
  const res = await fetch(`${STEAM_API}${path}?${query}`, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error(`Steam ответил HTTP ${res.status} на ${path}`);
  return res.json();
}

async function steamProfile(steamid, key) {
  const [summary, owned, level] = await Promise.all([
    steamJson('/ISteamUser/GetPlayerSummaries/v2/', { steamids: steamid }, key),
    steamJson('/IPlayerService/GetOwnedGames/v1/', { steamid, include_appinfo: 0, include_played_free_games: 1 }, key),
    steamJson('/IPlayerService/GetSteamLevel/v1/', { steamid }, key),
  ]);
  const player = ((summary.response || {}).players || [])[0] || {};
  const games = (owned.response || {}).games || [];
  const minutes = games.reduce((sum, g) => sum + (Number(g.playtime_forever) || 0), 0);
  return {
    persona: player.personaname || 'Игрок',
    avatar: player.avatarfull || player.avatarmedium || '',
    level: Number((level.response || {}).player_level) || 0,
    games: Number((owned.response || {}).game_count) || games.length || 0,
    hours: Math.round(minutes / 60),
  };
}

function isPublicProfile(player) {
  return Number(player.communityvisibilitystate || 0) === 3;
}

/* ---------------------------------------------------------------- запросы */
async function handleLogin(url, env) {
  const back = String(url.searchParams.get('return') || '');
  const origins = allowedOrigins(env);
  let backUrl;
  try {
    backUrl = new URL(back);
  } catch {
    return json({ error: 'Некорректный return' }, 400);
  }
  // Куда возвращать пользователя — только на свой сайт, иначе это открытый редирект.
  const backOrigin = backUrl.origin;
  if (origins.length && !origins.includes(backOrigin) && !backOrigin.startsWith('http://localhost')) {
    return json({ error: 'Этот домен не разрешён' }, 403);
  }

  const state = await signToken(
    { back: backUrl.toString(), nonce: crypto.randomUUID(), exp: Math.floor(Date.now() / 1000) + 600 },
    env.JWT_SECRET
  );
  const callback = `${url.origin}/api/callback?state=${encodeURIComponent(state)}`;
  const params = new URLSearchParams({
    'openid.ns': 'http://specs.openid.net/auth/2.0',
    'openid.mode': 'checkid_setup',
    'openid.return_to': callback,
    'openid.realm': url.origin,
    'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
    'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
  });
  return Response.redirect(`${STEAM_OPENID}?${params}`, 302);
}

async function handleCallback(url, env) {
  const state = await verifyToken(url.searchParams.get('state') || '', env.JWT_SECRET);
  if (!state) return json({ error: 'Состояние входа истекло — начни заново' }, 400);

  const params = new URLSearchParams(url.searchParams);
  if (params.get('openid.mode') !== 'id_res') return json({ error: 'Steam не подтвердил вход' }, 400);
  const claimed = params.get('openid.claimed_id') || '';
  const match = claimed.match(/\/id\/(\d{17})$/);
  if (!match) return json({ error: 'Steam не вернул SteamID64' }, 400);
  const steamid = match[1];

  // Проверка подписи ответа — обязательный шаг, без него вход подделывается.
  params.set('openid.mode', 'check_authentication');
  const check = await fetch(STEAM_OPENID, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
  const text = await check.text();
  if (!/is_valid\s*:\s*true/i.test(text)) return json({ error: 'Steam отверг подтверждение входа' }, 401);

  let profile;
  try {
    profile = await steamProfile(steamid, env.STEAM_API_KEY);
  } catch (error) {
    return json({ error: `Не удалось получить профиль: ${error.message}` }, 502);
  }

  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT INTO players (steamid, persona, avatar, level, games, hours, xp, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON CONFLICT(steamid) DO UPDATE SET
       persona = excluded.persona,
       avatar = excluded.avatar,
       level = excluded.level,
       games = excluded.games,
       hours = excluded.hours,
       last_seen = excluded.last_seen`
  )
    .bind(steamid, profile.persona, profile.avatar, profile.level, profile.games, profile.hours, now, now)
    .run();

  const token = await signToken({ steamid, exp: now + JWT_TTL }, env.JWT_SECRET);
  const back = new URL(state.back);
  back.hash = `token=${encodeURIComponent(token)}`;
  return Response.redirect(back.toString(), 302);
}

async function handleMe(request, env, origin) {
  const claims = await bearer(request, env);
  if (!claims) return json({ error: 'Нужен вход через Steam' }, 401, origin);
  const row = await env.DB.prepare('SELECT * FROM players WHERE steamid = ?').bind(claims.steamid).first();
  if (!row) return json({ error: 'Профиль не найден, войди заново' }, 404, origin);
  return json(
    {
      steamid: row.steamid,
      persona: row.persona,
      avatar: row.avatar,
      level: row.level,
      games: row.games,
      hours: row.hours,
      xp: row.xp,
      updated_at: row.last_seen,
    },
    200,
    origin
  );
}

const SORTS = {
  level: 'level DESC, games DESC',
  games: 'games DESC, level DESC',
  hours: 'hours DESC, level DESC',
  xp: 'xp DESC, level DESC',
};

async function handleLeaderboard(url, env, origin) {
  const sort = SORTS[url.searchParams.get('sort')] ? url.searchParams.get('sort') : 'level';
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
  const { results } = await env.DB.prepare(
    `SELECT steamid, persona, avatar, level, games, hours, xp FROM players ORDER BY ${SORTS[sort]} LIMIT ?`
  )
    .bind(limit)
    .all();
  const total = await env.DB.prepare('SELECT COUNT(*) AS n FROM players').first();
  return json({ sort, total: Number((total || {}).n) || 0, players: results || [] }, 200, origin);
}

async function handleXp(request, env, origin) {
  const claims = await bearer(request, env);
  if (!claims) return json({ error: 'Нужен вход через Steam' }, 401, origin);
  let payload;
  try {
    payload = await request.json();
  } catch {
    return json({ error: 'Нужен JSON' }, 400, origin);
  }
  const xp = Math.max(0, Math.trunc(Number(payload.xp) || 0));
  const row = await env.DB.prepare('SELECT games FROM players WHERE steamid = ?').bind(claims.steamid).first();
  if (!row) return json({ error: 'Профиль не найден' }, 404, origin);
  // Та же граница, что в приложении: больше игр × 8000 + 5000 невозможно.
  const cap = Number(row.games) * MAX_XP_PER_GAME + MAX_XP_FLOOR;
  if (xp > cap) return json({ error: `Очки выше предела для ${row.games} игр (${cap})` }, 422, origin);
  await env.DB.prepare('UPDATE players SET xp = ? WHERE steamid = ?').bind(xp, claims.steamid).run();
  return json({ ok: true, xp }, 200, origin);
}

/* ---------------------------------------------------------------- роутер */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('origin') || '';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    try {
      if (url.pathname === '/api/health') return json({ ok: true, service: 'completionist-api' }, 200, origin);
      if (url.pathname === '/api/login' && request.method === 'GET') return handleLogin(url, env);
      if (url.pathname === '/api/callback' && request.method === 'GET') return handleCallback(url, env);
      if (url.pathname === '/api/me' && request.method === 'GET') return handleMe(request, env, origin);
      if (url.pathname === '/api/leaderboard' && request.method === 'GET') return handleLeaderboard(url, env, origin);
      if (url.pathname === '/api/xp' && request.method === 'POST') return handleXp(request, env, origin);
      return json({ error: 'Не найдено' }, 404, origin);
    } catch (error) {
      return json({ error: `Внутренняя ошибка: ${error.message}` }, 500, origin);
    }
  },
};
