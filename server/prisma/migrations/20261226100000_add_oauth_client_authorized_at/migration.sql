-- AlterTable
ALTER TABLE "oauth_clients" ADD COLUMN     "authorized_at" TIMESTAMP(3);

-- Clients already authorized by someone
UPDATE "oauth_clients" SET "authorized_at" = "created_at"
WHERE "id" IN (SELECT "client_ref" FROM "oauth_grants");
