-- AlterEnum
BEGIN;
CREATE TYPE "GroupStatus_new" AS ENUM ('FORMING', 'ASSIGNED', 'AT_HUB', 'CLOSED');
ALTER TABLE "public"."Group" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Group" ALTER COLUMN "status" TYPE "GroupStatus_new" USING ("status"::text::"GroupStatus_new");
ALTER TYPE "GroupStatus" RENAME TO "GroupStatus_old";
ALTER TYPE "GroupStatus_new" RENAME TO "GroupStatus";
DROP TYPE "public"."GroupStatus_old";
ALTER TABLE "Group" ALTER COLUMN "status" SET DEFAULT 'FORMING';
COMMIT;

-- AlterTable
ALTER TABLE "Group" ALTER COLUMN "status" SET DEFAULT 'FORMING';

-- AlterTable
ALTER TABLE "GroupMember" ADD COLUMN     "optedIn" BOOLEAN NOT NULL DEFAULT false;

