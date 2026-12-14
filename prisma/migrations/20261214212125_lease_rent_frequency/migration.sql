-- CreateEnum
CREATE TYPE "RentFrequency" AS ENUM ('MONTHLY', 'QUARTERLY', 'BIANNUAL', 'YEARLY');

-- AlterTable
ALTER TABLE "leases" ADD COLUMN     "rent_frequency" "RentFrequency" NOT NULL DEFAULT 'MONTHLY';
