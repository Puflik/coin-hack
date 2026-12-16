ALTER TABLE telegram_links
  ADD COLUMN binding_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  ADD COLUMN subscriptions jsonb NOT NULL DEFAULT '{}'::jsonb;
--> statement-breakpoint
CREATE TABLE event_reviewers (
  program_id integer NOT NULL REFERENCES events(chain_program_id),
  binding_id uuid NOT NULL REFERENCES telegram_links(binding_id) ON DELETE CASCADE,
  assigned_by uuid NOT NULL REFERENCES admin_accounts(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (program_id, binding_id)
);
--> statement-breakpoint
CREATE TABLE case_resolutions (
  case_id text PRIMARY KEY REFERENCES cases(id),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 400),
  actor text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now()
);
