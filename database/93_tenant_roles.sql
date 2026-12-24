-- Stage D — Phase 11: database roles for the API.
--
-- rman_app    — the role the API uses for normal requests. Not a superuser,
--               cannot bypass RLS, owns nothing.
-- rman_system — the role for the few cross-tenant paths (login, token refresh,
--               public tenant lookup, schedulers). Not a superuser, may bypass
--               RLS.
--
-- Passwords come from the environment when this migration runs:
--   RMAN_APP_PASSWORD
--   RMAN_SYSTEM_PASSWORD
-- They are never written in the repository. The migration is idempotent: an
-- existing role gets its attributes and password set again to the env values.
-- No DDL rights are granted. Tables and sequences created later by the same
-- migration role inherit the same grants through ALTER DEFAULT PRIVILEGES.

\getenv rman_app_password RMAN_APP_PASSWORD
\getenv rman_system_password RMAN_SYSTEM_PASSWORD

\if :{?rman_app_password}
  SELECT (:'rman_app_password' = '') AS rman_app_pw_empty \gset
  \if :rman_app_pw_empty
    DO $$ BEGIN RAISE EXCEPTION 'RMAN_APP_PASSWORD is empty'; END $$;
  \endif
\else
  DO $$ BEGIN RAISE EXCEPTION 'RMAN_APP_PASSWORD is not set'; END $$;
\endif

\if :{?rman_system_password}
  SELECT (:'rman_system_password' = '') AS rman_system_pw_empty \gset
  \if :rman_system_pw_empty
    DO $$ BEGIN RAISE EXCEPTION 'RMAN_SYSTEM_PASSWORD is empty'; END $$;
  \endif
\else
  DO $$ BEGIN RAISE EXCEPTION 'RMAN_SYSTEM_PASSWORD is not set'; END $$;
\endif

SELECT format(
    'CREATE ROLE rman_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
    :'rman_app_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rman_app')
\gexec

SELECT format(
    'ALTER ROLE rman_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD %L',
    :'rman_app_password')
\gexec

SELECT format(
    'CREATE ROLE rman_system LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS PASSWORD %L',
    :'rman_system_password')
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rman_system')
\gexec

SELECT format(
    'ALTER ROLE rman_system WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS PASSWORD %L',
    :'rman_system_password')
\gexec

-- Neither role may own an object: an owner could alter or drop a table and
-- would bypass its policies.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
          FROM pg_class c
          JOIN pg_roles r ON r.oid = c.relowner
         WHERE r.rolname IN ('rman_app', 'rman_system')
    ) OR EXISTS (
        SELECT 1
          FROM pg_namespace n
          JOIN pg_roles r ON r.oid = n.nspowner
         WHERE r.rolname IN ('rman_app', 'rman_system')
    ) THEN
        RAISE EXCEPTION 'rman_app and rman_system must not own database objects';
    END IF;
END
$$;

-- Read and write data only. No CREATE on the schema, no TRUNCATE, no
-- REFERENCES, no TRIGGER. Sequence USAGE lets inserts use serial/identity keys.
GRANT USAGE ON SCHEMA public TO rman_app, rman_system;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rman_app, rman_system;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO rman_app, rman_system;

-- Future tables and sequences created by the role that runs the migrations
-- (the current role) get the same grants.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO rman_app, rman_system;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE ON SEQUENCES TO rman_app, rman_system;
