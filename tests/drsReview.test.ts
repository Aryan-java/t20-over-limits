import { test, expect } from "bun:test";
import {
  createDRSIncident,
  getDRSReplayBallPath,
  getDRSReplayVariation,
  resolveDRSIncident,
  type DRSIncident,
} from "../src/lib/drsReview";

const incident = (over: Partial<DRSIncident> & Pick<DRSIncident, "reviewingSide" | "dismissalType">, evidence: DRSIncident["evidence"]): DRSIncident => ({
  onFieldDecision: over.reviewingSide === "batting" ? "out" : "not-out",
  replaySeed: 417,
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

test("seeded broadcast variations are stable and provide more than 100 distinct replay setups", () => {
  expect(getDRSReplayVariation(417)).toEqual(getDRSReplayVariation(417));
  const setups = new Set(Array.from({ length: 200 }, (_, seed) => JSON.stringify(getDRSReplayVariation(seed))));
  expect(setups.size).toBeGreaterThan(100);
});

test("LBW replay path visibly follows frozen hitting and missing evidence", () => {
  const hitting = incident({ reviewingSide: "batting", dismissalType: "lbw" }, { ballTrack: "hitting", edgeDetected: null, snickoPeak: 0 });
  const missing = incident({ reviewingSide: "batting", dismissalType: "lbw" }, { ballTrack: "missing", edgeDetected: null, snickoPeak: 0 });
  const hitEnd = getDRSReplayBallPath(hitting)[16];
  const missEnd = getDRSReplayBallPath(missing)[16];
  expect(Math.abs(hitEnd.x)).toBeLessThan(0.1);
  expect(missEnd.x).toBeGreaterThan(0.8);
});

test("caught-behind replay path shows edge contact versus a clear miss", () => {
  const edge = incident({ reviewingSide: "batting", dismissalType: "caught-behind" }, { ballTrack: null, edgeDetected: true, snickoPeak: 90 });
  const miss = incident({ reviewingSide: "batting", dismissalType: "caught-behind" }, { ballTrack: null, edgeDetected: false, snickoPeak: 5 });
  const edgePath = getDRSReplayBallPath(edge);
  const missPath = getDRSReplayBallPath(miss);
  expect(Math.abs(edgePath[11].x - 0.42)).toBeLessThan(0.15);
  expect(missPath[11].x).toBeGreaterThan(0.55);
});