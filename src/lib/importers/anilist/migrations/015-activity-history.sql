-- A list refresh deletes list entries. Historical evidence must survive it.
CREATE TABLE activity_history (
  account INTEGER NOT NULL,
  kind TEXT NOT NULL,
  identity TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  payload TEXT NOT NULL,
  PRIMARY KEY (account, kind, identity)
) WITHOUT ROWID;

-- Partial scans belong to this device. Only publish coverage on completion.
CREATE TABLE activity_checkpoint (
  account INTEGER PRIMARY KEY,
  cursor TEXT NOT NULL
);
