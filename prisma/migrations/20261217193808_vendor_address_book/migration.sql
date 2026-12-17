-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'MAINTENANCE_ASSIGNED';

-- AlterTable
ALTER TABLE "vendors" ALTER COLUMN "email" SET DATA TYPE VARCHAR(255);

-- CreateTable
CREATE TABLE "staff_vendors" (
    "staff_id" UUID NOT NULL,
    "vendor_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_vendors_pkey" PRIMARY KEY ("staff_id","vendor_id")
);

-- CreateIndex
CREATE INDEX "staff_vendors_idx_vendor_id" ON "staff_vendors"("vendor_id");

-- CreateIndex
CREATE INDEX "vendors_idx_email" ON "vendors"("email");

-- AddForeignKey
ALTER TABLE "staff_vendors" ADD CONSTRAINT "staff_vendors_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staffs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_vendors" ADD CONSTRAINT "staff_vendors_vendor_id_fkey" FOREIGN KEY ("vendor_id") REFERENCES "vendors"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: a vendor already working on a landlord's maintenance requests is
-- one they use, so starts in their address book
INSERT INTO "staff_vendors" ("staff_id", "vendor_id")
SELECT DISTINCT ca."staff_id", mr."vendor_id"
  FROM "maintenance_requests" mr
  JOIN "units" u ON u."id" = mr."unit_id"
  JOIN "complex_managers" ca ON ca."complex_id" = u."complex_id"
 WHERE mr."vendor_id" IS NOT NULL
ON CONFLICT DO NOTHING;
