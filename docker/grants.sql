-- What the API and the worker may do, table by table. Applied after the migrations on every start,
-- in one transaction, so it always says exactly what is in force. A migration that adds a table,
-- or a column the services write to, needs a line here.
\set ON_ERROR_STOP on
BEGIN;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM codecity_api, codecity_worker;

-- The API queues jobs and reads results. It cannot publish a city or change how a job goes.
GRANT SELECT ON jobs, job_events, chunks, cities TO codecity_api;
GRANT INSERT (owner, name, earlier), UPDATE (last_event_id) ON jobs TO codecity_api;
GRANT INSERT ON job_events TO codecity_api;
GRANT SELECT, INSERT, UPDATE ON rate_limits TO codecity_api;

-- The worker runs jobs that others queued. It sees when a limit expires, but not whose it is.
GRANT SELECT, DELETE ON jobs TO codecity_worker;
GRANT UPDATE (state, stage, progress, attempt, failures, run_at, lease_until, worker, last_event_id,
              next_chunk_seq, error_code, error_message, city_id, finished_at) ON jobs TO codecity_worker;
GRANT SELECT, INSERT, DELETE ON job_events, chunks TO codecity_worker;
GRANT SELECT, INSERT, DELETE, UPDATE (head_seen_at) ON cities TO codecity_worker;
GRANT SELECT (tat), DELETE ON rate_limits TO codecity_worker;
COMMIT;
