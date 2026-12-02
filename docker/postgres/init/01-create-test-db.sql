-- Runs once, when the Postgres volume is first created.
-- Tests use their own database so they never touch your development data.
CREATE DATABASE jsk_crm_test;
