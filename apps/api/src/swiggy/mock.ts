import {
  BatchPickupInputSchema,
  BatchPickupResultSchema,
  DomainError,
  PlaceOrderInputSchema,
  PlaceOrderResultSchema,
  RestaurantSchema,
  RewardInputSchema,
  RewardResultSchema,
  type BatchPickupInput,
  type BatchPickupResult,
  type PlaceOrderInput,
  type PlaceOrderResult,
  type Restaurant,
  type RewardInput,
  type RewardResult,
} from "@campus-drop/shared";
import { DEMO_CATALOG } from "./catalog.js";
import type { SwiggyPort } from "./port.js";

export type SwiggyMethod = keyof SwiggyPort;
export type SwiggyFailureCode =
  "SWIGGY_UNAVAILABLE" | "SWIGGY_REJECTED" | "SWIGGY_TIMEOUT";

export class MockSwiggyAdapter implements SwiggyPort {
  private orderCounter = 0;
  private batchCounter = 0;
  private readonly latencyMs: number;
  private catalog: Restaurant[];
  private readonly failures = new Map<SwiggyMethod, SwiggyFailureCode>();

  public constructor(options?: { latencyMs?: number; catalog?: Restaurant[] }) {
    this.latencyMs = options?.latencyMs ?? 0;
    this.catalog = structuredClone(
      options?.catalog ? options.catalog : [...DEMO_CATALOG],
    );
  }

  public failNext(
    method: SwiggyMethod,
    code: SwiggyFailureCode = "SWIGGY_UNAVAILABLE",
  ): void {
    this.failures.set(method, code);
  }

  public reset(): void {
    this.orderCounter = 0;
    this.batchCounter = 0;
    this.failures.clear();
  }

  public updateItemPriceForTest(
    restaurantId: string,
    itemId: string,
    newPriceMinor: number,
  ): void {
    const rest = this.catalog.find((r) => r.id === restaurantId);
    const item = rest?.items.find((i) => i.id === itemId);
    if (item) {
      item.priceMinor = newPriceMinor;
    }
  }

  private async maybeDelayAndFail(method: SwiggyMethod): Promise<void> {
    if (this.latencyMs > 0) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, this.latencyMs);
      });
    }
    const failureCode = this.failures.get(method);
    if (failureCode !== undefined) {
      this.failures.delete(method);
      throw new DomainError(
        failureCode,
        `MockSwiggyAdapter injected failure (${failureCode}) on ${method}`,
      );
    }
  }

  public async listRestaurants(): Promise<Restaurant[]> {
    await this.maybeDelayAndFail("listRestaurants");
    return this.catalog.map((r) => RestaurantSchema.parse(structuredClone(r)));
  }

  public async getRestaurant(id: string): Promise<Restaurant> {
    await this.maybeDelayAndFail("getRestaurant");
    const found = this.catalog.find((r) => r.id === id);
    if (!found) {
      throw new DomainError(
        "RESTAURANT_NOT_FOUND",
        `Restaurant "${id}" not found`,
      );
    }
    return RestaurantSchema.parse(structuredClone(found));
  }

  public async placeOrder(input: PlaceOrderInput): Promise<PlaceOrderResult> {
    const parsed = PlaceOrderInputSchema.parse(input);
    await this.maybeDelayAndFail("placeOrder");
    this.orderCounter += 1;
    return PlaceOrderResultSchema.parse({
      swiggyOrderRef: `SWG-${String(this.orderCounter).padStart(6, "0")}-${parsed.restaurantId}`,
    });
  }

  public async setPrepWindow(orderRef: string, readyBy: Date): Promise<void> {
    void orderRef;
    void readyBy;
    await this.maybeDelayAndFail("setPrepWindow");
  }

  public async requestBatchPickup(
    input: BatchPickupInput,
  ): Promise<BatchPickupResult> {
    BatchPickupInputSchema.parse(input);
    await this.maybeDelayAndFail("requestBatchPickup");
    this.batchCounter += 1;
    return BatchPickupResultSchema.parse({
      riderId: `rider-${String(this.batchCounter).padStart(3, "0")}`,
      etaMinutes: 12,
    });
  }

  public async grantReward(input: RewardInput): Promise<RewardResult> {
    RewardInputSchema.parse(input);
    await this.maybeDelayAndFail("grantReward");
    return RewardResultSchema.parse({
      granted: true,
      points: 25,
    });
  }
}
