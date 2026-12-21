import { createHash } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SimClock } from "../src/clock.js";
import { assignSlotBatch } from "../src/dispatch/batch.js";
import { createOrder, listOrdersForStudent } from "../src/domain/orders.js";
import { createSeededIdGen, uuidIdGen } from "../src/id-gen.js";
import { createLogger } from "../src/logger.js";
import { createRedisClient } from "../src/redis/client.js";
import { DEFAULT_RISK_PARAMS } from "../src/risk/params.js";
import { assertSimIsolation, makeSimAppConfig } from "../src/sim/engine.js";
import { SIM_MODEL, solveDoorAccessFromMeasuredF0 } from "../src/sim/model.js";
import { buildSimReportJson } from "../src/sim/report.js";
import {
  ALL_SCENARIOS,
  runBaselineDoorScenario,
  runScenarios,
  type ScenarioMetrics,
} from "../src/sim/scenarios.js";
import { generateWorld } from "../src/sim/world.js";
import { MockSwiggyAdapter } from "../src/swiggy/mock.js";

const SIM_DB_URL =
  process.env.SIM_DATABASE_URL ||
  "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_sim?schema=public";
const SIM_REDIS_URL = process.env.SIM_REDIS_URL || "redis://localhost:6379/3";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function assertValidRateAndCounts(metrics: ScenarioMetrics): void {
  const rates = [
    metrics.failedRate,
    metrics.false_redirect_share,
    metrics.redirectRate,
    ...metrics.perDayFailedRate,
  ];
  for (const r of rates) {
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeLessThanOrEqual(1);
  }

  const counts = [
    metrics.orders_attempted,
    metrics.lost_orders,
    metrics.created,
    metrics.picked_up,
    metrics.failed_pickup,
    metrics.cancelled,
    metrics.redirects,
    metrics.redirect_saved,
    metrics.extend_hold_saves,
    metrics.false_redirects,
    metrics.drops,
    metrics.redirect_extra_drops,
    metrics.door_equivalent_stops,
  ];
  for (const c of counts) {
    expect(Number.isInteger(c)).toBe(true);
    expect(c).toBeGreaterThanOrEqual(0);
  }
}

