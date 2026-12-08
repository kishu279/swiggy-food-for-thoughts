import { prisma } from "../src/db/client.js";

const CAMPUS_ID = "campus-1";

const HUBS = [
  {
    id: "hub-gate",
    name: "Main Gate Hub",
    lat: 12.9716,
    lng: 77.5946,
    capacityPerSlot: 20,
  },
  {
    id: "hub-hostel",
    name: "Hostel Block A Lobby",
    lat: 12.9731,
    lng: 77.5962,
    capacityPerSlot: 15,
  },
  {
    id: "hub-library",
    name: "Central Library Porch",
    lat: 12.9744,
    lng: 77.5938,
    capacityPerSlot: 15,
  },
] as const;

const SLOT_WINDOWS = [
  { key: "s1", startHour: 12, startMin: 0, endHour: 12, endMin: 30 },
  { key: "s2", startHour: 12, startMin: 30, endHour: 13, endMin: 0 },
  { key: "s3", startHour: 13, startMin: 0, endHour: 13, endMin: 30 },
  { key: "s4", startHour: 19, startMin: 0, endHour: 19, endMin: 30 },
  { key: "s5", startHour: 19, startMin: 30, endHour: 20, endMin: 0 },
  { key: "s6", startHour: 20, startMin: 0, endHour: 20, endMin: 30 },
] as const;

async function main(): Promise<void> {
  await prisma.campus.upsert({
    where: { id: CAMPUS_ID },
    update: { name: "Demo Tech Campus" },
    create: { id: CAMPUS_ID, name: "Demo Tech Campus" },
  });

  const now = new Date();
  const baseDate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  if (now.getUTCHours() >= 20) {
    baseDate.setUTCDate(baseDate.getUTCDate() + 1);
  }

  for (const hub of HUBS) {
    await prisma.hub.upsert({
      where: { id: hub.id },
      update: {
        campusId: CAMPUS_ID,
        name: hub.name,
        lat: hub.lat,
        lng: hub.lng,
        capacityPerSlot: hub.capacityPerSlot,
      },
      create: {
        id: hub.id,
        campusId: CAMPUS_ID,
        name: hub.name,
        lat: hub.lat,
        lng: hub.lng,
        capacityPerSlot: hub.capacityPerSlot,
      },
    });

    for (const win of SLOT_WINDOWS) {
      const slotId = `${hub.id}-${win.key}`;
      const startsAt = new Date(baseDate);
      startsAt.setUTCHours(win.startHour, win.startMin, 0, 0);
      const endsAt = new Date(baseDate);
      endsAt.setUTCHours(win.endHour, win.endMin, 0, 0);

      await prisma.slot.upsert({
        where: { id: slotId },
        update: {
          hubId: hub.id,
          startsAt,
          endsAt,
          capacity: hub.capacityPerSlot,
        },
        create: {
          id: slotId,
          hubId: hub.id,
          startsAt,
          endsAt,
          capacity: hub.capacityPerSlot,
        },
      });
    }
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
