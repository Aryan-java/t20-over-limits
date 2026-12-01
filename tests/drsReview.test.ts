import { test, expect } from "bun:test";
import { createDRSIncident, resolveDRSIncident, type DRSIncident } from "../src/lib/drsReview";

const incident = (over: Partial<DRSIncident> & Pick<DRSIncident, "reviewingSide" | "dismissalType">, evidence: DRSIncident["evidence"]): DRSIncident => ({
  onFieldDecision: over.reviewingSide === "batting" ? "out" : "not-out",
  ...over,
  evidence,
});

test("bowling team review: on-field decision is not out", () => {
  expect(createDRSIncident("bowling", "lbw", () => 0.1).onFieldDecision).toBe("not-out");
  expect(createDRSIncident("batting", "lbw", () => 0.1).onFieldDecision).toBe("out");
});

test("bowling team LBW review hitting overturns to OUT and keeps review", () => {
  const r = resolveDRSIncident(incident({ reviewingSide: "bowling", dismissalType: "lbw" }, { ballTrack: "hitting", edgeDetected: null, snickoPeak: 0 }));
  expect(r.finalDecision).toBe("out");
  expect(r.overturned).toBe(true);
  expect(r.reviewRetained).toBe(true);
});

test("batting team caught-behind review with no edge overturns to NOT OUT", () => {
  const r = resolveDRSIncident(incident({ reviewingSide: "batting", dismissalType: "caught-behind" }, { ballTrack: null, edgeDetected: false, snickoPeak: 5 }));
  expect(r.finalDecision).toBe("not-out");
  expect(r.overturned).toBe(true);
});

test("batting team caught-behind with edge stands and loses review", () => {
  const r = resolveDRSIncident(incident({ reviewingSide: "batting", dismissalType: "caught-behind" }, { ballTrack: null, edgeDetected: true, snickoPeak: 90 }));
  expect(r.finalDecision).toBe("out");
  expect(r.reviewRetained).toBe(false);
});

test("umpire's call keeps the on-field decision and the review", () => {
  const r = resolveDRSIncident(incident({ reviewingSide: "bowling", dismissalType: "lbw" }, { ballTrack: "umpires-call", edgeDetected: null, snickoPeak: 0 }));
  expect(r.finalDecision).toBe("not-out");
  expect(r.displayResult).toBe("UMPIRE'S CALL");
  expect(r.reviewRetained).toBe(true);
});