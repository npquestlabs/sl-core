-- Leases: advance_seconds becomes advance_months and the single "rules" text becomes
-- house_rules (one rule per element). Both are copied across before the old columns go.

-- CreateEnum
CREATE TYPE "RenewalOption" AS ENUM ('NONE', 'BY_AGREEMENT', 'AUTOMATIC');

-- CreateEnum
CREATE TYPE "EarlyTermination" AS ENUM ('NOT_ALLOWED', 'ADVANCE_REFUNDED_AFTER_NOTICE', 'ADVANCE_FORFEITED');

-- CreateEnum
CREATE TYPE "AgreementStatus" AS ENUM ('SENT', 'SIGNED', 'VOID');

-- CreateEnum
CREATE TYPE "SigningParty" AS ENUM ('LANDLORD', 'TENANT');

-- AlterEnum
ALTER TYPE "LeaseStatus" ADD VALUE 'DRAFT';

-- AlterTable
ALTER TABLE "complexes" ADD COLUMN     "default_deposit_months" INTEGER,
ADD COLUMN     "default_deposit_refund_days" INTEGER,
ADD COLUMN     "default_house_rules" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "default_inspection_notice_hours" INTEGER,
ADD COLUMN     "default_late_fee_amount" DECIMAL(18,2),
ADD COLUMN     "default_late_fee_cap" DECIMAL(18,2),
ADD COLUMN     "default_notice_days" INTEGER,
ADD COLUMN     "default_utilities" JSONB;

-- AlterTable
ALTER TABLE "leases" ADD COLUMN     "advance_months" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "deposit_amount" DECIMAL(18,2),
ADD COLUMN     "deposit_refund_days" INTEGER,
ADD COLUMN     "early_termination" "EarlyTermination",
ADD COLUMN     "house_rules" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "inspection_notice_hours" INTEGER,
ADD COLUMN     "late_fee_amount" DECIMAL(18,2),
ADD COLUMN     "late_fee_cap" DECIMAL(18,2),
ADD COLUMN     "max_occupants" INTEGER,
ADD COLUMN     "renewal" "RenewalOption",
ADD COLUMN     "rent_control_ref" VARCHAR(100),
ADD COLUMN     "rent_control_registered_at" TIMESTAMPTZ(6),
ADD COLUMN     "special_terms" TEXT,
ADD COLUMN     "utilities" JSONB;

-- Backfill: seconds to whole months (average month = 2,629,800 s)
UPDATE "leases"
SET "advance_months" = ROUND(COALESCE("advance_seconds", 0) / 2629800.0)::INTEGER
WHERE COALESCE("advance_seconds", 0) > 0;

-- Backfill: keep any existing rules text as one house rule
UPDATE "leases"
SET "house_rules" = ARRAY[BTRIM("rules")]
WHERE "rules" IS NOT NULL AND BTRIM("rules") <> '';

ALTER TABLE "leases" DROP COLUMN "advance_seconds",
DROP COLUMN "rules";

-- AlterTable
ALTER TABLE "staffs" ADD COLUMN     "address" VARCHAR(500),
ADD COLUMN     "brand_color" CHAR(7),
ADD COLUMN     "business_name" VARCHAR(255),
ADD COLUMN     "id_number" VARCHAR(50),
ADD COLUMN     "id_type" "IdType",
ADD COLUMN     "logo_key" VARCHAR(255);

-- AlterTable
ALTER TABLE "tenants" ADD COLUMN     "address" VARCHAR(500),
ADD COLUMN     "id_number" VARCHAR(50),
ADD COLUMN     "id_type" "IdType";

-- AlterTable
ALTER TABLE "units" ADD COLUMN     "bathrooms" INTEGER,
ADD COLUMN     "bedrooms" INTEGER,
ADD COLUMN     "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "max_occupants" INTEGER;

-- CreateTable
CREATE TABLE "lease_agreements" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "lease_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "status" "AgreementStatus" NOT NULL DEFAULT 'SENT',
    "terms" JSONB NOT NULL,
    "verification_code" VARCHAR(16) NOT NULL,
    "storage_key" VARCHAR(255),
    "sha256" CHAR(64),
    "sent_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "signed_at" TIMESTAMPTZ(6),
    "voided_at" TIMESTAMPTZ(6),

    CONSTRAINT "lease_agreements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agreement_signatures" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "agreement_id" UUID NOT NULL,
    "party" "SigningParty" NOT NULL,
    "user_id" UUID NOT NULL,
    "typed_name" VARCHAR(255) NOT NULL,
    "otp_sent_to" VARCHAR(255) NOT NULL,
    "ip_address" VARCHAR(64),
    "user_agent" VARCHAR(512),
    "witness_name" VARCHAR(255),
    "witness_address" VARCHAR(500),
    "witness_phone" VARCHAR(50),
    "signed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agreement_signatures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "lease_agreements_verification_code_key" ON "lease_agreements"("verification_code");

-- CreateIndex
CREATE UNIQUE INDEX "lease_agreements_storage_key_key" ON "lease_agreements"("storage_key");

-- CreateIndex
CREATE UNIQUE INDEX "lease_agreements_lease_id_version_key" ON "lease_agreements"("lease_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "agreement_signatures_agreement_id_party_key" ON "agreement_signatures"("agreement_id", "party");

-- AddForeignKey
ALTER TABLE "lease_agreements" ADD CONSTRAINT "lease_agreements_lease_id_fkey" FOREIGN KEY ("lease_id") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signatures" ADD CONSTRAINT "agreement_signatures_agreement_id_fkey" FOREIGN KEY ("agreement_id") REFERENCES "lease_agreements"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agreement_signatures" ADD CONSTRAINT "agreement_signatures_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
