-- Every private record belongs to one identity, including users without login credentials.
CREATE TABLE identities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id text UNIQUE REFERENCES "user"(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('browser','evaluation')),
  CHECK ((kind = 'browser') = (auth_user_id IS NOT NULL)),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION register_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO identities (kind, auth_user_id) VALUES ('browser', NEW.id);
  RETURN NEW;
END $$;
CREATE TRIGGER create_identity AFTER INSERT ON "user"
  FOR EACH ROW EXECUTE FUNCTION register_identity();
INSERT INTO identities (kind, auth_user_id) SELECT 'browser', id FROM "user";

CREATE TABLE profiles (
  owner_id uuid PRIMARY KEY REFERENCES identities(id) ON DELETE CASCADE,
  address text, city city_name NOT NULL,
  lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lng double precision NOT NULL CHECK (lng BETWEEN -180 AND 180),
  estimated boolean NOT NULL, diet text NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
  allergens text[] NOT NULL CHECK (allergens <@ ARRAY['dairy','gluten','peanut','tree_nut','egg','soy','shellfish']),
  budget double precision CHECK (budget >= 0 AND budget < 'Infinity'),
  version integer NOT NULL DEFAULT 1
);

CREATE TABLE bearer_tokens (
  digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
  owner_id uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bearer_tokens_owner ON bearer_tokens(owner_id);
