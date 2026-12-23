CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS game_rooms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code varchar(8) NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'playing', 'finished')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS game_players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
  display_name varchar(24) NOT NULL,
  seat smallint NOT NULL CHECK (seat BETWEEN 0 AND 4),
  is_host boolean NOT NULL DEFAULT false,
  token_hash char(64) NOT NULL UNIQUE,
  joined_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (room_id, seat)
);

CREATE TABLE IF NOT EXISTS game_snapshots (
  room_id uuid PRIMARY KEY REFERENCES game_rooms(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by uuid REFERENCES game_players(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS turn_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  room_id uuid NOT NULL REFERENCES game_rooms(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES game_players(id) ON DELETE SET NULL,
  snapshot_version integer NOT NULL,
  event_type text NOT NULL,
  event_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE game_snapshots ALTER COLUMN state SET DEFAULT '{}'::jsonb;

DO $$
DECLARE
  constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'turn_history'::regclass
       AND contype = 'c'
       AND pg_get_constraintdef(oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE turn_history DROP CONSTRAINT %I', constraint_name);
  END LOOP;

  ALTER TABLE turn_history
    ADD CONSTRAINT turn_history_event_type_format_check
    CHECK (event_type ~ '^[a-z][a-z0-9_]{0,63}$');
END
$$;

UPDATE game_snapshots AS snapshot
   SET state = '{}'::jsonb
  FROM game_rooms AS room
 WHERE room.id = snapshot.room_id
   AND room.status = 'waiting'
   AND snapshot.state <> '{}'::jsonb;

CREATE INDEX IF NOT EXISTS game_players_room_seat_idx ON game_players(room_id, seat);
CREATE INDEX IF NOT EXISTS turn_history_room_created_idx ON turn_history(room_id, created_at DESC);
