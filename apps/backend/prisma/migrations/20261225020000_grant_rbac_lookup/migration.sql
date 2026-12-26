BEGIN;
GRANT SELECT (id, name) ON TABLE public.roles TO infrapilot_app;
GRANT SELECT (id, code) ON TABLE public.permissions TO infrapilot_app;
GRANT SELECT (user_id, role_id) ON TABLE public.user_roles TO infrapilot_app;
GRANT SELECT (role_id, permission_id) ON TABLE public.role_permissions TO infrapilot_app;
COMMIT;
