export type DRSReviewSide = "batting" | "bowling";
export type DRSDismissalType = "lbw" | "caught-behind";
export type DRSOnFieldDecision = "out" | "not-out";
export type DRSBallTrack = "missing" | "umpires-call" | "hitting";

export interface DRSIncident {
  reviewingSide: DRSReviewSide;
  dismissalType: DRSDismissalType;
  onFieldDecision: DRSOnFieldDecision;
  replaySeed: number;
  evidence: {
    ballTrack: DRSBallTrack | null;
    edgeDetected: boolean | null;
    snickoPeak: number;
  };
}

export interface DRSReplayVariation {
  cameraStyle: number;
  cameraCut: number;
  deliveryPace: number;
  batterOffset: number;
  flightDrift: number;
  bounceOffset: number;
}

export interface DRSReplayPoint {
  x: number;
  y: number;
  z: number;
}

export interface DRSResolution {
  finalDecision: DRSOnFieldDecision;
  displayResult: "OUT" | "NOT OUT" | "UMPIRE'S CALL";
  overturned: boolean;
  reviewRetained: boolean;
}

export function createDRSIncident(
  reviewingSide: DRSReviewSide,
  dismissalType: DRSDismissalType,
  random: () => number = Math.random,
): DRSIncident {
  // The replay look is frozen with the incident, just like the ruling evidence.
  const replaySeed = Math.min(0xffffffff, Math.max(0, Math.floor(random() * 0x100000000)));
  const onFieldDecision: DRSOnFieldDecision = reviewingSide === "batting" ? "out" : "not-out";

  if (dismissalType === "lbw") {
    const roll = random();
    const ballTrack: DRSBallTrack = reviewingSide === "batting"
      ? roll < 0.25 ? "missing" : roll < 0.43 ? "umpires-call" : "hitting"
      : roll < 0.4 ? "hitting" : roll < 0.55 ? "umpires-call" : "missing";
    return {
      reviewingSide,
      dismissalType,
      onFieldDecision,
      replaySeed,
      evidence: { ballTrack, edgeDetected: null, snickoPeak: 0 },
    };
  }

  const edgeDetected = reviewingSide === "batting" ? random() >= 0.25 : random() < 0.4;
  const snickoPeak = edgeDetected ? 78 + Math.floor(random() * 20) : Math.floor(random() * 14);
  return {
    reviewingSide,
    dismissalType,
    onFieldDecision,
    replaySeed,
    evidence: { ballTrack: null, edgeDetected, snickoPeak },
  };
}

export function getDRSReplayVariation(seed: number): DRSReplayVariation {
  let state = seed >>> 0;
  const random = () => {
    let value = state += 0x6d2b79f5;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 0x100000000;
  };

  return {
    cameraStyle: Math.floor(random() * 4),
    cameraCut: Math.floor(random() * 4),
    deliveryPace: 0.88 + random() * 0.24,
    batterOffset: -0.15 + random() * 0.3,
    flightDrift: -0.22 + random() * 0.44,
    bounceOffset: -0.18 + random() * 0.36,
  };
}

export function getDRSReplayBallPath(
  incident: DRSIncident,
  variation = getDRSReplayVariation(incident.replaySeed),
): DRSReplayPoint[] {
  const isLBW = incident.dismissalType === "lbw";
  const track = incident.evidence.ballTrack;
  const targetX = isLBW
    ? track === "missing" ? 0.86 : track === "umpires-call" ? 0.25 : 0.03
    : incident.evidence.edgeDetected ? 0.42 : 0.82;
  const endY = isLBW ? 0.47 : 0.72;
  const endZ = isLBW ? 3.55 : 5.4;

  return Array.from({ length: 17 }, (_, index) => {
    const progress = index / 16;
    return {
      x: targetX * progress + variation.flightDrift * Math.sin(Math.PI * progress) * 0.38,
      y: 1.65 * (1 - progress) + endY * progress + 0.32 * Math.sin(Math.PI * progress),
      z: -5.7 + (endZ + 5.7) * progress + variation.bounceOffset * Math.sin(Math.PI * progress),
    };
  });
}

export function resolveDRSIncident(incident: DRSIncident): DRSResolution {
  const umpireCall = incident.evidence.ballTrack === "umpires-call";
  const evidenceSupportsOut = incident.dismissalType === "lbw"
    ? incident.evidence.ballTrack === "hitting"
    : incident.evidence.edgeDetected === true;
  const finalDecision: DRSOnFieldDecision = umpireCall
    ? incident.onFieldDecision
    : evidenceSupportsOut ? "out" : "not-out";
  const overturned = finalDecision !== incident.onFieldDecision;

  return {
    finalDecision,
    displayResult: umpireCall ? "UMPIRE'S CALL" : finalDecision === "out" ? "OUT" : "NOT OUT",
    overturned,
    reviewRetained: overturned || umpireCall,
  };
}