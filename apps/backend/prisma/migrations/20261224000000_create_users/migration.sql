-- The public schema already exists. The migrator does not need database CREATE.
BEGIN;

CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'DISABLED');

CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "cognito_sub" TEXT NOT NULL,
    "status" "user_status" NOT NULL DEFAULT 'DISABLED',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "users_cognito_sub_valid" CHECK (
        "cognito_sub" <> '' AND "cognito_sub" !~ '[[:space:][:cntrl:]]'
    )
);

CREATE UNIQUE INDEX "users_cognito_sub_key" ON "users"("cognito_sub");

COMMIT;
