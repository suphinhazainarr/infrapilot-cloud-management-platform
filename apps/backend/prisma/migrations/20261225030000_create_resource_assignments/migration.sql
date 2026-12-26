BEGIN;

CREATE TYPE public.resource_type AS ENUM ('EC2', 'RDS');

CREATE TABLE public.managed_resources (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    aws_account_id TEXT NOT NULL CHECK (aws_account_id ~ '^[0-9]{12}$'),
    region TEXT NOT NULL CHECK (region = 'us-west-2'),
    resource_type public.resource_type NOT NULL,
    aws_resource_id TEXT NOT NULL,
    created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT managed_resources_pkey PRIMARY KEY (id),
    CONSTRAINT managed_resources_identity_check CHECK (
        (resource_type = 'EC2' AND aws_resource_id ~ '^i-([0-9a-f]{8}|[0-9a-f]{17})$') OR
        (resource_type = 'RDS' AND aws_resource_id ~ '^db-[A-Z0-9]{26}$')
    )
);
CREATE UNIQUE INDEX managed_resources_identity_key
    ON public.managed_resources (aws_account_id, region, resource_type, aws_resource_id);

CREATE TABLE public.user_resource_assignments (
    user_id UUID NOT NULL,
    resource_id UUID NOT NULL,
    assigned_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT user_resource_assignments_pkey PRIMARY KEY (user_id, resource_id),
    CONSTRAINT user_resource_assignments_user_id_fkey FOREIGN KEY (user_id)
        REFERENCES public.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT user_resource_assignments_resource_id_fkey FOREIGN KEY (resource_id)
        REFERENCES public.managed_resources (id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX user_resource_assignments_resource_id_idx ON public.user_resource_assignments (resource_id);

GRANT SELECT (id, aws_account_id, region, resource_type, aws_resource_id)
    ON TABLE public.managed_resources TO infrapilot_app;
GRANT SELECT (user_id, resource_id) ON TABLE public.user_resource_assignments TO infrapilot_app;

COMMIT;
