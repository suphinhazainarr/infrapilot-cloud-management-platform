BEGIN;

CREATE TABLE public.roles (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    name TEXT NOT NULL CHECK (name ~ '^[A-Z][A-Z0-9_]*$'),
    CONSTRAINT roles_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX roles_name_key ON public.roles (name);

CREATE TABLE public.permissions (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    code TEXT NOT NULL CHECK (code ~ '^[a-z][a-z0-9]*:[a-z]+$'),
    CONSTRAINT permissions_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX permissions_code_key ON public.permissions (code);

CREATE TABLE public.user_roles (
    user_id UUID NOT NULL,
    role_id UUID NOT NULL,
    CONSTRAINT user_roles_pkey PRIMARY KEY (user_id, role_id),
    CONSTRAINT user_roles_user_id_fkey FOREIGN KEY (user_id)
        REFERENCES public.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT user_roles_role_id_fkey FOREIGN KEY (role_id)
        REFERENCES public.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX user_roles_role_id_idx ON public.user_roles (role_id);

CREATE TABLE public.role_permissions (
    role_id UUID NOT NULL,
    permission_id UUID NOT NULL,
    CONSTRAINT role_permissions_pkey PRIMARY KEY (role_id, permission_id),
    CONSTRAINT role_permissions_role_id_fkey FOREIGN KEY (role_id)
        REFERENCES public.roles (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT role_permissions_permission_id_fkey FOREIGN KEY (permission_id)
        REFERENCES public.permissions (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX role_permissions_permission_id_idx ON public.role_permissions (permission_id);

-- Fixed catalog IDs keep independent installations consistent.
INSERT INTO public.roles (id, name) VALUES
    ('10000000-0000-4000-8000-000000000001', 'ADMIN'),
    ('10000000-0000-4000-8000-000000000002', 'OPERATOR'),
    ('10000000-0000-4000-8000-000000000003', 'VIEWER');

INSERT INTO public.permissions (id, code) VALUES
    ('20000000-0000-4000-8000-000000000001', 'ec2:read'),
    ('20000000-0000-4000-8000-000000000002', 'ec2:start'),
    ('20000000-0000-4000-8000-000000000003', 'ec2:stop'),
    ('20000000-0000-4000-8000-000000000004', 'ec2:reboot'),
    ('20000000-0000-4000-8000-000000000005', 'rds:read'),
    ('20000000-0000-4000-8000-000000000006', 'rds:start'),
    ('20000000-0000-4000-8000-000000000007', 'rds:stop'),
    ('20000000-0000-4000-8000-000000000008', 'rds:reboot'),
    ('20000000-0000-4000-8000-000000000009', 'metrics:read'),
    ('20000000-0000-4000-8000-000000000010', 'users:read'),
    ('20000000-0000-4000-8000-000000000011', 'users:manage'),
    ('20000000-0000-4000-8000-000000000012', 'roles:assign'),
    ('20000000-0000-4000-8000-000000000013', 'resources:assign');

-- Explicit pairs only. A misspelled key yields NULL and aborts the transaction.
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM (VALUES
    ('ADMIN', 'ec2:read'),
    ('ADMIN', 'ec2:start'),
    ('ADMIN', 'ec2:stop'),
    ('ADMIN', 'ec2:reboot'),
    ('ADMIN', 'rds:read'),
    ('ADMIN', 'rds:start'),
    ('ADMIN', 'rds:stop'),
    ('ADMIN', 'rds:reboot'),
    ('ADMIN', 'metrics:read'),
    ('ADMIN', 'users:read'),
    ('ADMIN', 'users:manage'),
    ('ADMIN', 'roles:assign'),
    ('ADMIN', 'resources:assign'),
    ('OPERATOR', 'ec2:read'),
    ('OPERATOR', 'ec2:start'),
    ('OPERATOR', 'ec2:stop'),
    ('OPERATOR', 'ec2:reboot'),
    ('OPERATOR', 'rds:read'),
    ('OPERATOR', 'rds:start'),
    ('OPERATOR', 'rds:stop'),
    ('OPERATOR', 'rds:reboot'),
    ('OPERATOR', 'metrics:read'),
    ('VIEWER', 'ec2:read'),
    ('VIEWER', 'rds:read'),
    ('VIEWER', 'metrics:read')
) AS mapping(role_name, permission_code)
LEFT JOIN public.roles r ON r.name = mapping.role_name
LEFT JOIN public.permissions p ON p.code = mapping.permission_code;

COMMIT;
