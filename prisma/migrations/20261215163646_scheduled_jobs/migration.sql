-- CreateEnum
CREATE TYPE "PaymentFailureReason" AS ENUM ('CHECKOUT_FAILED', 'DECLINED', 'AMOUNT_MISMATCH', 'EXPIRED');

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "failure_reason" "PaymentFailureReason";

-- CreateTable
CREATE TABLE "scheduled_jobs" (
    "name" VARCHAR(100) NOT NULL,
    "next_run_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_by" VARCHAR(255),
    "locked_until" TIMESTAMPTZ(6),
    "last_started_at" TIMESTAMPTZ(6),
    "last_finished_at" TIMESTAMPTZ(6),
    "last_result" JSONB,
    "last_error" TEXT,
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "scheduled_jobs_pkey" PRIMARY KEY ("name")
);
