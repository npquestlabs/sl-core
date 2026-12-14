-- AlterTable
ALTER TABLE "tenants" ALTER COLUMN "email" SET DATA TYPE VARCHAR(255);

-- CreateTable
CREATE TABLE "staff_tenants" (
    "staff_id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "staff_tenants_pkey" PRIMARY KEY ("staff_id","tenant_id")
);

-- CreateIndex
CREATE INDEX "staff_tenants_idx_tenant_id" ON "staff_tenants"("tenant_id");

-- CreateIndex
CREATE INDEX "tenants_idx_email" ON "tenants"("email");

-- AddForeignKey
ALTER TABLE "staff_tenants" ADD CONSTRAINT "staff_tenants_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staffs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "staff_tenants" ADD CONSTRAINT "staff_tenants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE CASCADE ON UPDATE CASCADE;
