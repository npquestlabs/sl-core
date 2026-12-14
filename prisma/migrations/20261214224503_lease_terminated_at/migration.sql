-- AlterTable
ALTER TABLE "leases" ADD COLUMN     "terminated_at" TIMESTAMPTZ(6);

-- Termination used to be recorded as a soft delete. Move it to its own column:
-- terminated leases are records to keep (history, arrears), not deleted rows.
UPDATE "leases"
SET "terminated_at" = "deleted_at", "deleted_at" = NULL
WHERE "status" = 'TERMINATED' AND "deleted_at" IS NOT NULL;
