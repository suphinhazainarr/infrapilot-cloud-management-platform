BEGIN;

GRANT SELECT (request_id, actor_user_id, idempotency_key, managed_resource_id, action, status, updated_at)
    ON TABLE public.audit_operations TO infrapilot_app;

GRANT INSERT (idempotency_key, actor_user_id, actor_role_snapshot, managed_resource_id,
              aws_account_id, region, resource_type, aws_resource_id, environment_snapshot, action)
    ON TABLE public.audit_operations TO infrapilot_app;

GRANT UPDATE (status, previous_state, observed_state, aws_request_id, error_code, error_message,
              processing_started_at, accepted_at, completed_at, updated_at)
    ON TABLE public.audit_operations TO infrapilot_app;

COMMIT;
