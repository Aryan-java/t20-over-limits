import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { Badge } from "@/components/ui/badge";
import { DRSIncident, getDRSReplayBallPath, getDRSReplayVariation } from "@/lib/drsReview";

interface Palette {
  background: string;
  foreground: string;
  primary: string;
  accent: string;
  muted: string;
  grass: string;
  stadium: string;
  ball: string;
  stumps: string;
  boundary: string;
}

interface Props {
  incident: DRSIncident;
  reviewed?: boolean;
}

function hslTokenToHex(token: string): string {
  const [rawHue, rawSaturation, rawLightness] = token.replace(/%/g, "").trim().split(/[\s,]+/).map(Number);
  if ([rawHue, rawSaturation, rawLightness].some(value => !Number.isFinite(value))) return "";

  const hue = ((rawHue % 360) + 360) % 360;
  const saturation = rawSaturation / 100;
  const lightness = rawLightness / 100;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const section = hue / 60;
  const intermediate = chroma * (1 - Math.abs(section % 2 - 1));
  const match = lightness - chroma / 2;
  const rgb = section < 1 ? [chroma, intermediate, 0]
    : section < 2 ? [intermediate, chroma, 0]
      : section < 3 ? [0, chroma, intermediate]
        : section < 4 ? [0, intermediate, chroma]
          : section < 5 ? [intermediate, 0, chroma]
            : [chroma, 0, intermediate];

  return `#${rgb.map(channel => Math.round((channel + match) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function readPalette(): Palette | null {
  const styles = getComputedStyle(document.documentElement);
  const read = (name: string) => hslTokenToHex(styles.getPropertyValue(`--${name}`));
  const palette = {
    background: read("background"),
    foreground: read("foreground"),
    primary: read("primary"),
    accent: read("accent"),
    muted: read("muted"),
    grass: read("cricket-green"),
    stadium: read("cricket-pitch"),
    ball: read("cricket-ball"),
    stumps: read("cricket-stumps"),
    boundary: read("cricket-boundary"),
  };
  return Object.values(palette).every(Boolean) ? palette : null;
}

function createGrassTexture(base: string): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const channels = [1, 3, 5].map(offset => Number.parseInt(base.slice(offset, offset + 2), 16));

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const index = (y * size + x) * 4;
      const mowingStripe = Math.floor(y / 14) % 2 === 0 ? 0.88 : 1.08;
      const grain = 0.94 + Math.abs(Math.sin(x * 12.98 + y * 78.23)) * 0.12;
      const shade = mowingStripe * grain;
      data[index] = Math.min(255, channels[0] * shade);
      data[index + 1] = Math.min(255, channels[1] * shade);
      data[index + 2] = Math.min(255, channels[2] * shade);
      data[index + 3] = 255;
    }
  }

  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(8, 12);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

function CrowdRing({ palette }: { palette: Palette }) {
  const crowdRef = useRef<THREE.InstancedMesh>(null);
  const count = 8 * 40;
  const geometry = useMemo(() => new THREE.SphereGeometry(0.075, 5, 4), []);
  const material = useMemo(() => new THREE.MeshBasicMaterial({ color: palette.foreground }), [palette.foreground]);

  useEffect(() => {
    const crowd = crowdRef.current;
    if (!crowd) return;
    const marker = new THREE.Object3D();
    const colors = [palette.foreground, palette.primary, palette.accent].map(color => new THREE.Color(color));

    for (let row = 0; row < 8; row += 1) {
      for (let seat = 0; seat < 40; seat += 1) {
        const index = row * 40 + seat;
        const angle = (seat / 40) * Math.PI * 2;
        const radius = 23.4 + row * 0.26;
        marker.position.set(Math.sin(angle) * radius, 1 + row * 0.39, Math.cos(angle) * radius);
        marker.scale.set(1, 1.5, 1);
        marker.updateMatrix();
        crowd.setMatrixAt(index, marker.matrix);
        crowd.setColorAt(index, colors[(seat + row * 2) % colors.length]);
      }
    }

    crowd.instanceMatrix.needsUpdate = true;
    if (crowd.instanceColor) crowd.instanceColor.needsUpdate = true;
  }, [palette, geometry, material]);

  return <instancedMesh ref={crowdRef} args={[geometry, material, count]} />;
}

function Wickets({ z, palette }: { z: number; palette: Palette }) {
  return (
    <group position={[0, 0.08, z]}>
      {[-0.22, 0, 0.22].map(x => (
        <mesh key={x} position={[x, 0.38, 0]}>
          <cylinderGeometry args={[0.035, 0.035, 0.76, 8]} />
          <meshStandardMaterial color={palette.stumps} roughness={0.45} />
        </mesh>
      ))}
      <mesh position={[0, 0.78, 0]}>
        <boxGeometry args={[0.52, 0.045, 0.075]} />
        <meshStandardMaterial color={palette.stumps} roughness={0.45} />
      </mesh>
    </group>
  );
}

function PlayerFigure({ palette, keeper = false, batter = false }: { palette: Palette; keeper?: boolean; batter?: boolean }) {
  const shirtColor = keeper ? palette.accent : palette.primary;
  const legWidth = keeper ? 0.17 : 0.12;

  return (
    <>
      <mesh position={[0, 1.08, 0]}>
        <capsuleGeometry args={[0.22, 0.43, 4, 8]} />
        <meshStandardMaterial color={shirtColor} roughness={0.72} />
      </mesh>
      <mesh position={[0, 1.67, 0]}>
        <sphereGeometry args={[0.19, 12, 10]} />
        <meshStandardMaterial color={palette.foreground} roughness={0.8} />
      </mesh>
      <mesh position={[0, 1.81, 0]}>
        <sphereGeometry args={[0.205, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.55]} />
        <meshStandardMaterial color={palette.muted} roughness={0.58} />
      </mesh>
      {[-1, 1].map(side => (
        <group key={side}>
          <mesh position={[side * 0.12, 0.39, 0]} rotation={[0, 0, side * -0.035]}>
            <capsuleGeometry args={[legWidth, 0.48, 4, 7]} />
            <meshStandardMaterial color={palette.foreground} roughness={0.82} />
          </mesh>
          <mesh position={[side * 0.34, 1.1, batter ? -0.06 : 0]} rotation={[0, 0, side * 0.22]}>
            <capsuleGeometry args={[0.085, 0.38, 4, 7]} />
            <meshStandardMaterial color={shirtColor} roughness={0.74} />
          </mesh>
        </group>
      ))}
      {batter && (
        <group position={[0.42, 0.94, -0.2]} rotation={[0.28, 0, 0.42]}>
          <mesh position={[0, -0.27, 0]}>
            <boxGeometry args={[0.22, 0.78, 0.07]} />
            <meshStandardMaterial color={palette.accent} roughness={0.66} />
          </mesh>
          <mesh position={[0, 0.3, 0]}>
            <cylinderGeometry args={[0.035, 0.035, 0.5, 7]} />
            <meshStandardMaterial color={palette.foreground} roughness={0.6} />
          </mesh>
        </group>
      )}
      {keeper && (
        <mesh position={[0, 1.1, -0.25]}>
          <sphereGeometry args={[0.19, 10, 8]} />
          <meshStandardMaterial color={palette.accent} roughness={0.75} />
        </mesh>
      )}
    </>
  );
}

function ReplayWorld({ incident, reviewed, palette, markReady }: {
  incident: DRSIncident;
  reviewed: boolean;
  palette: Palette;
  markReady: () => void;
}) {
  const ballRef = useRef<THREE.Mesh>(null);
  const batterRef = useRef<THREE.Group>(null);
  const bowlerRef = useRef<THREE.Group>(null);
  const elapsed = useRef(0);
  const ready = useRef(false);
  const variation = useMemo(() => getDRSReplayVariation(incident.replaySeed), [incident.replaySeed]);
  const points = useMemo(() => getDRSReplayBallPath(incident, variation), [incident, variation]);
  const ballCurve = useMemo(
    () => new THREE.CatmullRomCurve3(points.map(point => new THREE.Vector3(point.x, point.y, point.z))),
    [points],
  );
  const grassTexture = useMemo(() => createGrassTexture(palette.grass), [palette.grass]);
  const pitchColor = useMemo(() => new THREE.Color(palette.accent).multiplyScalar(0.54).getStyle(), [palette.accent]);
  const cameraViews = useMemo(() => [
    new THREE.Vector3(9.4, 5.7, 7.6),
    new THREE.Vector3(-9.2, 5.2, 2.8),
    new THREE.Vector3(0, 4.8, -12.4),
    new THREE.Vector3(0, 4.8, 12.4),
  ], []);

  useEffect(() => () => grassTexture.dispose(), [grassTexture]);

  useFrame(({ camera }, delta) => {
    elapsed.current += Math.min(delta, 0.05) * variation.deliveryPace * (reviewed ? 0.62 : 1);
    const cycle = 5.4;
    const cyclePosition = (elapsed.current % cycle) / cycle;
    const deliveryProgress = Math.min(cyclePosition / 0.66, 1);
    const position = ballCurve.getPoint(deliveryProgress);
    ballRef.current?.position.copy(position);

    const viewNumber = (Math.floor(cyclePosition * 4) + variation.cameraStyle + variation.cameraCut) % cameraViews.length;
    const activeView = cameraViews[viewNumber];
    camera.position.lerp(activeView, 1 - Math.exp(-delta * 3.8));
    camera.lookAt(0, 0.85, 0);

    if (batterRef.current) {
      const contactFrame = incident.dismissalType === "lbw" ? 0.86 : 0.69;
      const swingFrame = Math.max(0, 1 - Math.abs(deliveryProgress - contactFrame) / 0.14);
      const edgeSwing = incident.dismissalType === "caught-behind" && incident.evidence.edgeDetected === true ? swingFrame * 0.34 : 0;
      batterRef.current.rotation.z = edgeSwing;
    }
    if (bowlerRef.current) bowlerRef.current.rotation.z = Math.sin(elapsed.current * 2.5) * 0.045;
    if (!ready.current) {
      ready.current = true;
      markReady();
    }
  });

  return (
    <>
      <color attach="background" args={[palette.background]} />
      <fog attach="fog" args={[palette.background, 31, 78]} />
      <ambientLight intensity={1.05} />
      <directionalLight position={[8, 15, 5]} intensity={2.2} />
      <directionalLight position={[-10, 10, -5]} intensity={1.1} color={palette.accent} />
      <pointLight position={[0, 12, 0]} intensity={32} distance={38} color={palette.foreground} />

      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.08, 0]}>
        <planeGeometry args={[60, 76]} />
        <meshStandardMaterial map={grassTexture} roughness={0.94} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.025, 0]}>
        <torusGeometry args={[18.5, 0.055, 5, 96]} />
        <meshBasicMaterial color={palette.boundary} />
      </mesh>

      <mesh position={[0, 2.7, 0]}>
        <cylinderGeometry args={[26, 28, 6, 72, 1, true]} />
        <meshStandardMaterial color={palette.stadium} side={THREE.DoubleSide} roughness={0.94} />
      </mesh>
      {[0.9, 1.1, 4.5].map((height, index) => (
        <mesh key={height} position={[0, height, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <torusGeometry args={[index === 2 ? 25.8 : 24.9, index === 1 ? 0.14 : 0.065, 5, 96]} />
          <meshBasicMaterial color={index === 1 ? palette.primary : palette.boundary} />
        </mesh>
      ))}
      <CrowdRing palette={palette} />

      <mesh position={[0, 0.045, 0]}>
        <boxGeometry args={[3.1, 0.09, 13.2]} />
        <meshStandardMaterial color={pitchColor} roughness={0.9} />
      </mesh>
      {[-6.3, 6.3].map(z => (
        <mesh key={z} position={[0, 0.11, z]}>
          <boxGeometry args={[2.1, 0.025, 0.06]} />
          <meshBasicMaterial color={palette.foreground} />
        </mesh>
      ))}
      <mesh position={[0, 0.11, 0]}>
        <boxGeometry args={[0.04, 0.02, 12.3]} />
        <meshBasicMaterial color={palette.foreground} transparent opacity={0.52} />
      </mesh>

      <Wickets z={3.55} palette={palette} />
      <Wickets z={-6.15} palette={palette} />
      <group ref={bowlerRef} position={[0, 0, -5.3]}>
        <PlayerFigure palette={palette} />
      </group>
      <group ref={batterRef} position={[variation.batterOffset, 0, 2.55]}>
        <PlayerFigure palette={palette} batter />
      </group>
      {incident.dismissalType === "caught-behind" && (
        <group position={[0, 0, 5.2]} scale={[0.88, 0.88, 0.88]}>
          <PlayerFigure palette={palette} keeper />
        </group>
      )}

      {reviewed && (
        <mesh>
          <tubeGeometry args={[ballCurve, 72, 0.018, 6, false]} />
          <meshBasicMaterial color={palette.accent} transparent opacity={0.9} />
        </mesh>
      )}
      <mesh ref={ballRef}>
        <sphereGeometry args={[0.115, 14, 12]} />
        <meshStandardMaterial color={palette.ball} roughness={0.28} metalness={0.06} />
      </mesh>
      <mesh position={[0, 0.14, 0]}>
        <sphereGeometry args={[0.03, 8, 6]} />
        <meshBasicMaterial color={palette.foreground} />
      </mesh>
    </>
  );
}

const DRSReplay3D = ({ incident, reviewed = false }: Props) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [palette, setPalette] = useState<Palette | null>(null);
  const markReady = useCallback(() => {
    if (hostRef.current) hostRef.current.dataset.sceneReady = "1";
  }, []);

  useEffect(() => {
    setPalette(readPalette());
  }, []);

  return (
    <div
      ref={hostRef}
      data-scene-ready="0"
      role="img"
      aria-label={incident.dismissalType === "lbw" ? "Three-dimensional LBW broadcast replay" : "Three-dimensional caught-behind broadcast replay"}
      className="relative aspect-[16/9] overflow-hidden rounded-md border bg-background"
    >
      {palette && (
        <Canvas camera={{ position: [9.4, 5.7, 7.6], fov: 40, near: 0.1, far: 100 }} dpr={[1, 1.35]} gl={{ antialias: true, alpha: false }}>
          <ReplayWorld incident={incident} reviewed={reviewed} palette={palette} markReady={markReady} />
        </Canvas>
      )}
      <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-2 p-3">
        <Badge variant="secondary">{reviewed ? "REVIEW REPLAY" : "STADIUM REPLAY"}</Badge>
        <Badge variant="outline" className="bg-background/80">{incident.dismissalType === "lbw" ? "LBW · MULTI-ANGLE" : "EDGE · MULTI-ANGLE"}</Badge>
      </div>
      {reviewed && (
        <div className="pointer-events-none absolute bottom-3 left-3">
          <Badge variant="secondary">Ball path analysis</Badge>
        </div>
      )}
    </div>
  );
};

export default DRSReplay3D;