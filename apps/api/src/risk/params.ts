export interface RiskParams {
  W: {
    lateness: number;
    noShow: number;
    congestion: number;
  };
  LATE_CAP_MIN: number;
  MIN_HISTORY: number;
  T_WARN: number;
  T_REDIRECT: number;
  EXTEND_HOLD_MINUTES: number;
  REDIRECT_LOOKAHEAD_MINUTES: number;
  RISK_COOLDOWN_MINUTES: number;
}

// All default risk parameters are ASSUMPTION values pending P8 simulation calibration.
export const DEFAULT_RISK_PARAMS: RiskParams = Object.freeze({
  W: Object.freeze({
    lateness: 0.55, // ASSUMPTION
    noShow: 0.25, // ASSUMPTION
    congestion: 0.2, // ASSUMPTION
  }),
  LATE_CAP_MIN: 30, // ASSUMPTION
  MIN_HISTORY: 3, // ASSUMPTION
  T_WARN: 0.35, // ASSUMPTION
  T_REDIRECT: 0.65, // ASSUMPTION
  EXTEND_HOLD_MINUTES: 10, // ASSUMPTION
  REDIRECT_LOOKAHEAD_MINUTES: 30, // ASSUMPTION
  RISK_COOLDOWN_MINUTES: 10, // ASSUMPTION
});
