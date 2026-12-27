BEGIN;

INSERT INTO public.permissions (id, code) VALUES
    ('20000000-0000-4000-8000-000000000014', 'activity:readown'),
    ('20000000-0000-4000-8000-000000000015', 'activity:readall');

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT (SELECT id FROM public.roles WHERE name = mapping.role_name),
       (SELECT id FROM public.permissions WHERE code = mapping.permission_code)
FROM (VALUES
    ('ADMIN', 'activity:readall'),
    ('OPERATOR', 'activity:readown'),
    ('VIEWER', 'activity:readown')
) AS mapping(role_name, permission_code);

GRANT SELECT (resource_name_snapshot, actor_role_snapshot, environment_snapshot,
              previous_state, observed_state, requested_at, accepted_at, completed_at)
    ON TABLE public.audit_operations TO infrapilot_app;

COMMIT;
