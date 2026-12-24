CREATE TYPE job_state AS ENUM ('queued', 'running', 'succeeded', 'failed');

CREATE TABLE cities (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner        text        NOT NULL,
    name         text        NOT NULL,
    repo_key     text        NOT NULL GENERATED ALWAYS AS (lower(owner || '/' || name)) STORED,
    sha          text        NOT NULL CHECK (sha ~ '^[0-9a-f]{40}$'),
    engine       text        NOT NULL,
    artifact     bytea       NOT NULL,
    raw_bytes    integer     NOT NULL,
    files        integer     NOT NULL,
    commits      integer     NOT NULL,
    first_commit bigint      NOT NULL,
    last_commit  bigint      NOT NULL,
    analysed_at  timestamptz NOT NULL DEFAULT now(),
    -- When this commit was last known to be the repository's HEAD.
    head_seen_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (repo_key, sha, engine)
);
-- Already gzipped, so a second compression by TOAST would only cost time.
ALTER TABLE cities ALTER COLUMN artifact SET STORAGE EXTERNAL;
CREATE INDEX cities_latest ON cities (repo_key, head_seen_at DESC);

CREATE TABLE jobs (
    id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    owner          text        NOT NULL,
    name           text        NOT NULL,
    repo_key       text        NOT NULL GENERATED ALWAYS AS (lower(owner || '/' || name)) STORED,
    state          job_state   NOT NULL DEFAULT 'queued',
    stage          text        NOT NULL DEFAULT 'queued',
    progress       real        NOT NULL DEFAULT 0,
    -- Counts claims and never goes down, which makes it the fencing token. `failures` is
    -- what the retry limit looks at: being handed back by a stopping worker is not a failure.
    attempt        integer     NOT NULL DEFAULT 0,
    failures       integer     NOT NULL DEFAULT 0,
    run_at         timestamptz NOT NULL DEFAULT now(),
    lease_until    timestamptz,
    worker         text,
    last_event_id  integer     NOT NULL DEFAULT 0,
    next_chunk_seq integer     NOT NULL DEFAULT 0,
    error_code     text,
    error_message  text,
    city_id        bigint      REFERENCES cities ON DELETE SET NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    finished_at    timestamptz,
    CHECK ((state = 'running') = (lease_until IS NOT NULL)),
    CHECK ((state = 'failed') = (error_code IS NOT NULL)),
    CHECK ((state IN ('succeeded', 'failed')) = (finished_at IS NOT NULL))
);
CREATE UNIQUE INDEX jobs_one_active_per_repo ON jobs (repo_key) WHERE state IN ('queued', 'running');
CREATE INDEX jobs_ready ON jobs (run_at) WHERE state = 'queued';
CREATE INDEX jobs_leases ON jobs (lease_until) WHERE state = 'running';
CREATE INDEX jobs_finished ON jobs (finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX jobs_city ON jobs (city_id) WHERE city_id IS NOT NULL;

CREATE TABLE job_events (
    job_id uuid    NOT NULL REFERENCES jobs ON DELETE CASCADE,
    id     integer NOT NULL,
    type   text    NOT NULL CHECK (type IN ('progress', 'chunk', 'retry', 'done', 'failed')),
    data   jsonb   NOT NULL,
    PRIMARY KEY (job_id, id)
);

CREATE TABLE chunks (
    job_id uuid    NOT NULL REFERENCES jobs ON DELETE CASCADE,
    seq    integer NOT NULL,
    data   bytea   NOT NULL,
    PRIMARY KEY (job_id, seq)
);
ALTER TABLE chunks ALTER COLUMN data SET STORAGE EXTERNAL;

-- Generic cell rate algorithm: one timestamp per client is the whole state.
CREATE TABLE rate_limits (
    client      bytea       PRIMARY KEY,
    tat         timestamptz NOT NULL
);
CREATE INDEX rate_limits_expired ON rate_limits (tat);

-- The update holds the job's row lock until commit, so events of one job become visible in
-- the order of their ids. A reader that remembers the last id it saw can never miss one.
CREATE FUNCTION append_event(p_job uuid, p_type text, p_data jsonb) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
    v_id integer;
BEGIN
    UPDATE jobs SET last_event_id = last_event_id + 1 WHERE id = p_job RETURNING last_event_id INTO STRICT v_id;
    INSERT INTO job_events (job_id, id, type, data) VALUES (p_job, v_id, p_type, p_data);
    PERFORM pg_notify('codecity_events', p_job::text);
END
$$;
