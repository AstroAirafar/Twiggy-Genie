CREATE TABLE genie_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  title text NOT NULL DEFAULT 'New conversation',
  revision integer NOT NULL DEFAULT 0,
  state jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(id,owner_id)
);
CREATE INDEX genie_history ON genie_threads(owner_id,updated_at DESC);

CREATE TABLE genie_turns (
  thread_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  request_id uuid NOT NULL,
  revision integer NOT NULL,
  message text NOT NULL,
  result jsonb,
  metrics jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(thread_id,revision),
  UNIQUE(owner_id,request_id),
  FOREIGN KEY(thread_id,owner_id) REFERENCES genie_threads(id,owner_id) ON DELETE CASCADE
);
