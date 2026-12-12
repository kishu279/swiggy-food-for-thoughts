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

// Retained at 0.35 / 0.65 (see D-025). Calibrated (0.20, 0.85) is simulation-optimal under the assumed
// model but not adopted as product default because T_REDIRECT=0.85 disables redirects without history (max 0.75).
export const DEFAULT_RISK_PARAMS: RiskParams = Object.freeze({
  W: Object.freeze({
    lateness: 0.55, // ASSUMPTION
    noShow: 0.25, // ASSUMPTION
    congestion: 0.2, // ASSUMPTION
  }),
  LATE_CAP_MIN: 30, // ASSUMPTION
  MIN_HISTORY: 3, // ASSUMPTION
  T_WARN: 0.35, // ASSUMPTION (kept per D-025)
  T_REDIRECT: 0.65, // ASSUMPTION (kept per D-025)
  EXTEND_HOLD_MINUTES: 10, // ASSUMPTION
  REDIRECT_LOOKAHEAD_MINUTES: 30, // ASSUMPTION
  RISK_COOLDOWN_MINUTES: 10, // ASSUMPTION
});
