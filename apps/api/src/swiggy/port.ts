import type {
  BatchPickupInput,
  BatchPickupResult,
  PlaceOrderInput,
  PlaceOrderResult,
  Restaurant,
  RewardInput,
  RewardResult,
} from "@campus-drop/shared";

export interface SwiggyPort {
  listRestaurants(): Promise<Restaurant[]>;
  getRestaurant(id: string): Promise<Restaurant>;
  placeOrder(input: PlaceOrderInput): Promise<PlaceOrderResult>;
  setPrepWindow(orderRef: string, readyBy: Date): Promise<void>;
  requestBatchPickup(input: BatchPickupInput): Promise<BatchPickupResult>;
  grantReward(input: RewardInput): Promise<RewardResult>;
}
