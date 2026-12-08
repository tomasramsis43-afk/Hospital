-- Tamper evidence for audit_log and access_log.
-- The rows stay append-only (triggers from 0002). On top of that, every row is sealed into a
-- hash chain kept in a separate append-only table: seal_n = sha256(seal_(n-1) || row contents).
-- Editing or deleting a sealed row (for example by a superuser who switched the triggers off)
-- makes verify_audit_chain() fail at that row. Sealing runs outside the business transaction
-- so it never serialises the writers or adds lock waits to them.

CREATE TABLE IF NOT EXISTS audit_seal (
  seq BIGSERIAL PRIMARY KEY,
  source VARCHAR(20) NOT NULL CHECK (source IN ('audit_log', 'access_log')),
  row_id BIGINT NOT NULL,
  prev_hash BYTEA NOT NULL,
  row_hash BYTEA NOT NULL,
  sealed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (source, row_id)
);

DROP TRIGGER IF EXISTS audit_seal_append_only ON audit_seal;
CREATE TRIGGER audit_seal_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_seal
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

REVOKE UPDATE, DELETE, TRUNCATE ON audit_log, access_log, audit_seal FROM PUBLIC;

CREATE OR REPLACE FUNCTION audit_log_payload(a audit_log) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', 'audit_log', a.id::text, coalesce(a.actor_id::text, ''), a.action, a.entity,
    coalesce(a.entity_id, ''), coalesce(a.before_data::text, ''), coalesce(a.after_data::text, ''),
    coalesce(a.request_id, ''), coalesce(a.branch_id::text, ''),
    to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
$$;

CREATE OR REPLACE FUNCTION access_log_payload(a access_log) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT concat_ws('|', 'access_log', a.id::text, a.user_id::text, a.patient_id::text, a.context,
    coalesce(a.request_id, ''), to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
$$;

-- Seals rows that are not sealed yet, oldest first. A row from a transaction that commits late
-- is sealed on the next pass and takes the next place in the chain. Looks back over the last
-- 20000 ids unless p_full is true (a full pass is the repair for any row that was missed).
CREATE OR REPLACE FUNCTION seal_audit_log(p_limit integer DEFAULT 5000, p_full boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql AS $$
DECLARE
  prev bytea;
  nxt bytea;
  r record;
  n integer := 0;
  floor_audit bigint := 0;
  floor_access bigint := 0;
BEGIN
  PERFORM pg_advisory_xact_lock(727101);
  SELECT row_hash INTO prev FROM audit_seal ORDER BY seq DESC LIMIT 1;
  IF prev IS NULL THEN prev := sha256(convert_to('hospital-audit-chain-genesis', 'UTF8')); END IF;

  IF NOT p_full THEN
    SELECT coalesce(max(row_id), 0) - 20000 INTO floor_audit FROM audit_seal WHERE source = 'audit_log';
    SELECT coalesce(max(row_id), 0) - 20000 INTO floor_access FROM audit_seal WHERE source = 'access_log';
  END IF;

  FOR r IN
    SELECT * FROM (
      SELECT 'audit_log'::text AS source, a.id, audit_log_payload(a) AS payload, a.created_at
        FROM audit_log a
       WHERE a.id > floor_audit
         AND NOT EXISTS (SELECT 1 FROM audit_seal s WHERE s.source = 'audit_log' AND s.row_id = a.id)
      UNION ALL
      SELECT 'access_log'::text, l.id, access_log_payload(l), l.created_at
        FROM access_log l
       WHERE l.id > floor_access
         AND NOT EXISTS (SELECT 1 FROM audit_seal s WHERE s.source = 'access_log' AND s.row_id = l.id)
    ) u ORDER BY u.created_at, u.source, u.id LIMIT p_limit
  LOOP
    nxt := sha256(prev || convert_to(r.payload, 'UTF8'));
    INSERT INTO audit_seal (source, row_id, prev_hash, row_hash) VALUES (r.source, r.id, prev, nxt);
    prev := nxt;
    n := n + 1;
  END LOOP;
  RETURN n;
END $$;

-- Walks the chain from p_from_seq. Reports the first sealed row that was changed or removed,
-- a broken link between two seals, or rows that were never sealed (older than 10 minutes).
CREATE OR REPLACE FUNCTION verify_audit_chain(p_from_seq bigint DEFAULT 0)
RETURNS TABLE (ok boolean, checked bigint, broken_seq bigint, reason text, head_seq bigint, head_hash text)
LANGUAGE plpgsql STABLE AS $$
DECLARE
  s record;
  payload text;
  expected_prev bytea;
  n bigint := 0;
  hseq bigint;
  hhash bytea;
BEGIN
  SELECT x.seq, x.row_hash INTO hseq, hhash FROM audit_seal x ORDER BY x.seq DESC LIMIT 1;
  IF p_from_seq > 0 THEN
    SELECT x.row_hash INTO expected_prev FROM audit_seal x WHERE x.seq < p_from_seq ORDER BY x.seq DESC LIMIT 1;
  END IF;
  IF expected_prev IS NULL THEN
    expected_prev := sha256(convert_to('hospital-audit-chain-genesis', 'UTF8'));
  END IF;

  FOR s IN SELECT * FROM audit_seal x WHERE x.seq >= p_from_seq ORDER BY x.seq LOOP
    n := n + 1;
    IF s.prev_hash <> expected_prev THEN
      RETURN QUERY SELECT false, n, s.seq, 'chain link broken (a seal was removed or replaced)', hseq, encode(hhash, 'hex');
      RETURN;
    END IF;
    IF s.source = 'audit_log' THEN
      SELECT audit_log_payload(a) INTO payload FROM audit_log a WHERE a.id = s.row_id;
    ELSE
      SELECT access_log_payload(l) INTO payload FROM access_log l WHERE l.id = s.row_id;
    END IF;
    IF payload IS NULL THEN
      RETURN QUERY SELECT false, n, s.seq, format('%s row %s was deleted', s.source, s.row_id), hseq, encode(hhash, 'hex');
      RETURN;
    END IF;
    IF sha256(s.prev_hash || convert_to(payload, 'UTF8')) <> s.row_hash THEN
      RETURN QUERY SELECT false, n, s.seq, format('%s row %s was modified', s.source, s.row_id), hseq, encode(hhash, 'hex');
      RETURN;
    END IF;
    expected_prev := s.row_hash;
  END LOOP;

  IF EXISTS (SELECT 1 FROM audit_log a WHERE a.created_at < NOW() - interval '10 minutes'
              AND NOT EXISTS (SELECT 1 FROM audit_seal x WHERE x.source = 'audit_log' AND x.row_id = a.id))
     OR EXISTS (SELECT 1 FROM access_log l WHERE l.created_at < NOW() - interval '10 minutes'
              AND NOT EXISTS (SELECT 1 FROM audit_seal x WHERE x.source = 'access_log' AND x.row_id = l.id)) THEN
    RETURN QUERY SELECT false, n, NULL::bigint, 'rows older than 10 minutes are not sealed; run a full seal', hseq, encode(hhash, 'hex');
    RETURN;
  END IF;

  RETURN QUERY SELECT true, n, NULL::bigint, NULL::text, hseq, encode(hhash, 'hex');
END $$;
