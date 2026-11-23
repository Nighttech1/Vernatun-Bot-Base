BEGIN;
ALTER TABLE events ADD COLUMN source_id text UNIQUE, ADD COLUMN broadcast_id text UNIQUE,
  ADD COLUMN booking_closed boolean NOT NULL DEFAULT false, ADD COLUMN fee_mode text,
  ALTER COLUMN max_capacity DROP NOT NULL, ALTER COLUMN price DROP NOT NULL;
ALTER TABLE bookings ADD COLUMN channel text, ADD COLUMN attended_at timestamp(3);
CREATE TABLE calendar_sync (id integer PRIMARY KEY, revision text NOT NULL, updated_at timestamp(3) NOT NULL);
CREATE TABLE calendar_visits (key text PRIMARY KEY, channel text NOT NULL, created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX calendar_visits_channel_created_at_idx ON calendar_visits(channel, created_at);
ALTER TABLE bookings ADD COLUMN reserved_at timestamp(3);
UPDATE bookings SET reserved_at = created_at;
ALTER TABLE bookings ALTER COLUMN reserved_at SET DEFAULT CURRENT_TIMESTAMP, ALTER COLUMN reserved_at SET NOT NULL;
CREATE TABLE registration_actions (
  id text PRIMARY KEY, event_id text NOT NULL REFERENCES events(id) ON DELETE CASCADE ON UPDATE CASCADE,
  action text NOT NULL, channel text NOT NULL, created_at timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX registration_actions_action_created_at_idx ON registration_actions(action, created_at);
CREATE INDEX registration_actions_event_id_created_at_idx ON registration_actions(event_id, created_at);
COMMIT;
