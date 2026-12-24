-- Previous releases did not record the lifetime at issue. Retire those
-- credentials once, without deleting the identities or their history.
ALTER TABLE bearer_tokens ADD COLUMN expires_at timestamptz;
UPDATE bearer_tokens SET expires_at = LEAST(created_at, now());
ALTER TABLE bearer_tokens ALTER COLUMN expires_at SET NOT NULL;
