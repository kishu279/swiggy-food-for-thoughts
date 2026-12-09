-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "itemsSnapshot" JSONB,
ADD COLUMN     "restaurantId" TEXT,
ADD COLUMN     "totalMinor" INTEGER;

