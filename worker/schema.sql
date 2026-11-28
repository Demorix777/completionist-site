-- D1: таблица игроков для лидерборда.
-- Все поля, кроме xp, приходят из Steam Web API при входе и перезаписываются
-- при каждом новом входе. xp ставится заявкой из приложения (POST /api/xp).

CREATE TABLE IF NOT EXISTS players (
  steamid    TEXT PRIMARY KEY,
  persona    TEXT NOT NULL DEFAULT '',
  avatar     TEXT NOT NULL DEFAULT '',
  level      INTEGER NOT NULL DEFAULT 0,
  games      INTEGER NOT NULL DEFAULT 0,
  hours      INTEGER NOT NULL DEFAULT 0,
  xp         INTEGER NOT NULL DEFAULT 0,
  first_seen INTEGER NOT NULL DEFAULT 0,
  last_seen  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_players_level ON players(level DESC);
CREATE INDEX IF NOT EXISTS idx_players_games ON players(games DESC);
CREATE INDEX IF NOT EXISTS idx_players_hours ON players(hours DESC);
CREATE INDEX IF NOT EXISTS idx_players_xp    ON players(xp DESC);
