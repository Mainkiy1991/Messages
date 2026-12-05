CREATE TABLE push_subscriptions (
  device_id text PRIMARY KEY REFERENCES devices(device_id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE CHECK (char_length(endpoint) <= 2048),
  p256dh text NOT NULL CHECK (char_length(p256dh) <= 128),
  auth text NOT NULL CHECK (char_length(auth) <= 64),
  lang text NOT NULL CHECK (lang IN ('ru', 'en', 'uk')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX push_subscriptions_user_id_idx ON push_subscriptions(user_id);

CREATE OR REPLACE FUNCTION delete_push_subscription_on_revoke()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM push_subscriptions WHERE device_id = NEW.device_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER devices_revoke_push
AFTER UPDATE OF revoked_at ON devices
FOR EACH ROW
WHEN (NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION delete_push_subscription_on_revoke();
