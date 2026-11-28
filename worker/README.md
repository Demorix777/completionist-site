# Worker: вход через Steam и лидерборд

Cloudflare Worker + D1. Бесплатного тарифа хватает с запасом (100k запросов в день).

## Что делает

| Метод | Путь | Назначение |
|---|---|---|
| GET | `/api/health` | проверка живости |
| GET | `/api/login?return=<сайт>` | редирект на Steam OpenID |
| GET | `/api/callback` | проверка подписи Steam, запись игрока, выдача JWT |
| GET | `/api/me` | профиль по токену (заголовок `Authorization: Bearer`) |
| GET | `/api/leaderboard?sort=level\|games\|hours\|xp&limit=100` | таблица лидеров |
| POST | `/api/xp` `{"xp": 12345}` | заявка очков COMPLETIONIST |

Токен — подписанный JWT (HMAC-SHA256), живёт 30 дней. Куки не используются:
сайт на `github.io`, API на `workers.dev` — это разные сайты, и сторонние куки
браузеры режут. Поэтому токен возвращается в `#token=…` и лежит в localStorage.

## Развёртывание (один раз)

    cd worker
    npx wrangler login
    npx wrangler d1 create completionist          # скопировать database_id
    # вписать database_id в wrangler.toml
    npx wrangler d1 execute completionist --remote --file=schema.sql
    npx wrangler secret put STEAM_API_KEY         # ключ Steam Web API
    npx wrangler secret put JWT_SECRET            # openssl rand -hex 32
    npx wrangler deploy

После деплоя вписать адрес вида `https://completionist-api.<аккаунт>.workers.dev`
в `../config.js` → `apiBase` и закоммитить. В `wrangler.toml` → `ALLOWED_ORIGINS`
должен быть origin сайта (`https://demorix777.github.io`), иначе CORS и редирект
после входа будут отклонены.

## Проверка

    curl https://<worker>/api/health
    curl "https://<worker>/api/leaderboard?sort=level&limit=5"
    curl -X POST https://<worker>/api/xp -H "Authorization: Bearer <токен>" \
         -H "content-type: application/json" -d '{"xp": 1000}'

Локально: `npx wrangler dev --local` (D1 поднимается в `.wrangler/`), схему
применить `npx wrangler d1 execute completionist --local --file=schema.sql`.

## Что честно, а что заявка

`level`, `games`, `hours`, `persona`, `avatar` — берутся из Steam Web API при
каждом входе, их подделать нельзя. `xp` — заявка из приложения COMPLETIONIST
(оно считает очки локально), проверяется только верхняя граница
`games × 8000 + 5000`; в интерфейсе это подписано как «очки COMPLETIONIST».
