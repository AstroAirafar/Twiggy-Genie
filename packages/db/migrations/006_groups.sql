CREATE TABLE meal_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  host uuid NOT NULL REFERENCES identities(id),
  name text NOT NULL,
  phase text NOT NULL DEFAULT 'open' CHECK (phase IN ('open','closed','placed','cancelled')),
  version integer NOT NULL DEFAULT 1,
  invite_digest bytea UNIQUE,
  invite_until timestamptz,
  spending_limit integer CHECK (spending_limit > 0),
  order_id uuid UNIQUE REFERENCES orders(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((phase='placed') = (order_id IS NOT NULL))
);
CREATE TABLE group_members (
  group_id uuid REFERENCES meal_groups(id) ON DELETE CASCADE,
  actor uuid REFERENCES identities(id),
  nickname text NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  version integer NOT NULL DEFAULT 0,
  PRIMARY KEY(group_id,actor)
);
CREATE INDEX group_members_by_actor ON group_members(actor,group_id);
CREATE TABLE group_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL,
  actor uuid NOT NULL,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK(quantity > 0),
  UNIQUE(group_id,actor,dish_id),
  FOREIGN KEY(group_id,actor) REFERENCES group_members(group_id,actor) ON DELETE CASCADE
);
-- A group receipt can have the same dish on different people's lines.
ALTER TABLE order_items DROP CONSTRAINT order_items_order_id_dish_id_key;
ALTER TABLE order_items ADD UNIQUE(order_id,line_id);
ALTER TABLE order_previews ADD COLUMN group_id uuid REFERENCES meal_groups(id);
CREATE INDEX group_previews ON order_previews(group_id) WHERE group_id IS NOT NULL;

-- Wake subscribers after commit, including when cancellation came from the personal history page.
CREATE FUNCTION notify_group_delivery() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_notify('twiggy_group',id::text) FROM meal_groups WHERE order_id=NEW.order_id;
  RETURN NEW;
END $$;
CREATE TRIGGER group_delivery AFTER INSERT ON order_events FOR EACH ROW EXECUTE FUNCTION notify_group_delivery();
