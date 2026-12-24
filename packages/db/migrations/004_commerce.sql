CREATE TABLE carts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL UNIQUE REFERENCES identities(id) ON DELETE CASCADE,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  spend_limit double precision CHECK (spend_limit >= 0 AND spend_limit < 'Infinity'),
  inclusive boolean NOT NULL DEFAULT true,
  UNIQUE (id, owner_id)
);

CREATE TABLE cart_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id),
  quantity integer NOT NULL CHECK (quantity > 0),
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (cart_id, dish_id)
);

CREATE TABLE order_previews (
  confirmation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  cart_id uuid NOT NULL,
  cart_version integer NOT NULL,
  profile_version integer NOT NULL,
  snapshot jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '10 minutes'),
  second_token uuid UNIQUE,
  declined_at timestamptz,
  consumed_at timestamptz,
  FOREIGN KEY (cart_id, owner_id) REFERENCES carts(id, owner_id) ON DELETE CASCADE,
  UNIQUE (confirmation_id, owner_id),
  CHECK (declined_at IS NULL OR consumed_at IS NULL)
);
CREATE INDEX previews_cart_version ON order_previews(cart_id, cart_version);

CREATE TYPE order_state AS ENUM ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED');
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  confirmation_id uuid NOT NULL UNIQUE,
  FOREIGN KEY (confirmation_id, owner_id) REFERENCES order_previews(confirmation_id, owner_id) ON DELETE CASCADE,
  destination jsonb NOT NULL,
  total bigint NOT NULL CHECK (total > 0),
  eta_minutes integer NOT NULL CHECK (eta_minutes > 0),
  status order_state NOT NULL DEFAULT 'PLACED',
  placed_at timestamptz NOT NULL,
  next_status_at timestamptz,
  step_ms integer NOT NULL CHECK (step_ms > 0),
  CHECK ((status IN ('DELIVERED','CANCELLED')) = (next_status_at IS NULL))
);
CREATE INDEX orders_history ON orders(owner_id, placed_at DESC);
CREATE INDEX orders_pending ON orders(next_status_at) WHERE next_status_at IS NOT NULL;

CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  line_id uuid NOT NULL,
  position integer NOT NULL,
  dish_id text NOT NULL REFERENCES dishes(id),
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  dish_name text NOT NULL,
  restaurant_name text NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price integer NOT NULL CHECK (unit_price > 0),
  eta_minutes integer NOT NULL CHECK (eta_minutes > 0),
  PRIMARY KEY (order_id, position),
  UNIQUE (order_id, dish_id)
);

CREATE TABLE order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  status order_state NOT NULL,
  occurred_at timestamptz NOT NULL,
  UNIQUE (order_id, status)
);
