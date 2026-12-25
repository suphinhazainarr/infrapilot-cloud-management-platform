-- The official image runs this file as infrapilot_admin on an empty volume only.
\set ON_ERROR_STOP on
\set VERBOSITY terse
\getenv migration_password MIGRATION_PASSWORD
\getenv app_password APP_PASSWORD

CREATE DATABASE infrapilot_shadow;

BEGIN;
-- Keep password-bearing statements out of the initialization logs.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_duration_sample = -1;

CREATE ROLE infrapilot_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS PASSWORD :'migration_password';
CREATE ROLE infrapilot_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE
  NOREPLICATION NOBYPASSRLS PASSWORD :'app_password';
\unset migration_password
\unset app_password

-- Remove inherited CONNECT and TEMPORARY before granting access by role.
REVOKE ALL ON DATABASE postgres, template1, infrapilot, infrapilot_shadow FROM PUBLIC;
GRANT CONNECT ON DATABASE infrapilot TO infrapilot_migrator, infrapilot_app;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO infrapilot_migrator;
GRANT USAGE ON SCHEMA public TO infrapilot_app;
-- SELECT 1 needs no table grants. Future migrations must grant access explicitly.
ALTER DEFAULT PRIVILEGES FOR ROLE infrapilot_migrator REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE infrapilot_migrator REVOKE USAGE ON TYPES FROM PUBLIC;

-- Prisma may recreate schemas in the shadow database during development.
GRANT CONNECT, CREATE ON DATABASE infrapilot_shadow TO infrapilot_migrator;
COMMIT;

\connect infrapilot_shadow
REVOKE ALL ON SCHEMA public FROM PUBLIC;
ALTER SCHEMA public OWNER TO infrapilot_migrator;
