BEGIN;

CREATE TYPE public.audit_action AS ENUM (
    'EC2_START', 'EC2_STOP', 'EC2_REBOOT', 'RDS_START', 'RDS_STOP', 'RDS_REBOOT'
);
CREATE TYPE public.audit_operation_status AS ENUM (
    'REQUESTED', 'IN_PROGRESS', 'ACCEPTED', 'SUCCEEDED', 'FAILED', 'UNKNOWN'
);

-- PostgreSQL requires a unique target over exactly the referenced columns.
CREATE UNIQUE INDEX managed_resources_audit_identity_key
    ON public.managed_resources (id, aws_account_id, region, resource_type, aws_resource_id);

CREATE TABLE public.audit_operations (
    id UUID NOT NULL DEFAULT gen_random_uuid(),
    request_id UUID NOT NULL DEFAULT gen_random_uuid(),
    idempotency_key UUID NOT NULL,
    actor_user_id UUID NOT NULL,
    actor_role_snapshot TEXT[] NOT NULL,
    managed_resource_id UUID NOT NULL,
    aws_account_id TEXT NOT NULL,
    region TEXT NOT NULL,
    resource_type public.resource_type NOT NULL,
    aws_resource_id TEXT NOT NULL,
    resource_name_snapshot VARCHAR(256),
    environment_snapshot VARCHAR(32) NOT NULL,
    action public.audit_action NOT NULL,
    status public.audit_operation_status NOT NULL DEFAULT 'REQUESTED',
    previous_state VARCHAR(64),
    observed_state VARCHAR(64),
    aws_request_id VARCHAR(128),
    error_code VARCHAR(64),
    error_message VARCHAR(512),
    requested_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    processing_started_at TIMESTAMPTZ(3),
    accepted_at TIMESTAMPTZ(3),
    completed_at TIMESTAMPTZ(3),
    updated_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT audit_operations_pkey PRIMARY KEY (id),
    CONSTRAINT audit_operations_request_id_key UNIQUE (request_id),
    CONSTRAINT audit_operations_actor_user_id_idempotency_key_key UNIQUE (actor_user_id, idempotency_key),
    CONSTRAINT audit_operations_actor_user_id_fkey FOREIGN KEY (actor_user_id)
        REFERENCES public.users (id) ON DELETE RESTRICT ON UPDATE RESTRICT,
    CONSTRAINT audit_operations_resource_fkey FOREIGN KEY
        (managed_resource_id, aws_account_id, region, resource_type, aws_resource_id)
        REFERENCES public.managed_resources (id, aws_account_id, region, resource_type, aws_resource_id)
        ON DELETE RESTRICT ON UPDATE RESTRICT,

    CONSTRAINT audit_operations_key_v4 CHECK (
        idempotency_key::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    ),
    -- Canonical nonempty sets in the same order as resolveAccess.
    CONSTRAINT audit_operations_roles CHECK (actor_role_snapshot IN (
        ARRAY['ADMIN'], ARRAY['OPERATOR'], ARRAY['VIEWER'],
        ARRAY['ADMIN','OPERATOR'], ARRAY['ADMIN','VIEWER'], ARRAY['OPERATOR','VIEWER'],
        ARRAY['ADMIN','OPERATOR','VIEWER']
    )),
    CONSTRAINT audit_operations_scope CHECK (
        aws_account_id ~ '^[0-9]{12}$' AND region = 'us-west-2' AND environment_snapshot = 'Development'
    ),
    CONSTRAINT audit_operations_target CHECK (
        (resource_type = 'EC2' AND aws_resource_id ~ '^i-([0-9a-f]{8}|[0-9a-f]{17})$'
            AND action IN ('EC2_START', 'EC2_STOP', 'EC2_REBOOT')) OR
        (resource_type = 'RDS' AND aws_resource_id ~ '^db-[A-Z0-9]{26}$'
            AND action IN ('RDS_START', 'RDS_STOP', 'RDS_REBOOT'))
    ),
    CONSTRAINT audit_operations_fields CHECK (
        (resource_name_snapshot IS NULL OR
            (resource_name_snapshot ~ '[^[:space:]]' AND resource_name_snapshot !~ '[[:cntrl:]]'))
        AND (previous_state IS NULL OR previous_state ~ '^[a-z0-9_-]+$')
        AND (observed_state IS NULL OR observed_state ~ '^[a-z0-9_-]+$')
        AND (aws_request_id IS NULL OR aws_request_id ~ '^[A-Za-z0-9_-]+$')
        AND (error_code IS NULL OR error_code ~ '^[A-Z][A-Z0-9_]*$')
        AND (error_message IS NULL OR
            (error_code IS NOT NULL AND error_message ~ '[^[:space:]]' AND error_message !~ '[[:cntrl:]]'))
    ),
    CONSTRAINT audit_operations_milestones CHECK (
        (status = 'REQUESTED') = (processing_started_at IS NULL)
        AND (status IN ('SUCCEEDED', 'FAILED')) = (completed_at IS NOT NULL)
        AND (status <> 'ACCEPTED' OR accepted_at IS NOT NULL)
        AND (accepted_at IS NULL OR status NOT IN ('REQUESTED', 'IN_PROGRESS'))
    ),
    CONSTRAINT audit_operations_time_order CHECK (
        isfinite(requested_at) AND isfinite(updated_at) AND updated_at >= requested_at
        AND (processing_started_at IS NULL OR processing_started_at BETWEEN requested_at AND updated_at)
        AND (accepted_at IS NULL OR accepted_at BETWEEN processing_started_at AND updated_at)
        AND (completed_at IS NULL OR completed_at BETWEEN COALESCE(accepted_at, processing_started_at) AND updated_at)
    )
);

CREATE INDEX audit_operations_actor_user_id_requested_at_idx ON public.audit_operations (actor_user_id, requested_at);
CREATE INDEX audit_operations_managed_resource_id_requested_at_idx ON public.audit_operations (managed_resource_id, requested_at);
CREATE INDEX audit_operations_status_requested_at_idx ON public.audit_operations (status, requested_at);
CREATE INDEX audit_operations_requested_at_idx ON public.audit_operations (requested_at);

-- An ambiguous outcome holds the same slot as a request still being processed.
CREATE UNIQUE INDEX audit_operations_one_unresolved_per_resource
    ON public.audit_operations (managed_resource_id)
    WHERE status IN ('REQUESTED', 'IN_PROGRESS', 'ACCEPTED', 'UNKNOWN');

COMMIT;
