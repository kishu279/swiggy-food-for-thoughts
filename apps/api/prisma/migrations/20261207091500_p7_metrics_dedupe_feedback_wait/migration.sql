-- AlterTable
ALTER TABLE "Feedback" ADD COLUMN     "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "Group" ADD COLUMN     "firstAtHubAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MetricEvent" ADD COLUMN     "dedupeKey" TEXT;

-- CreateIndex
CREATE INDEX "Feedback_at_idx" ON "Feedback"("at");

-- CreateIndex
CREATE UNIQUE INDEX "MetricEvent_dedupeKey_key" ON "MetricEvent"("dedupeKey");

