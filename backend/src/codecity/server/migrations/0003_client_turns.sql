-- Until when the jobs a client submitted count as its share of the worker. `jobs.earlier` is
-- counted from this, and not from `tat`, which recovers faster than jobs are done.
ALTER TABLE rate_limits ADD COLUMN busy_until timestamptz NOT NULL DEFAULT now();
