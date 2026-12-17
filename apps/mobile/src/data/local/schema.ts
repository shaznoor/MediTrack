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
];
