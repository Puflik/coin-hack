CREATE TABLE app_settings (
    name text PRIMARY KEY,
    value jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE wallets (
    address text PRIMARY KEY CHECK (address ~ '^0x[0-9a-f]{40}$'),
    member_id text UNIQUE,
    display_name text NOT NULL,
    group_name text NOT NULL DEFAULT '',
    joined_at timestamptz NOT NULL,
    UNIQUE (address, member_id)
);
--> statement-breakpoint
CREATE TABLE accounts (
    wallet_address text PRIMARY KEY REFERENCES wallets(address),
    login_normalized text NOT NULL UNIQUE,
    login_proof_hash bytea NOT NULL CHECK (octet_length(login_proof_hash) = 32),
    encrypted_keystore_json text NOT NULL
);
--> statement-breakpoint
CREATE TABLE operator_roles (
    wallet_address text PRIMARY KEY REFERENCES wallets(address),
    granted_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE sessions (
    token_hash bytea PRIMARY KEY,
    wallet_address text NOT NULL REFERENCES wallets(address),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX sessions_expires_idx ON sessions (expires_at);
--> statement-breakpoint
CREATE TABLE wallet_challenges (
    wallet_address text PRIMARY KEY,
    message text NOT NULL,
    expires_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE INDEX wallet_challenges_expires_idx ON wallet_challenges (expires_at);
--> statement-breakpoint
CREATE TABLE telegram_users (
    telegram_user_id bigint PRIMARY KEY,
    private_chat_id bigint NOT NULL UNIQUE,
    username_normalized text,
    last_seen_at timestamptz
);
--> statement-breakpoint
CREATE INDEX telegram_users_username_idx ON telegram_users (username_normalized);
--> statement-breakpoint
CREATE TABLE telegram_links (
    wallet_address text PRIMARY KEY REFERENCES wallets(address),
    telegram_user_id bigint NOT NULL UNIQUE REFERENCES telegram_users(telegram_user_id),
    linked_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE telegram_link_codes (
    id uuid PRIMARY KEY,
    wallet_address text NOT NULL UNIQUE REFERENCES wallets(address),
    telegram_user_id bigint NOT NULL REFERENCES telegram_users(telegram_user_id),
    code_mac bytea NOT NULL,
    attempts_left smallint NOT NULL DEFAULT 5 CHECK (attempts_left BETWEEN 0 AND 5),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz GENERATED ALWAYS AS (((created_at AT TIME ZONE 'UTC') + interval '5 minutes') AT TIME ZONE 'UTC') STORED,
    sent_at timestamptz
);
--> statement-breakpoint
CREATE INDEX telegram_link_codes_expires_idx ON telegram_link_codes (expires_at);
--> statement-breakpoint
CREATE TABLE telegram_link_rate_limits (
    scope text NOT NULL CHECK (scope IN ('wallet', 'telegram_user')),
    subject_key text NOT NULL,
    next_allowed_at timestamptz NOT NULL,
    PRIMARY KEY (scope, subject_key)
);
--> statement-breakpoint
CREATE TABLE attendance_reports (
    program_id integer NOT NULL CHECK (program_id >= 0),
    member_id text NOT NULL REFERENCES wallets(member_id),
    role smallint NOT NULL,
    intervals jsonb NOT NULL,
    signed_message text NOT NULL,
    signature text NOT NULL,
    seconds_by_session integer[] NOT NULL,
    total_seconds integer NOT NULL,
    expected_psh bigint NOT NULL,
    status text NOT NULL CHECK (status IN ('pending', 'paid', 'rejected', 'review')),
    status_reason text,
    submitted_at timestamptz NOT NULL,
    PRIMARY KEY (program_id, member_id)
);
--> statement-breakpoint
CREATE INDEX attendance_reports_member_idx ON attendance_reports (member_id);
--> statement-breakpoint
CREATE TABLE cases (
    id text PRIMARY KEY,
    wallet_address text NOT NULL REFERENCES wallets(address),
    topic text NOT NULL,
    source text NOT NULL,
    body text NOT NULL,
    reference text NOT NULL DEFAULT '',
    program_id integer,
    status text NOT NULL CHECK (status IN ('in_review', 'awaiting_approval', 'needs_review', 'already_paid', 'paying', 'approved', 'open', 'waiting_organizer', 'resolved', 'rejected')),
    active_revision_id uuid,
    manual_review_by text REFERENCES wallets(address),
    legacy_answer text,
    legacy_review jsonb,
    result_amount bigint,
    result_tx_hash text,
    created_at timestamptz NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX cases_wallet_created_idx ON cases (wallet_address, created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX cases_review_queue_idx ON cases (created_at DESC, id DESC) WHERE status = 'in_review' AND active_revision_id IS NOT NULL;
--> statement-breakpoint
CREATE TABLE case_revisions (
    id uuid PRIMARY KEY,
    case_id text NOT NULL REFERENCES cases(id),
    program_id integer NOT NULL,
    member_id text NOT NULL,
    report_signature text NOT NULL,
    confirmed_minutes integer[] NOT NULL,
    hourly_rate_psh bigint,
    expected_psh bigint NOT NULL,
    already_paid boolean NOT NULL,
    confirmed_by text NOT NULL REFERENCES wallets(address),
    confirmed_at timestamptz NOT NULL,
    UNIQUE (case_id, id),
    UNIQUE (program_id, member_id, id),
    FOREIGN KEY (program_id, member_id) REFERENCES attendance_reports(program_id, member_id)
);
--> statement-breakpoint
ALTER TABLE cases ADD FOREIGN KEY (id, active_revision_id) REFERENCES case_revisions(case_id, id);
--> statement-breakpoint
CREATE TABLE case_recommendations (
    revision_id uuid PRIMARY KEY REFERENCES case_revisions(id),
    outcome text NOT NULL CHECK (outcome IN ('recommend_payment', 'already_paid', 'needs_review')),
    source text NOT NULL,
    explanation text NOT NULL,
    model_explanation text,
    created_at timestamptz NOT NULL
);
--> statement-breakpoint
CREATE TABLE idempotency_keys (
    wallet_address text NOT NULL REFERENCES wallets(address),
    source text NOT NULL,
    request_key_hash bytea NOT NULL,
    payload_hash bytea NOT NULL,
    case_id text NOT NULL REFERENCES cases(id),
    PRIMARY KEY (wallet_address, source, request_key_hash)
);
--> statement-breakpoint
CREATE TABLE legacy_case_requests (
    request_hash bytea PRIMARY KEY,
    payload_hash bytea NOT NULL,
    case_id text NOT NULL REFERENCES cases(id)
);
--> statement-breakpoint
CREATE TABLE review_jobs (
    revision_id uuid PRIMARY KEY REFERENCES case_revisions(id),
    status text NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz,
    last_error text
);
--> statement-breakpoint
CREATE INDEX review_jobs_pending_idx ON review_jobs (next_attempt_at) WHERE status IN ('pending', 'running');
--> statement-breakpoint
CREATE TABLE payouts (
    program_id integer NOT NULL,
    member_id text NOT NULL,
    revision_id uuid,
    status text NOT NULL CHECK (status IN ('paying', 'confirmed', 'failed')),
    approved_by text REFERENCES wallets(address),
    approved_at timestamptz,
    evidence_hash bytea,
    tx_hash text UNIQUE,
    block_number bigint,
    amount_psh bigint,
    confirmed_at timestamptz,
    last_error text,
    PRIMARY KEY (program_id, member_id),
    FOREIGN KEY (program_id, member_id) REFERENCES attendance_reports(program_id, member_id),
    FOREIGN KEY (program_id, member_id, revision_id) REFERENCES case_revisions(program_id, member_id, id)
);
--> statement-breakpoint
CREATE INDEX payouts_paying_idx ON payouts (approved_at) WHERE status = 'paying';
