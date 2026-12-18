-- AlterEnum
ALTER TYPE "PaymentStatus" ADD VALUE 'CANCELED';

-- AlterEnum
ALTER TYPE "NotificationKind" ADD VALUE 'PAYMENT_CANCELED';
ALTER TYPE "NotificationKind" ADD VALUE 'MAINTENANCE_CANCELED';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN "canceled_at" TIMESTAMPTZ(6),
ADD COLUMN "cancel_reason" VARCHAR(300);
