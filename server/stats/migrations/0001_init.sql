-- Footage Sync usage statistics, schema 1 (docs/STATS_PAYLOAD.md).
-- Only the validated snapshot is stored. No address, User-Agent or other request data.

-- Latest snapshot of one installation for one UTC day (later sends that day overwrite it).
CREATE TABLE IF NOT EXISTS snapshots (
  install_id TEXT NOT NULL,
  day        TEXT NOT NULL,          -- "YYYY-MM-DD", the day sent by the plugin
  payload    TEXT NOT NULL,          -- normalised snapshot JSON
  PRIMARY KEY (install_id, day)
);
CREATE INDEX IF NOT EXISTS snapshots_day ON snapshots (day);

-- One row per installation: first and latest day with a snapshot.
CREATE TABLE IF NOT EXISTS installs (
  install_id TEXT PRIMARY KEY,
  first_day  TEXT NOT NULL,          -- first day sent by the plugin
  last_day   TEXT NOT NULL,          -- latest day sent by the plugin
  first_seen TEXT NOT NULL           -- server UTC date of the first accepted send (daily new-install limit)
);
CREATE INDEX IF NOT EXISTS installs_first_seen ON installs (first_seen);
