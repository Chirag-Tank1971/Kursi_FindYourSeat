-- Runs once, when the Postgres volume is first created.
-- A separate database for the integration test suite, so tests never touch dev data.
CREATE DATABASE kursi_test;
