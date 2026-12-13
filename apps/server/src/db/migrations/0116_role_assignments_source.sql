-- user_role_assignments is the source of a user's roles. users.roles is a copy of the assignments in force today,
-- kept for SQL filters and listings. Writing users.roles is still allowed: it is turned into assignments, so both
-- paths end in the same rows.

INSERT INTO role_catalog (code, name_ar, name_en, is_system) VALUES
  ('data_protection_officer', 'مسؤول حماية البيانات', 'Data Protection Officer', true),
  ('internal_auditor', 'المراجع الداخلي', 'Internal Auditor', true),
  ('admin_director', 'المدير الإداري', 'Administrative Director', true),
  ('facility_engineer', 'مهندس المرافق', 'Facility Engineer', true),
  ('services_supervisor', 'مشرف الخدمات', 'Services Supervisor', true),
  ('security_officer', 'مسؤول الأمن', 'Security Officer', true)
ON CONFLICT (code) DO NOTHING;

-- Existing accounts. users.roles is what has been enforced until now, so it wins over assignments that disagree:
-- a role removed from the account ends its assignment, and a role with no assignment gets one. A role held only
-- through a future or expired assignment gets none, so it drops off the account until the assignment is in force.
UPDATE user_role_assignments a
   SET status = 'ended', ends_at = GREATEST(a.starts_at, LEAST(COALESCE(a.ends_at, CURRENT_DATE), CURRENT_DATE))
  FROM role_catalog r, users u
 WHERE r.id = a.role_id AND u.id = a.user_id AND a.status = 'active'
   AND a.starts_at <= CURRENT_DATE AND (a.ends_at IS NULL OR a.ends_at >= CURRENT_DATE)
   AND NOT (r.code::text = ANY(u.roles::text[]));

INSERT INTO user_role_assignments (user_id, role_id)
SELECT DISTINCT u.id, r.id
  FROM users u
 CROSS JOIN LATERAL unnest(u.roles) AS held(code)
  JOIN role_catalog r ON r.code = held.code
 WHERE NOT EXISTS (SELECT 1 FROM user_role_assignments a
                    WHERE a.user_id = u.id AND a.role_id = r.id AND a.status <> 'ended');

-- The roles in force now: the cached order is kept, codes unknown to the catalog are left alone.
CREATE OR REPLACE FUNCTION effective_user_roles(p_user int) RETURNS text[] LANGUAGE sql STABLE AS $$
  WITH cached AS (
    SELECT held.code::text AS code, held.ord
      FROM users u CROSS JOIN LATERAL unnest(u.roles) WITH ORDINALITY AS held(code, ord)
     WHERE u.id = p_user
  ), assigned AS (
    SELECT r.code::text AS code, MIN(a.id) AS first_id
      FROM user_role_assignments a JOIN role_catalog r ON r.id = a.role_id
     WHERE a.user_id = p_user AND a.status = 'active'
       AND a.starts_at <= CURRENT_DATE AND (a.ends_at IS NULL OR a.ends_at >= CURRENT_DATE)
     GROUP BY r.code
  )
  SELECT COALESCE(array_agg(code ORDER BY grp, pos), '{}') FROM (
    SELECT c.code, 0 AS grp, MIN(c.ord) AS pos FROM cached c
     WHERE c.code IN (SELECT code FROM assigned) OR NOT EXISTS (SELECT 1 FROM role_catalog r WHERE r.code = c.code)
     GROUP BY c.code
    UNION ALL
    SELECT s.code, 1, s.first_id FROM assigned s WHERE s.code NOT IN (SELECT code FROM cached)
  ) roles
$$;

CREATE OR REPLACE FUNCTION refresh_user_roles(p_user int) RETURNS void LANGUAGE sql AS $$
  UPDATE users SET roles = effective_user_roles(p_user)
   WHERE id = p_user AND roles::text[] IS DISTINCT FROM effective_user_roles(p_user)
$$;

CREATE OR REPLACE FUNCTION trg_assignment_refresh_roles() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refresh_user_roles(CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS refresh_roles ON user_role_assignments;
CREATE TRIGGER refresh_roles AFTER INSERT OR UPDATE OR DELETE ON user_role_assignments
  FOR EACH ROW EXECUTE FUNCTION trg_assignment_refresh_roles();

CREATE OR REPLACE FUNCTION trg_user_roles_to_assignments() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  before_roles text[] := CASE WHEN TG_OP = 'UPDATE' THEN OLD.roles::text[] ELSE '{}' END;
BEGIN
  UPDATE user_role_assignments a
     SET status = 'ended', ends_at = GREATEST(a.starts_at, LEAST(COALESCE(a.ends_at, CURRENT_DATE), CURRENT_DATE))
    FROM role_catalog r
   WHERE r.id = a.role_id AND a.user_id = NEW.id AND a.status = 'active'
     AND a.starts_at <= CURRENT_DATE AND (a.ends_at IS NULL OR a.ends_at >= CURRENT_DATE)
     AND r.code::text = ANY(before_roles) AND NOT (r.code::text = ANY(NEW.roles::text[]));

  INSERT INTO user_role_assignments (user_id, role_id)
  SELECT NEW.id, r.id FROM role_catalog r
   WHERE r.code::text = ANY(NEW.roles::text[]) AND NOT (r.code::text = ANY(before_roles))
     AND NOT EXISTS (SELECT 1 FROM user_role_assignments a
                      WHERE a.user_id = NEW.id AND a.role_id = r.id AND a.status = 'active'
                        AND a.starts_at <= CURRENT_DATE AND (a.ends_at IS NULL OR a.ends_at >= CURRENT_DATE));
  RETURN NULL;
END $$;

-- Only direct writes: the refresh above runs nested inside a trigger and must not come back here.
DROP TRIGGER IF EXISTS roles_to_assignments ON users;
CREATE TRIGGER roles_to_assignments AFTER INSERT OR UPDATE OF roles ON users
  FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION trg_user_roles_to_assignments();

SELECT refresh_user_roles(id) FROM users;
