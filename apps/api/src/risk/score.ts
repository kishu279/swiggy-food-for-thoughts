import type { RiskParams } from "./params.js";

export interface RiskScoreInputs {
  now: Date;
  readyAt: Date | null;
  slotStartsAt: Date;
  priorOrders: number;
  priorFailedPickups: number;
  slotBooked: number;
  slotCapacity: number;
}

export interface RiskScoreResult {
  risk: number;
  factors: {
    latenessNorm: number;
    noShowRate: number;
    congestionNorm: number;
    latenessMinutes: number;
  };
}

export interface RedirectTargetRef {
  hubId: string;
  hubName: string;
  slotId: string;
  slotStartsAt: Date;
  slotEndsAt: Date;
  capacity: number;
  distanceKm: number;
}

export type ChosenRiskAction =
  | { type: "NO_ACTION" }
  | { type: "EXTEND_HOLD"; minutes: number }
  | { type: "NOTIFY_GROUP_MEMBER"; orderId: string }
  | { type: "MOVE_TO_NEAREST_HUB"; target: RedirectTargetRef };

export interface ChooseActionInput {
  risk: number;
  holdUntil: Date;
  maxHoldUntil: Date;
  qualifyingGroupmateOrderId: string | null;
  redirectTarget: RedirectTargetRef | null;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
}

export function scoreRisk(
  inputs: RiskScoreInputs,
  params: RiskParams,
): RiskScoreResult {
  const baselineMs = Math.max(
    inputs.readyAt ? inputs.readyAt.getTime() : 0,
    inputs.slotStartsAt.getTime(),
  );
  const latenessMinutes = Math.max(
    0,
    (inputs.now.getTime() - baselineMs) / 60_000,
  );
  const latenessNorm = clamp01(
    params.LATE_CAP_MIN > 0 ? latenessMinutes / params.LATE_CAP_MIN : 0,
  );
  const noShowRate =
    inputs.priorOrders >= params.MIN_HISTORY && inputs.priorOrders > 0
      ? clamp01(inputs.priorFailedPickups / inputs.priorOrders)
      : 0;
  const congestionNorm =
    inputs.slotCapacity > 0
      ? clamp01(inputs.slotBooked / inputs.slotCapacity)
      : 0;

  const risk = clamp01(
    params.W.lateness * latenessNorm +
      params.W.noShow * noShowRate +
      params.W.congestion * congestionNorm,
  );

  return {
    risk,
    factors: {
      latenessNorm,
      noShowRate,
      congestionNorm,
      latenessMinutes,
    },
  };
}

export function chooseAction(
  input: ChooseActionInput,
  params: RiskParams,
): ChosenRiskAction {
  if (input.risk < params.T_WARN) {
    return { type: "NO_ACTION" };
  }

  if (input.risk < params.T_REDIRECT) {
    if (input.qualifyingGroupmateOrderId !== null) {
      return {
        type: "NOTIFY_GROUP_MEMBER",
        orderId: input.qualifyingGroupmateOrderId,
      };
    }
    return {
      type: "EXTEND_HOLD",
      minutes: params.EXTEND_HOLD_MINUTES,
    };
  }

  if (input.redirectTarget !== null) {
    return {
      type: "MOVE_TO_NEAREST_HUB",
      target: input.redirectTarget,
    };
  }

  if (input.holdUntil.getTime() < input.maxHoldUntil.getTime()) {
    return {
      type: "EXTEND_HOLD",
      minutes: params.EXTEND_HOLD_MINUTES,
    };
  }

  return { type: "NO_ACTION" };
}
