-- DropIndex
DROP INDEX "otp_idx_email";

-- AlterTable
ALTER TABLE "agreement_signatures" ADD COLUMN     "signer_address" VARCHAR(500),
ADD COLUMN     "signer_id_number" VARCHAR(50),
ADD COLUMN     "signer_id_type" "IdType";

-- AlterTable
ALTER TABLE "lease_agreements" ADD COLUMN     "void_reason" VARCHAR(1000);

-- AlterTable
ALTER TABLE "otps" ADD COLUMN     "purpose" VARCHAR(100) NOT NULL DEFAULT 'auth';

-- CreateIndex
CREATE INDEX "otp_idx_email_purpose" ON "otps"("email", "purpose");
