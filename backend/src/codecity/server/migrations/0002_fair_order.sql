-- How many jobs the same client had submitted just before this one. The queue counts each of them
-- as waiting time still owed, so that one client with many jobs does not hold up all the others.
ALTER TABLE jobs ADD COLUMN earlier integer NOT NULL DEFAULT 0;
