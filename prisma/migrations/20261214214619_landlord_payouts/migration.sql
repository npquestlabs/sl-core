-- CreateEnum
CREATE TYPE "PayoutAccountType" AS ENUM ('BANK', 'MOBILE_MONEY');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "settlement_subaccount" VARCHAR(100);

-- CreateTable
CREATE TABLE "payout_accounts" (
    "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
    "staff_id" UUID NOT NULL,
    "subaccount_code" VARCHAR(100) NOT NULL,
    "type" "PayoutAccountType" NOT NULL,
    "bank_code" VARCHAR(50) NOT NULL,
    "bank_name" VARCHAR(255) NOT NULL,
    "account_number_last4" VARCHAR(4) NOT NULL,
    "account_name" VARCHAR(255),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'GHS',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "payout_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payout_accounts_staff_id_key" ON "payout_accounts"("staff_id");

-- CreateIndex
CREATE UNIQUE INDEX "payout_accounts_subaccount_code_key" ON "payout_accounts"("subaccount_code");

-- AddForeignKey
ALTER TABLE "payout_accounts" ADD CONSTRAINT "payout_accounts_staff_id_fkey" FOREIGN KEY ("staff_id") REFERENCES "staffs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
