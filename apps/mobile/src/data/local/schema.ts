/**
 * The database on the phone: one file per account (docs/PHASE_6_GATE2_DESIGN.md §3).
 *
 * Entry n takes a file from version n to n + 1. Each runs in one transaction
 * together with its version number. Never change an entry that has shipped: add
 * another. Dates are YYYY-MM-DD, times HH:MM, instants ISO 8601 and booleans 0 or 1.
 */
export const MIGRATIONS: readonly string[] = [
  `
-- Every statement runs inside one BEGIN IMMEDIATE … COMMIT, with user_version set last.
CREATE TABLE meta (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  owner_id          TEXT NOT NULL UNIQUE CHECK (length(owner_id) = 36),
  created_at        TEXT NOT NULL,
  initial_sync_at   TEXT,              -- null = first download not finished: reads say "not loaded yet"
  pull_cursor       TEXT,              -- server time of the last applied pull, stored as received
  last_full_pull_at TEXT,
  last_sync_at      TEXT               -- last run that finished with nothing left to send
) STRICT;

CREATE TABLE profile (
  owner_id                       TEXT PRIMARY KEY REFERENCES meta (owner_id),
  display_name                   TEXT,
  avatar_url                     TEXT,
  home_timezone                  TEXT NOT NULL,
  timezone_mode                  TEXT NOT NULL CHECK (timezone_mode IN ('home', 'device')),
  locale                         TEXT NOT NULL,
  show_med_name_on_notifications INTEGER NOT NULL CHECK (show_med_name_on_notifications IN (0, 1)),
  grace_window_minutes           INTEGER NOT NULL CHECK (grace_window_minutes BETWEEN 1 AND 1440),
  app_role                       TEXT NOT NULL CHECK (app_role IN ('user', 'admin')),
  onboarding_completed_at        TEXT,
  version                        INTEGER NOT NULL,
  deleted_at                     TEXT,
  created_at                     TEXT NOT NULL,
  updated_at                     TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE medications (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id = lower(id)),
  user_id        TEXT NOT NULL REFERENCES meta (owner_id),
  name           TEXT NOT NULL CHECK (length(name) <= 120 AND trim(name) <> ''),
  generic_name   TEXT CHECK (length(generic_name) <= 120),
  dosage_amount  REAL CHECK (dosage_amount > 0),
  dosage_unit    TEXT CHECK (length(dosage_unit) <= 20),
  form           TEXT CHECK (form IN ('tablet','capsule','liquid','inhaler','injection','patch',
                                      'drops','cream','other')),
  route          TEXT CHECK (route IN ('oral','sublingual','topical','transdermal','inhalation','injection',
                                       'ophthalmic','otic','nasal','rectal','vaginal','other')),
  instructions   TEXT CHECK (length(instructions) <= 500),
  color          TEXT,
  icon           TEXT CHECK (length(icon) <= 40),
  notes          TEXT CHECK (length(notes) <= 1000),
  start_date     TEXT CHECK (start_date IS date(start_date)),
  end_date       TEXT CHECK (end_date IS date(end_date)),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  deleted_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  -- sync
  base_version   INTEGER CHECK (base_version >= 1),  -- server version last seen; null = never confirmed
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_revision INTEGER NOT NULL DEFAULT 1 CHECK (local_revision >= 1),
  changed_at     TEXT NOT NULL,                      -- phone time of the last local change
  CHECK (end_date >= start_date),
  CHECK ((base_version IS NULL) = (base_json IS NULL))
) STRICT;

CREATE TABLE medication_schedules (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id = lower(id)),
  medication_id  TEXT NOT NULL REFERENCES medications (id),
  user_id        TEXT NOT NULL REFERENCES meta (owner_id),
  frequency_type TEXT NOT NULL CHECK (frequency_type IN ('daily', 'weekly', 'interval_days')),
  interval_days  INTEGER CHECK (interval_days BETWEEN 1 AND 90),
  days_of_week   TEXT CHECK (days_of_week IS NULL OR
                   (json_valid(days_of_week) AND json_array_length(days_of_week) BETWEEN 1 AND 7)),
  timezone_mode  TEXT NOT NULL CHECK (timezone_mode IN ('home', 'device')),
  timezone       TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  start_date     TEXT NOT NULL CHECK (start_date IS date(start_date)),
  end_date       TEXT CHECK (end_date IS date(end_date)),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  effective_from TEXT NOT NULL,
  deleted_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  -- sync: covers the schedule and all its slots
  base_version   INTEGER CHECK (base_version >= 1),
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_revision INTEGER NOT NULL DEFAULT 1 CHECK (local_revision >= 1),
  changed_at     TEXT NOT NULL,
  CHECK (end_date >= start_date),
  CHECK ((interval_days IS NOT NULL) = (frequency_type = 'interval_days')
     AND (days_of_week IS NOT NULL) = (frequency_type = 'weekly')),
  CHECK ((base_version IS NULL) = (base_json IS NULL))
) STRICT;

CREATE TABLE schedule_slots (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id = lower(id)),
  schedule_id    TEXT NOT NULL REFERENCES medication_schedules (id),
  user_id        TEXT NOT NULL REFERENCES meta (owner_id),
  local_time     TEXT NOT NULL CHECK (local_time GLOB '[0-2][0-9]:[0-5][0-9]' AND local_time < '24:00'),
  label          TEXT CHECK (length(label) <= 60),
  sort_order     INTEGER NOT NULL DEFAULT 0,
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  effective_from TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1,         -- the server's; the schedule's version is what is checked
  deleted_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE outbox (
  op_id            TEXT PRIMARY KEY NOT NULL,
  owner_id         TEXT NOT NULL REFERENCES meta (owner_id),
  entity_type      TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule')),
  entity_id        TEXT NOT NULL,
  medication_id    TEXT NOT NULL REFERENCES medications (id),  -- groups and orders related work
  operation        TEXT NOT NULL CHECK (operation IN ('CREATE','UPDATE','ARCHIVE','RESTORE','DELETE')),
  state            TEXT NOT NULL DEFAULT 'pending'
                     CHECK (state IN ('pending', 'in_flight', 'conflict', 'failed')),
  expected_version INTEGER,                                    -- null = the server has no such record
  -- The last request whose result isn't settled, frozen when it was sent.
  sent_step        TEXT CHECK (sent_step IN ('save', 'archive', 'delete')),
  sent_revision    INTEGER,
  sent_payload     TEXT CHECK (sent_payload IS NULL OR json_valid(sent_payload)),
  sent_at          TEXT,
  ever_sent        INTEGER NOT NULL DEFAULT 0 CHECK (ever_sent IN (0, 1)),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT,
  last_error       TEXT CHECK (last_error IN ('network','auth','permission','invalid','conflict',
                                              'unavailable','unknown')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (entity_type, entity_id),
  CHECK ((sent_at IS NULL) = (sent_payload IS NULL)
     AND (sent_at IS NULL) = (sent_revision IS NULL)
     AND (sent_at IS NULL) = (sent_step IS NULL)),
  CHECK (state <> 'in_flight' OR sent_at IS NOT NULL)
) STRICT;

CREATE TABLE conflicts (
  entity_type    TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule')),
  entity_id      TEXT NOT NULL,
  owner_id       TEXT NOT NULL REFERENCES meta (owner_id),
  medication_id  TEXT NOT NULL REFERENCES medications (id),
  kind           TEXT NOT NULL CHECK (kind IN ('both_edited', 'edited_here_deleted_there',
                                               'deleted_here_edited_there', 'second_schedule')),
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_json     TEXT NOT NULL CHECK (json_valid(local_json)),   -- mine when the conflict was found
  server_json    TEXT NOT NULL CHECK (json_valid(server_json)),  -- newest server version
  server_version INTEGER NOT NULL,
  detected_at    TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
) STRICT, WITHOUT ROWID;

-- The same two uniqueness rules as the server, plus indexes for the foreign keys.
CREATE UNIQUE INDEX schedules_one_current ON medication_schedules (medication_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX slots_one_per_time ON schedule_slots (schedule_id, local_time)
  WHERE is_active = 1 AND deleted_at IS NULL;
CREATE INDEX schedules_medication ON medication_schedules (medication_id);
CREATE INDEX slots_schedule ON schedule_slots (schedule_id);
CREATE INDEX outbox_medication ON outbox (medication_id);
CREATE INDEX conflicts_medication ON conflicts (medication_id);

-- The file can never change owner. With the foreign keys above, no row can belong to anyone else.
CREATE TRIGGER meta_owner_fixed BEFORE UPDATE OF owner_id ON meta
  WHEN NEW.owner_id <> OLD.owner_id BEGIN SELECT RAISE(ABORT, 'owner is fixed'); END;
`,
  // Version 2: plan history and dose records (docs/PHASE_7_DESIGN.md §6).
  `
-- Every plan that was in force, from the server or made here. Screens calculate
-- due and missed doses from these, never from the current schedule alone.
CREATE TABLE plan_revisions (
  row_id        INTEGER PRIMARY KEY,              -- order in which they were made here
  user_id       TEXT NOT NULL REFERENCES meta (owner_id),
  entity        TEXT NOT NULL CHECK (entity IN ('medication', 'schedule')),
  entity_id     TEXT NOT NULL,
  medication_id TEXT NOT NULL,                    -- no foreign key: history outlives the medication's row
  version       INTEGER,                          -- the server's; null = not sent yet
  part          INTEGER NOT NULL DEFAULT 0 CHECK (part BETWEEN 0 AND 100),
  valid_from    TEXT NOT NULL,
  zone          TEXT NOT NULL CHECK (length(zone) BETWEEN 1 AND 64),
  content       TEXT NOT NULL CHECK (json_valid(content)),
  local_revision INTEGER                          -- made here: the record's revision it belongs to
) STRICT;
CREATE UNIQUE INDEX plan_from_server ON plan_revisions (entity, entity_id, version, part) WHERE version IS NOT NULL;
CREATE INDEX plan_of_medication ON plan_revisions (medication_id, entity, entity_id);

-- What people recorded. The row shows the newest answer, sent or not.
CREATE TABLE dose_logs (
  occurrence_id        TEXT PRIMARY KEY NOT NULL CHECK (length(occurrence_id) = 36 AND occurrence_id = lower(occurrence_id)),
  user_id              TEXT NOT NULL REFERENCES meta (owner_id),
  medication_id        TEXT NOT NULL,
  schedule_slot_id     TEXT NOT NULL,
  scheduled_local_date TEXT NOT NULL CHECK (scheduled_local_date IS date(scheduled_local_date)),
  scheduled_local_time TEXT NOT NULL CHECK (scheduled_local_time GLOB '[0-2][0-9]:[0-5][0-9]' AND scheduled_local_time < '24:00'),
  timezone             TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  scheduled_at         TEXT NOT NULL,
  medication_name      TEXT NOT NULL CHECK (length(medication_name) <= 120 AND trim(medication_name) <> ''),
  dosage_amount        REAL CHECK (dosage_amount > 0),
  dosage_unit          TEXT CHECK (length(dosage_unit) <= 20),
  form                 TEXT CHECK (form IN ('tablet','capsule','liquid','inhaler','injection','patch','drops','cream','other')),
  slot_label           TEXT CHECK (length(slot_label) <= 60),
  status               TEXT NOT NULL CHECK (status IN ('taken', 'skipped', 'pending')),
  taken_at             TEXT,
  answered_at          TEXT NOT NULL,
  note                 TEXT CHECK (length(note) <= 500),
  version              INTEGER CHECK (version >= 1),   -- the server's; null = never confirmed
  CHECK ((status = 'taken') = (taken_at IS NOT NULL))
) STRICT;
CREATE INDEX doses_by_day ON dose_logs (scheduled_local_date, scheduled_at);
CREATE INDEX doses_by_medication ON dose_logs (medication_id, scheduled_local_date);

-- Confirmed rows are copies of the server's. Rows without a version are answers
-- given here that still wait, in the order of row_id; their id never changes.
CREATE TABLE dose_status_history (
  row_id        INTEGER PRIMARY KEY,
  answer_id     TEXT NOT NULL UNIQUE CHECK (length(answer_id) = 36),
  occurrence_id TEXT NOT NULL REFERENCES dose_logs (occurrence_id),
  version       INTEGER CHECK (version >= 1),
  from_status   TEXT,
  to_status     TEXT NOT NULL CHECK (to_status IN ('taken', 'skipped', 'pending')),
  from_taken_at TEXT,
  to_taken_at   TEXT,
  reason        TEXT NOT NULL CHECK (reason IN ('answer', 'correction', 'note', 'conflict')),
  not_kept      TEXT CHECK (not_kept IS NULL OR json_valid(not_kept)),
  keep          TEXT CHECK (keep IN ('mine', 'theirs')), -- a decision about a conflict, while it waits
  note          TEXT CHECK (length(note) <= 500),    -- only while waiting
  answered_at   TEXT NOT NULL,
  made_here     INTEGER NOT NULL CHECK (made_here IN (0, 1))
) STRICT;
CREATE UNIQUE INDEX history_versions ON dose_status_history (occurrence_id, version) WHERE version IS NOT NULL;

-- Calculated from plan_revisions, only to make screens fast. Never sent, can be
-- rebuilt at any time, and is when a plan from before now arrives.
CREATE TABLE due_doses (
  occurrence_id        TEXT PRIMARY KEY NOT NULL,
  medication_id        TEXT NOT NULL,
  schedule_slot_id     TEXT NOT NULL,
  scheduled_local_date TEXT NOT NULL,
  scheduled_local_time TEXT NOT NULL,
  timezone             TEXT NOT NULL,
  scheduled_at         TEXT NOT NULL,
  medication_name      TEXT NOT NULL,
  dosage_amount        REAL,
  dosage_unit          TEXT,
  form                 TEXT,
  slot_label           TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX due_by_day ON due_doses (scheduled_local_date, scheduled_at);
CREATE INDEX due_by_medication ON due_doses (medication_id, scheduled_local_date);

ALTER TABLE meta ADD COLUMN dose_position INTEGER NOT NULL DEFAULT 0;  -- last change number stored
ALTER TABLE meta ADD COLUMN doses_loaded_at TEXT;                      -- null = older history still on its way
ALTER TABLE meta ADD COLUMN tracking_from TEXT;                        -- nothing is missed before this
ALTER TABLE meta ADD COLUMN tracking_zone TEXT;
ALTER TABLE meta ADD COLUMN calculated_until TEXT;                     -- due_doses is complete up to here
ALTER TABLE meta ADD COLUMN calculated_zones TEXT;                     -- and was calculated with these zones

-- SQLite can't change a CHECK, so these two are rebuilt to accept doses. A dose
-- has no medication_id here, because it may outlive the medication's row.
CREATE TABLE outbox_2 (
  op_id            TEXT PRIMARY KEY NOT NULL,
  owner_id         TEXT NOT NULL REFERENCES meta (owner_id),
  entity_type      TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule', 'dose')),
  entity_id        TEXT NOT NULL,
  medication_id    TEXT REFERENCES medications (id),
  operation        TEXT NOT NULL CHECK (operation IN ('CREATE','UPDATE','ARCHIVE','RESTORE','DELETE')),
  state            TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'in_flight', 'conflict', 'failed')),
  expected_version INTEGER,
  sent_step        TEXT CHECK (sent_step IN ('save', 'archive', 'delete')),
  sent_revision    INTEGER,
  sent_payload     TEXT CHECK (sent_payload IS NULL OR json_valid(sent_payload)),
  sent_at          TEXT,
  ever_sent        INTEGER NOT NULL DEFAULT 0 CHECK (ever_sent IN (0, 1)),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT,
  last_error       TEXT CHECK (last_error IN ('network','auth','permission','invalid','conflict',
                                              'unavailable','unknown')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  sent_plans       TEXT CHECK (sent_plans IS NULL OR json_valid(sent_plans)), -- the plans that went with sent_payload
  UNIQUE (entity_type, entity_id),
  CHECK ((entity_type = 'dose') = (medication_id IS NULL)),
  CHECK ((sent_at IS NULL) = (sent_payload IS NULL)
     AND (sent_at IS NULL) = (sent_revision IS NULL)
     AND (sent_at IS NULL) = (sent_step IS NULL)),
  CHECK (state <> 'in_flight' OR sent_at IS NOT NULL)
) STRICT;
INSERT INTO outbox_2 (
  op_id, owner_id, entity_type, entity_id, medication_id, operation, state, expected_version,
  sent_step, sent_revision, sent_payload, sent_at, ever_sent, attempts, next_attempt_at, last_error, created_at, updated_at
) SELECT
  op_id, owner_id, entity_type, entity_id, medication_id, operation, state, expected_version,
  sent_step, sent_revision, sent_payload, sent_at, ever_sent, attempts, next_attempt_at, last_error, created_at, updated_at
FROM outbox;

CREATE TABLE conflicts_2 (
  entity_type    TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule', 'dose')),
  entity_id      TEXT NOT NULL,
  owner_id       TEXT NOT NULL REFERENCES meta (owner_id),
  medication_id  TEXT REFERENCES medications (id),
  kind           TEXT NOT NULL CHECK (kind IN ('both_edited', 'edited_here_deleted_there',
                                               'deleted_here_edited_there', 'second_schedule')),
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_json     TEXT NOT NULL CHECK (json_valid(local_json)),
  server_json    TEXT NOT NULL CHECK (json_valid(server_json)),
  server_version INTEGER NOT NULL,
  detected_at    TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id),
  CHECK ((entity_type = 'dose') = (medication_id IS NULL))
) STRICT, WITHOUT ROWID;
INSERT INTO conflicts_2 (
  entity_type, entity_id, owner_id, medication_id, kind, base_json, local_json, server_json, server_version, detected_at, updated_at
) SELECT
  entity_type, entity_id, owner_id, medication_id, kind, base_json, local_json, server_json, server_version, detected_at, updated_at
FROM conflicts;

-- Stops the upgrade, and so undoes all of it, if a single row is missing.
CREATE TABLE upgrade_check (ok INTEGER NOT NULL CHECK (ok = 1)) STRICT;
INSERT INTO upgrade_check SELECT (SELECT count(*) FROM outbox) = (SELECT count(*) FROM outbox_2);
INSERT INTO upgrade_check SELECT (SELECT count(*) FROM conflicts) = (SELECT count(*) FROM conflicts_2);
DROP TABLE upgrade_check;

DROP TABLE outbox;
ALTER TABLE outbox_2 RENAME TO outbox;
CREATE INDEX outbox_medication ON outbox (medication_id);
DROP TABLE conflicts;
ALTER TABLE conflicts_2 RENAME TO conflicts;
CREATE INDEX conflicts_medication ON conflicts (medication_id);
`,
];
