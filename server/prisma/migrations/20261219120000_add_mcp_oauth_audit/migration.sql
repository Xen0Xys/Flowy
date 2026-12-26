-- CreateEnum
CREATE TYPE "mcp_label_modes" AS ENUM ('FULL', 'MASKED', 'NONE');

-- CreateEnum
CREATE TYPE "mcp_account_scopes" AS ENUM ('ALL', 'SELECTED');

-- CreateEnum
CREATE TYPE "oauth_client_kinds" AS ENUM ('DYNAMIC', 'METADATA_DOCUMENT');

-- CreateEnum
CREATE TYPE "audit_sources" AS ENUM ('WEB', 'MCP', 'SYSTEM');

-- CreateEnum
CREATE TYPE "audit_operations" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'READ', 'EVENT');

-- AlterEnum
ALTER TYPE "config_keys" ADD VALUE 'MCP_ENABLED';

-- AlterTable
ALTER TABLE "user_settings" ADD COLUMN     "mcp_account_scope" "mcp_account_scopes" NOT NULL DEFAULT 'ALL',
ADD COLUMN     "mcp_enabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mcp_label_mode" "mcp_label_modes" NOT NULL DEFAULT 'MASKED',
ADD COLUMN     "mcp_write_enabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "user_mcp_accounts" (
    "user_id" UUID NOT NULL,
    "account_id" UUID NOT NULL,

    CONSTRAINT "user_mcp_accounts_pkey" PRIMARY KEY ("user_id","account_id")
);

-- CreateTable
CREATE TABLE "oauth_clients" (
    "id" UUID NOT NULL,
    "client_id" VARCHAR(512) NOT NULL,
    "kind" "oauth_client_kinds" NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "client_uri" VARCHAR(512),
    "logo_uri" VARCHAR(512),
    "redirect_uris" TEXT[],
    "metadata_fetched_at" TIMESTAMP(3),
    "authorized_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_clients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_authorization_requests" (
    "id" VARCHAR(64) NOT NULL,
    "client_ref" UUID NOT NULL,
    "redirect_uri" VARCHAR(2048) NOT NULL,
    "code_challenge" VARCHAR(128) NOT NULL,
    "scopes" TEXT[],
    "state" VARCHAR(1024),
    "resource" VARCHAR(512) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_authorization_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_authorization_codes" (
    "id" VARCHAR(64) NOT NULL,
    "user_id" UUID NOT NULL,
    "client_ref" UUID NOT NULL,
    "redirect_uri" VARCHAR(2048) NOT NULL,
    "code_challenge" VARCHAR(128) NOT NULL,
    "scopes" TEXT[],
    "resource" VARCHAR(512) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_authorization_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_grants" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "client_ref" UUID NOT NULL,
    "scopes" TEXT[],
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "oauth_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "oauth_tokens" (
    "id" UUID NOT NULL,
    "grant_id" UUID NOT NULL,
    "access_token_hash" VARCHAR(64) NOT NULL,
    "access_expires_at" TIMESTAMP(3) NOT NULL,
    "refresh_token_hash" VARCHAR(64) NOT NULL,
    "refresh_expires_at" TIMESTAMP(3) NOT NULL,
    "refreshed_at" TIMESTAMP(3),
    "scopes" TEXT[],
    "resource" VARCHAR(512) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "oauth_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "correlation_id" UUID NOT NULL,
    "source" "audit_sources" NOT NULL,
    "operation" "audit_operations" NOT NULL,
    "action" VARCHAR(64) NOT NULL,
    "actor_user_id" UUID,
    "actor_label" VARCHAR(320),
    "oauth_client_id" VARCHAR(512),
    "oauth_client_name" VARCHAR(255),
    "entity_type" VARCHAR(64),
    "entity_id" VARCHAR(64),
    "account_id" UUID,
    "account_owner_id" UUID,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB,
    "ip" VARCHAR(64),
    "user_agent" VARCHAR(512),

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "user_mcp_accounts_account_id_idx" ON "user_mcp_accounts"("account_id");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_clients_client_id_key" ON "oauth_clients"("client_id");

-- CreateIndex
CREATE INDEX "oauth_clients_created_at_idx" ON "oauth_clients"("created_at");

-- CreateIndex
CREATE INDEX "oauth_authorization_requests_expires_at_idx" ON "oauth_authorization_requests"("expires_at");

-- CreateIndex
CREATE INDEX "oauth_authorization_codes_expires_at_idx" ON "oauth_authorization_codes"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_grants_user_id_client_ref_key" ON "oauth_grants"("user_id", "client_ref");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_tokens_access_token_hash_key" ON "oauth_tokens"("access_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "oauth_tokens_refresh_token_hash_key" ON "oauth_tokens"("refresh_token_hash");

-- CreateIndex
CREATE INDEX "oauth_tokens_grant_id_idx" ON "oauth_tokens"("grant_id");

-- CreateIndex
CREATE INDEX "oauth_tokens_refresh_expires_at_idx" ON "oauth_tokens"("refresh_expires_at");

-- CreateIndex
CREATE INDEX "audit_logs_actor_user_id_created_at_idx" ON "audit_logs"("actor_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_account_id_created_at_idx" ON "audit_logs"("account_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_account_owner_id_created_at_idx" ON "audit_logs"("account_owner_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_correlation_id_idx" ON "audit_logs"("correlation_id");

-- CreateIndex
CREATE INDEX "audit_logs_operation_created_at_idx" ON "audit_logs"("operation", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at" DESC);

-- AddForeignKey
ALTER TABLE "user_mcp_accounts" ADD CONSTRAINT "user_mcp_accounts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user_settings"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_mcp_accounts" ADD CONSTRAINT "user_mcp_accounts_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_authorization_requests" ADD CONSTRAINT "oauth_authorization_requests_client_ref_fkey" FOREIGN KEY ("client_ref") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_authorization_codes" ADD CONSTRAINT "oauth_authorization_codes_client_ref_fkey" FOREIGN KEY ("client_ref") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_grants" ADD CONSTRAINT "oauth_grants_client_ref_fkey" FOREIGN KEY ("client_ref") REFERENCES "oauth_clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "oauth_tokens" ADD CONSTRAINT "oauth_tokens_grant_id_fkey" FOREIGN KEY ("grant_id") REFERENCES "oauth_grants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