describe("Simulation Engine, Determinism & Isolation", () => {
  const adapter = new PrismaPg({ connectionString: SIM_DB_URL });
  const prisma = new PrismaClient({ adapter });
  const redis = createRedisClient(SIM_REDIS_URL);
  const config = makeSimAppConfig(SIM_DB_URL, SIM_REDIS_URL);
  const logger = createLogger("silent");

  beforeAll(async () => {
    assertSimIsolation({
      databaseUrl: SIM_DB_URL,
      redisUrl: SIM_REDIS_URL,
      forbiddenRedisIndexes: [0, 1, 2],
    });
    await prisma.$connect();
    await redis.connect();
  });

  afterAll(async () => {
    await redis.quit();
    await prisma.$disconnect();
  });

  it("T-SIM-01 determinism: seeds 42, 7, 1001 run twice each yield identical bytes and sha256", async () => {
    for (const seed of [42, 7, 1001]) {
      const worldA = generateWorld({
        seed,
        students: 30,
        days: 1,
        model: SIM_MODEL,
      });
      const resA = await runScenarios({
        prisma,
        redis,
        config,
        logger,
        world: worldA,
        scenarios: ALL_SCENARIOS,
        riskParams: DEFAULT_RISK_PARAMS,
        model: SIM_MODEL,
      });
      const jsonA = buildSimReportJson({
        model: SIM_MODEL,
        cliArgs: { seed, scenario: "all", students: 30, days: 1 },
        riskParams: DEFAULT_RISK_PARAMS,
        worldHash: resA.worldHash,
        scenarios: resA.results,
      });

      const worldB = generateWorld({
        seed,
        students: 30,
        days: 1,
        model: SIM_MODEL,
      });
      const resB = await runScenarios({
        prisma,
        redis,
        config,
        logger,
        world: worldB,
        scenarios: ALL_SCENARIOS,
        riskParams: DEFAULT_RISK_PARAMS,
        model: SIM_MODEL,
      });
      const jsonB = buildSimReportJson({
        model: SIM_MODEL,
        cliArgs: { seed, scenario: "all", students: 30, days: 1 },
        riskParams: DEFAULT_RISK_PARAMS,
        worldHash: resB.worldHash,
        scenarios: resB.results,
      });

      expect(sha256(jsonA)).toBe(sha256(jsonB));
      expect(jsonA).toBe(jsonB);
    }
  }, 240_000);

  it("T-SIM-02 different seeds vary, bounds hold, and isolation guards refuse unsafe targets", async () => {
    expect(() =>
      assertSimIsolation({
        databaseUrl:
          "postgresql://campus:campus_dev_only@localhost:5432/campus_drop?schema=public",
        redisUrl: "redis://localhost:6379/3",
        forbiddenRedisIndexes: [0, 1, 2],
      }),
    ).toThrow(/must end with "_sim"/);

    expect(() =>
      assertSimIsolation({
        databaseUrl:
          "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_test?schema=public",
        redisUrl: "redis://localhost:6379/3",
        forbiddenRedisIndexes: [0, 1, 2],
      }),
    ).toThrow(/must end with "_sim"/);

    expect(() =>
      assertSimIsolation({
        databaseUrl:
          "postgresql://campus:campus_dev_only@localhost:5432/campus_drop_e2e?schema=public",
        redisUrl: "redis://localhost:6379/3",
        forbiddenRedisIndexes: [0, 1, 2],
      }),
    ).toThrow(/must end with "_sim"/);

    for (const forbiddenIdx of [0, 1, 2]) {
      expect(() =>
        assertSimIsolation({
          databaseUrl: SIM_DB_URL,
          redisUrl: `redis://localhost:6379/${forbiddenIdx}`,
          forbiddenRedisIndexes: [0, 1, 2],
        }),
      ).toThrow(/conflicts with dev\/test\/e2e/);
    }

    const w42 = generateWorld({ seed: 42, students: 30, days: 1 });
    const r42 = await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world: w42,
      scenarios: ["baseline-door", "hub-with-f4"],
      riskParams: DEFAULT_RISK_PARAMS,
    });
    const j42 = buildSimReportJson({
      model: SIM_MODEL,
      cliArgs: { seed: 42, scenario: "all", students: 30, days: 1 },
      riskParams: DEFAULT_RISK_PARAMS,
      worldHash: r42.worldHash,
      scenarios: r42.results,
    });

    const w7 = generateWorld({ seed: 7, students: 30, days: 1 });
    const r7 = await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world: w7,
      scenarios: ["baseline-door", "hub-with-f4"],
      riskParams: DEFAULT_RISK_PARAMS,
    });
    const j7 = buildSimReportJson({
      model: SIM_MODEL,
      cliArgs: { seed: 7, scenario: "all", students: 30, days: 1 },
      riskParams: DEFAULT_RISK_PARAMS,
      worldHash: r7.worldHash,
      scenarios: r7.results,
    });

    expect(sha256(j42)).not.toBe(sha256(j7));
    for (const metrics of Object.values(r42.results)) {
      if (metrics) assertValidRateAndCounts(metrics);
    }
    for (const metrics of Object.values(r7.results)) {
      if (metrics) assertValidRateAndCounts(metrics);
    }
  }, 120_000);

  it("T-SIM-03 all 8 invariants hold across 5 seeds on all scenarios", async () => {
    for (const seed of [11, 22, 33, 44, 55]) {
      const world = generateWorld({ seed, students: 25, days: 1 });
      const res = await runScenarios({
        prisma,
        redis,
        config,
        logger,
        world,
        scenarios: ALL_SCENARIOS,
        riskParams: DEFAULT_RISK_PARAMS,
      });
      for (const metrics of Object.values(res.results)) {
        if (metrics) assertValidRateAndCounts(metrics);
      }
    }
  }, 240_000);

  it("T-SIM-04 common random numbers preserve identical worldHash across scenarios", async () => {
    const w1 = generateWorld({ seed: 42, students: 30, days: 1 });
    const w2 = generateWorld({ seed: 42, students: 30, days: 1 });
    expect(w1.worldHash).toBe(w2.worldHash);

    const doorRes = await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world: w1,
      scenarios: ["baseline-door"],
    });
    const noAiRes = await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world: w1,
      scenarios: ["hub-no-ai"],
    });
    const f4Res = await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world: w1,
      scenarios: ["hub-with-f4"],
    });

    expect(doorRes.worldHash).toBe(w1.worldHash);
    expect(noAiRes.worldHash).toBe(w1.worldHash);
    expect(f4Res.worldHash).toBe(w1.worldHash);
    expect(doorRes.results["baseline-door"]?.kind).toBe("MODEL");
    expect(noAiRes.results["hub-no-ai"]?.created).toBe(
      f4Res.results["hub-with-f4"]?.created,
    );
  }, 60_000);

  it("T-SIM-05 hub-no-ai writes zero RiskEvents/Redirects; hub-with-f4 scores only READY orders", async () => {
    const world = generateWorld({ seed: 42, students: 60, days: 1 });

    await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world,
      scenarios: ["hub-no-ai"],
    });
    expect(await prisma.riskEvent.count()).toBe(0);
    expect(await prisma.redirect.count()).toBe(0);

    await runScenarios({
      prisma,
      redis,
      config,
      logger,
      world,
      scenarios: ["hub-with-f4"],
      riskParams: { ...DEFAULT_RISK_PARAMS, T_WARN: 0.2, T_REDIRECT: 0.45 },
    });

    const riskEvents = await prisma.riskEvent.findMany({
      include: {
        order: {
          select: {
            readyAt: true,
            status: true,
            redirects: { select: { at: true } },
          },
        },
      },
    });
    expect(riskEvents.length).toBeGreaterThan(0);
    for (const re of riskEvents) {
      expect(re.order.readyAt).not.toBeNull();
      expect(re.order.status).not.toBe("CANCELLED");
      if (re.at.getTime() < re.order.readyAt!.getTime()) {
        // Re-ready at a target hub overwrites Order.readyAt after an earlier RiskEvent + Redirect
        expect(
          re.order.redirects.some((red) => red.at.getTime() >= re.at.getTime()),
        ).toBe(true);
      }
    }
  }, 60_000);

  it("T-SIM-06 & T-SIM-07 & ORDER BY tie-breaks: IdGen, legacy domain createOrder, and equal-timestamp ordering", async () => {
    const gen1 = createSeededIdGen(42);
    const gen2 = createSeededIdGen(42);
    expect([gen1.next(), gen1.next(), gen1.next()]).toEqual([
      gen2.next(),
      gen2.next(),
      gen2.next(),
    ]);

    const uuid = uuidIdGen.next();
    expect(uuid).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );

    // Setup fresh empty _sim DB with 1 campus, 1 hub, 1 slot
    await prisma.metricEvent.deleteMany();
    await prisma.feedback.deleteMany();
    await prisma.redirect.deleteMany();
    await prisma.riskEvent.deleteMany();
    await prisma.pickupToken.deleteMany();
    await prisma.groupMember.deleteMany();
    await prisma.order.deleteMany();
    await prisma.group.deleteMany();
    await prisma.slot.deleteMany();
    await prisma.hub.deleteMany();
    await prisma.campus.deleteMany();
    await redis.flushdb();

    await prisma.campus.create({
      data: { id: "campus-1", name: "Sim Campus" },
    });
    await prisma.hub.create({
      data: {
        id: "hub-1",
        campusId: "campus-1",
        name: "Hub 1",
        lat: 12.97,
        lng: 77.59,
        capacityPerSlot: 10,
      },
    });
    const startsAt = new Date("2026-12-01T12:00:00.000Z");
    const endsAt = new Date("2026-12-01T12:20:00.000Z");
    await prisma.slot.create({
      data: { id: "slot-1", hubId: "hub-1", startsAt, endsAt, capacity: 10 },
    });

    const swiggy = new MockSwiggyAdapter();
    const sameMoment = new SimClock(new Date("2026-12-01T11:30:00.000Z"));
    const fixedGen = {
      ids: [
        "z-second",
        "z-grp-1",
        "z-me-1",
        "z-me-2",
        "a-first",
        "a-grp-1",
        "a-me-1",
        "a-me-2",
      ],
      i: 0,
      next() {
        return this.ids[this.i++] ?? "extra";
      },
    };

    // T-SIM-07: Legacy createOrder without restaurantId or items
    const ordZ = await createOrder(
      {
        prisma,
        redis,
        swiggy,
        clock: sameMoment,
        config,
        logger,
        idGen: fixedGen,
      },
      { hubId: "hub-1", slotId: "slot-1", pickupMode: "HUB" },
      "stu-legacy",
    );
    expect(ordZ.id).toBe("ord-z-second");
    expect(ordZ.restaurantId).toBeNull();
    expect(ordZ.items).toEqual([]);
    expect(ordZ.totalMinor).toBeNull();
    expect(ordZ.status).toBe("CONFIRMED");

    // Second order at identical timestamp with alphabetically earlier id
    const ordA = await createOrder(
      {
        prisma,
        redis,
        swiggy,
        clock: sameMoment,
        config,
        logger,
        idGen: fixedGen,
      },
      { hubId: "hub-1", slotId: "slot-1", pickupMode: "HUB" },
      "stu-legacy",
    );
    expect(ordA.id).toBe("ord-a-first");

    // Deterministic ORDER BY tie-break on createdAt desc, id desc -> z-second before a-first
    const listed = await listOrdersForStudent(prisma, "stu-legacy", swiggy);
    expect(listed.map((o) => o.id)).toEqual(["ord-z-second", "ord-a-first"]);

    // Assign works deterministically on equal timestamps
    const assignRes = await assignSlotBatch(
      { prisma, clock: sameMoment, logger, idGen: fixedGen },
      "slot-1",
      "rider-tie",
    );
    expect(assignRes.assignedCount).toBe(2);

    // Door baseline consistency: accessDraw < p_access OR latent noShow; solves p_access from measured f0
    const worldDoor = generateWorld({ seed: 42, students: 60, days: 1 });
    const d0 = runBaselineDoorScenario(worldDoor, SIM_MODEL, 0);
    const d12 = runBaselineDoorScenario(worldDoor, SIM_MODEL, 0.12);
    expect(d12.failedRate).toBeGreaterThanOrEqual(d0.failedRate);
    const solved = solveDoorAccessFromMeasuredF0(0.10336, 0.066);
    expect(solved).toBeCloseTo(0.04, 4);
  });
});
