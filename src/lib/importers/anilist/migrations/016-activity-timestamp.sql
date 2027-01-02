-- Both v15 layouts have the same column order, but early databases called
-- the fourth column observed_at. Copy by position so either layout upgrades.
CREATE TABLE activity_history_v16 (
  account INTEGER NOT NULL,
  kind TEXT NOT NULL,
  identity TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (account, kind, identity)
) WITHOUT ROWID;

INSERT INTO activity_history_v16 (account, kind, identity, updated_at, payload)
SELECT * FROM activity_history;
DROP TABLE activity_history;
ALTER TABLE activity_history_v16 RENAME TO activity_history;
