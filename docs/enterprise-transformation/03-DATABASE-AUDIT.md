# Database Audit — Initial Pass
Date: 2026-12-05

## Verified
- PostgreSQL is the configured primary database; pg Pool is used.
- Migration runner applies sorted SQL files in individual transactions and stores full filenames in schema_migrations.
- 30 SQL migration files exist. Prefixes range 0001–0029, with two distinct files beginning 0026.
- Runner obtains advisory lock 727001.
- Pool maximum is 10 connections; transaction helpers set app.user_id, app.branch_id and app.roles.
- ALLOW_MOCK_DB controls mock mode.

## Findings
1. Duplicate 0026 prefix is not a filename-key collision because the ledger stores full filenames, but it is operationally ambiguous. Preserve applied history and append new migrations using the next unused prefix after checking the live ledger.
2. Migration runner sorts filenames but does not validate duplicate numeric prefixes or compare the checked-in set with live schema state.
3. Pool config sets ssl.rejectUnauthorized=false for DATABASE_URL. TLS is enabled but server certificate verification is disabled.
4. Pool max=10 is fixed; total connection budget across replicas/workers is undocumented.
5. RLS context helpers exist; every query path must be checked for correct context.
6. Ledger service suppresses errors from formal journal mirroring.
7. Existing documentation incorrectly says 25 migrations.

## Not verified
Live schema_migrations, schema drift, all constraints/indexes/triggers/RLS policies, backup restore, retention, encryption-at-rest, key rotation and concurrent transactions.

Never run destructive migrations against production during this audit. Use an isolated disposable PostgreSQL database.
