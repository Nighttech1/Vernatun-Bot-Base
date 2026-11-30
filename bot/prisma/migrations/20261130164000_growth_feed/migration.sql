BEGIN;
ALTER TABLE users ADD COLUMN growth_content_id text;

-- Kept locally, including after delivery, so a backfill or retry has the same payload.
CREATE TABLE growth_events (
  id text PRIMARY KEY, user_id text NOT NULL, kind text NOT NULL,
  occurred_at timestamp(3) NOT NULL, content_id text,
  delivered_at timestamp(3)
);
CREATE INDEX growth_events_pending ON growth_events (delivered_at, occurred_at, id);

-- Both the mini app and the Telegram calendar write to bookings, in separate processes.
CREATE FUNCTION record_growth_booking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  meeting timestamp(3);
  ref text;
  key text := NEW.user_id || ':' || NEW.event_id;
BEGIN
  SELECT start_at INTO meeting FROM events WHERE id = NEW.event_id AND source_id IS NOT NULL;
  IF meeting IS NULL THEN RETURN NEW; END IF;
  SELECT growth_content_id INTO ref FROM users WHERE id = NEW.user_id;
  IF NEW.status = 'confirmed' THEN
    INSERT INTO growth_events(id,user_id,kind,occurred_at,content_id)
    VALUES ('r:' || key, NEW.user_id, 'registration', NEW.reserved_at, ref)
    ON CONFLICT (id) DO NOTHING;
  END IF;
  IF NEW.attended_at IS NOT NULL THEN
    INSERT INTO growth_events(id,user_id,kind,occurred_at,content_id)
    SELECT 'a:' || key, NEW.user_id, 'attendance', meeting, content_id
    FROM growth_events WHERE id = 'r:' || key
    ON CONFLICT (id) DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER bookings_growth_feed AFTER INSERT OR UPDATE OF status, attended_at
ON bookings FOR EACH ROW EXECUTE FUNCTION record_growth_booking();

-- First export of existing records uses their actual timestamps and never guesses the originating post.
INSERT INTO growth_events(id,user_id,kind,occurred_at)
SELECT 'r:' || b.user_id || ':' || b.event_id, b.user_id, 'registration', b.reserved_at
FROM bookings b JOIN events e ON e.id = b.event_id
WHERE e.source_id IS NOT NULL AND (b.status = 'confirmed' OR b.attended_at IS NOT NULL OR b.cancelled_at IS NOT NULL)
ON CONFLICT (id) DO NOTHING;
INSERT INTO growth_events(id,user_id,kind,occurred_at)
SELECT 'a:' || b.user_id || ':' || b.event_id, b.user_id, 'attendance', e.start_at
FROM bookings b JOIN events e ON e.id = b.event_id
WHERE e.source_id IS NOT NULL AND b.attended_at IS NOT NULL
ON CONFLICT (id) DO NOTHING;
COMMIT;
