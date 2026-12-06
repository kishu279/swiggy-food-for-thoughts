import {
  DomainError,
  GroupDtoSchema,
  type GroupDto,
} from "@campus-drop/shared";
import type { PrismaClient } from "@prisma/client";
import type { DemoSession } from "../http/auth.js";

export async function getGroupForSession(
  prisma: PrismaClient,
  groupId: string,
  session: DemoSession,
): Promise<GroupDto> {
  const group = await prisma.group.findUnique({
    where: { id: groupId },
    include: {
      members: {
        include: {
          order: { select: { studentId: true, status: true } },
        },
      },
    },
  });

  if (!group) {
    throw new DomainError("NOT_FOUND", `Group "${groupId}" not found`);
  }

  if (session.role === "student") {
    const isMember = group.members.some(
      (m) => m.order.studentId === session.studentId,
    );
    if (!isMember) {
      throw new DomainError("NOT_FOUND", `Group "${groupId}" not found`);
    }
  }

  const memberCount = group.members.filter(
    (m) => m.order.status !== "CANCELLED",
  ).length;
  const optedInCount = group.members.filter(
    (m) => m.optedIn && m.order.status !== "CANCELLED",
  ).length;

  return GroupDtoSchema.parse({
    id: group.id,
    hubId: group.hubId,
    slotId: group.slotId,
    status: group.status,
    memberCount,
    optedInCount,
  });
}

export async function joinGroup(
  prisma: PrismaClient,
  groupId: string,
  orderId: string,
  studentId: string,
): Promise<GroupDto> {
  const group = await prisma.group.findUnique({ where: { id: groupId } });
  if (!group) {
    throw new DomainError("NOT_FOUND", `Group "${groupId}" not found`);
  }

  const member = await prisma.groupMember.findUnique({
    where: { groupId_orderId: { groupId, orderId } },
    include: { order: { select: { studentId: true } } },
  });

  if (!member) {
    throw new DomainError(
      "ORDER_NOT_FOUND",
      `Order "${orderId}" not found in group "${groupId}"`,
    );
  }

  if (member.order.studentId !== studentId) {
    throw new DomainError("FORBIDDEN", "Cannot opt in another student's order");
  }

  if (!member.optedIn) {
    await prisma.groupMember.update({
      where: { groupId_orderId: { groupId, orderId } },
      data: { optedIn: true },
    });
  }

  return getGroupForSession(prisma, groupId, { role: "student", studentId });
}
