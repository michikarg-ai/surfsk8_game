import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { ParkSurface } from '../physics/ParkSurface';
import { SurfskateController } from '../physics/SurfskateController';
import { PumpLine } from './PumpLine';
import { FAROL_ROAD, roadGradeY, worldToRoad } from '../world/FarolRoad';

export type AspectMode = '16:9' | '9:16';
export type CameraStyle = 'follow' | 'filmer' | 'mural' | 'orbit';

export class SurfCamera {
  public camera: THREE.PerspectiveCamera;
  public aspectMode: AspectMode = '16:9';
  public cameraStyle: CameraStyle = 'follow';
  public orbitControls: OrbitControls | null = null;

  private currentPos = new THREE.Vector3(19.0, 2.4, 5.2);
  private currentLookAt = new THREE.Vector3(12.0, 1.1, 3.2);
  private smoothHeading = 1.38;
  private readonly pumpLine = new PumpLine();
  private parkSurface: ParkSurface | null = null;
  private readonly roadCoord = { s: 0, d: 0 };

  /** 0..1 zoom-in amount used for the SNAP slow-motion moment. */
  private snapZoom = 0;
  private snapZoomTimer = 0;

  /** Camera shake trauma timer & intensity for wipeouts / bails */
  private bailShakeTimer = 0;
  private bailShakeDuration = 0;
  private bailShakeIntensity = 0;

  /** Steady soft trembling (earthquake), 0..1 */
  private rumble = 0;
  private rumbleTime = 0;

  /** Indy Grab cinematic side-orbit camera state */
  private indyOrbitBlend = 0;
  private indyOrbitAngle = 0;
  private indyOrbitTimer = 0;
  private indyOrbitDuration = 0;

  constructor(domElement?: HTMLElement, parkSurface?: ParkSurface) {
    this.parkSurface = parkSurface ?? null;
    this.camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 1800);
    this.camera.position.copy(this.currentPos);

    if (domElement) {
      this.orbitControls = new OrbitControls(this.camera, domElement);
      this.orbitControls.enableDamping = true;
      this.orbitControls.dampingFactor = 0.05;
      this.orbitControls.maxPolarAngle = Math.PI / 2 + 0.08;
      this.orbitControls.minDistance = 1.0;
      this.orbitControls.maxDistance = 60.0;
      this.orbitControls.enabled = false;
    }
  }

  /** Punch the camera in toward the skater for a SNAP. */
  public triggerSnapZoom(duration = 1.3): void {
    this.snapZoomTimer = duration;
  }

  /** Trigger cinematic side-orbit camera sweep for Indy Grab in mid-air. */
  public triggerIndyOrbit(duration = 1.5): void {
    this.indyOrbitDuration = duration;
    this.indyOrbitTimer = duration;
  }

  /** Trigger an impactful camera shake when wiping out / bailing. */
  public triggerBailShake(duration = 0.38, intensity = 0.22): void {
    this.bailShakeDuration = duration;
    this.bailShakeTimer = duration;
    this.bailShakeIntensity = intensity;
  }

  /** Soft trembling of the ground; stays still for people who prefer reduced motion. */
  public setRumble(level: number): void {
    this.rumble = level > 0 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? Math.min(1, level) : 0;
  }

  public setAspectRatio(width: number, height: number): void {
    this.camera.aspect = width / Math.max(1, height);
    // Slightly wider vertical FOV in 9:16 Instagram Reel mode so the board & bowl walls stay framed
    const baseFov = this.aspectMode === '9:16' ? 72 : 60;
    this.camera.fov = baseFov;
    this.camera.updateProjectionMatrix();
  }

  public setCameraStyle(style: CameraStyle, target?: THREE.Vector3): void {
    this.cameraStyle = style;
    if (style === 'orbit') {
      if (this.orbitControls) {
        this.orbitControls.enabled = true;
        if (target) {
          this.orbitControls.target.copy(target);
          this.camera.position.set(target.x, target.y + 4.5, target.z + 8.0);
        } else {
          this.orbitControls.target.set(0, 0.8, 0);
          this.camera.position.set(0, 6.0, 11.0);
        }
        this.camera.lookAt(this.orbitControls.target);
        this.orbitControls.update();
      }
    } else {
      if (this.orbitControls) {
        this.orbitControls.enabled = false;
      }
    }
  }

  public cycleCameraStyle(target?: THREE.Vector3): CameraStyle {
    const order: CameraStyle[] = ['follow', 'filmer', 'mural', 'orbit'];
    const idx = (order.indexOf(this.cameraStyle) + 1) % order.length;
    this.setCameraStyle(order[idx], target);
    return this.cameraStyle;
  }

  /**
   * Sample max terrain height at the camera's (x, z) and two intermediate points
   * along the skater-to-camera horizontal segment so steep bowl walls lift the camera cleanly.
   */
  private sampleCameraTerrainHeight(
    surface: ParkSurface | null,
    skaterPos: THREE.Vector3,
    camX: number,
    camZ: number,
    fallbackHeight: number
  ): number {
    if (!surface) return fallbackHeight;
    const hCam = surface.sample(camX, camZ).height;
    const h85 = surface.sample(
      skaterPos.x + (camX - skaterPos.x) * 0.85,
      skaterPos.z + (camZ - skaterPos.z) * 0.85
    ).height;
    const h65 = surface.sample(
      skaterPos.x + (camX - skaterPos.x) * 0.65,
      skaterPos.z + (camZ - skaterPos.z) * 0.65
    ).height;
    return Math.max(hCam, h85, h65);
  }

  private isOnFarolHill(surface: ParkSurface | null, z: number): boolean {
    return surface?.getParkId() === 'nazare_farol' && z < FAROL_ROAD.sEnd;
  }

  /** Snap camera to a clean starting orientation behind the skater on reset. */
  public reset(ctrl: SurfskateController, parkSurface?: ParkSurface): void {
    const surface = parkSurface ?? this.parkSurface;
    this.snapZoom = 0;
    this.snapZoomTimer = 0;
    this.bailShakeTimer = 0;
    this.rumble = 0;
    this.indyOrbitBlend = 0;
    this.indyOrbitAngle = 0;
    this.indyOrbitTimer = 0;
    this.smoothHeading = ctrl.heading;
    this.pumpLine.reset(ctrl.heading);
    const forward = new THREE.Vector3(-Math.sin(this.smoothHeading), 0, -Math.cos(this.smoothHeading));
    const dist = this.aspectMode === '9:16' ? 4.3 : 3.85;
    const height = this.aspectMode === '9:16' ? 1.95 : 1.75;
    this.currentPos.copy(ctrl.position).addScaledVector(forward, -dist).add(new THREE.Vector3(0, height, 0));
    const terrainY = this.sampleCameraTerrainHeight(
      surface,
      ctrl.position,
      this.currentPos.x,
      this.currentPos.z,
      ctrl.currentSurface.height
    );
    this.currentPos.y = Math.max(this.currentPos.y, terrainY + 0.65);
    this.currentLookAt.copy(ctrl.position).addScaledVector(forward, 1.8).add(new THREE.Vector3(0, 0.85, 0));
    this.camera.position.copy(this.currentPos);
    this.camera.lookAt(this.currentLookAt);
  }

  public update(dt: number, ctrl: SurfskateController, parkSurface?: ParkSurface): void {
    if (parkSurface) {
      this.parkSurface = parkSurface;
    }
    const surface = parkSurface ?? this.parkSurface;
    if (this.cameraStyle === 'orbit') {
      if (this.orbitControls && this.orbitControls.enabled) {
        this.orbitControls.update();
      }
      return;
    }

    const clampedDt = Math.min(dt, 0.05);

    // SNAP zoom envelope: quick punch-in, hold, smooth release
    this.snapZoomTimer = Math.max(0, this.snapZoomTimer - clampedDt);
    const zoomTarget = this.snapZoomTimer > 0.35 ? 1 : this.snapZoomTimer / 0.35;
    this.snapZoom += (zoomTarget - this.snapZoom) * Math.min(1, (zoomTarget > this.snapZoom ? 10 : 4) * clampedDt);
    const zoomDistScale = 1 - 0.38 * this.snapZoom;

    // Indy Grab cinematic side-orbit camera envelope
    // Active both BEFORE the trick scores (while skater is airborne and initiating the grab)
    // and DURING slow motion (when INDYGRAB scores and slowMoTimer holds)
    if (this.indyOrbitTimer > 0) {
      this.indyOrbitTimer = Math.max(0, this.indyOrbitTimer - clampedDt);
    }

    const isAirGrabbing = !ctrl.isGrounded && (ctrl.indyGrabActive || ctrl.indyGrabAmount > 0.05);
    const isIndyActive = isAirGrabbing || this.indyOrbitTimer > 0;

    let targetBlend = 0;
    let targetAngle = 0;

    if (!ctrl.isGrounded && isIndyActive) {
      if (this.indyOrbitTimer > 0) {
        // During slow-mo: hold full blend, continue smooth orbit sweep through the side profile
        targetBlend = 1.0;
        const slowMoProgress = 1.0 - this.indyOrbitTimer / Math.max(0.01, this.indyOrbitDuration);
        // Sweeps dynamically from ~45 deg (0.78 rad) up to ~65 deg (1.13 rad) during slow motion
        targetAngle = 0.78 + Math.min(1.0, slowMoProgress * 1.1) * 0.35;
      } else {
        // Before slow-mo (during airborne grab wind-up / hold):
        // Sweep camera smoothly into position as skater tucks and reaches for the rail
        targetBlend = Math.min(1.0, ctrl.indyGrabAmount * 1.1);
        const holdProgress = Math.min(1.0, (ctrl.indyGrabHold || 0) / 0.26);
        targetAngle = Math.max(0.35, holdProgress * 0.78);
      }
    } else {
      // Skater touched down or not grabbing: smoothly return camera behind the board
      targetBlend = 0;
      targetAngle = 0;
      this.indyOrbitTimer = 0;
    }

    const blendRate = targetBlend > this.indyOrbitBlend ? 9.0 : 7.0;
    this.indyOrbitBlend += (targetBlend - this.indyOrbitBlend) * Math.min(1, blendRate * clampedDt);

    const angleRate = targetAngle > this.indyOrbitAngle ? 8.0 : 9.0;
    this.indyOrbitAngle += (targetAngle - this.indyOrbitAngle) * Math.min(1, angleRate * clampedDt);

    // Shortest-angle interpolation for heading
    // While pumping left and right the camera keeps to the line of travel instead of following every swing of the
    // board, but it catches up quickly during SNAP tricks or sharp 180 kick turns.
    let diff = this.pumpLine.update(clampedDt, ctrl) - this.smoothHeading;
    while (diff > Math.PI) diff -= Math.PI * 2;
    while (diff < -Math.PI) diff += Math.PI * 2;

    let headingRate = 2.8;
    if (ctrl.snapActive) {
      headingRate = 8.0;
    } else if (Math.abs(diff) > 1.2) {
      headingRate = Math.min(9.5, 2.8 + (Math.abs(diff) - 1.2) * 4.5);
    }
    this.smoothHeading += diff * Math.min(1, headingRate * clampedDt);

    const forward = new THREE.Vector3(-Math.sin(this.smoothHeading), 0, -Math.cos(this.smoothHeading));
    const right = new THREE.Vector3(Math.cos(this.smoothHeading), 0, -Math.sin(this.smoothHeading));

    const targetPos = new THREE.Vector3();
    const targetLook = new THREE.Vector3();
    const onFarolHill = this.isOnFarolHill(surface, ctrl.position.z);
    // Behind a skater going down a 17 degree road the ground is over a metre higher: keep the board in view
    const clearance = onFarolHill && this.cameraStyle === 'follow' ? 1.45 : 0.65;

    if (this.cameraStyle === 'follow') {
      // Dynamic THPS / Surf Flow Chase Cam
      // Stable during pumping: no lateral sway offset from rapid deck lean,
      // letting the skater carve and pump fluidly inside the frame while camera stays steady.
      const orbitAngle = this.indyOrbitAngle * this.indyOrbitBlend;
      // The camera rises with the wall being climbed; on the Farol hill only the height above the road counts
      const wallHeight = onFarolHill
        ? ctrl.position.y - roadGradeY(worldToRoad(ctrl.position.x, ctrl.position.z, this.roadCoord).s)
        : ctrl.position.y;
      const dist =
        (this.aspectMode === '9:16' ? 4.3 : 3.85) * zoomDistScale * (1 - 0.16 * this.indyOrbitBlend);
      const height =
        (this.aspectMode === '9:16' ? 1.95 : 1.75) *
        (1 - 0.25 * this.snapZoom) *
        (1 - 0.32 * this.indyOrbitBlend) +
        Math.max(0, wallHeight * (0.2 * (1 - 0.75 * this.indyOrbitBlend)));

      // Rotate camera offset from -forward towards +right (toe-side / frontside)
      // At orbitAngle = 0: exactly -forward (standard THPS rear chase cam)
      // At orbitAngle > 0: orbits around the skater toward their frontside / side profile
      const horizDir = forward
        .clone()
        .multiplyScalar(-Math.cos(orbitAngle))
        .addScaledVector(right, Math.sin(orbitAngle));

      targetPos
        .copy(ctrl.position)
        .addScaledVector(horizDir, dist)
        .add(new THREE.Vector3(0, height, 0));

      // Lock look-at target onto skater's chest & grabbed board during the orbit
      const lookDist = 1.8 * (1 - 0.82 * this.indyOrbitBlend);
      const lookHeight = 0.85 * (1 - 0.18 * this.indyOrbitBlend);

      targetLook
        .copy(ctrl.position)
        .addScaledVector(forward, lookDist)
        .add(new THREE.Vector3(0, lookHeight, 0));
    } else if (this.cameraStyle === 'filmer') {
      // Low-angle Fisheye Instagram Filmer Cam riding along the pocket
      const dist = (this.aspectMode === '9:16' ? 2.65 : 2.35) * zoomDistScale * (1 - 0.15 * this.indyOrbitBlend);
      const side = Math.cos(performance.now() * 0.0004) * 1.15 + 0.55 - 0.9 * this.indyOrbitBlend;
      targetPos
        .copy(ctrl.position)
        .addScaledVector(forward, -dist)
        .addScaledVector(right, side)
        .add(new THREE.Vector3(0, 0.72 * (1 - 0.25 * this.indyOrbitBlend), 0));

      targetLook.copy(ctrl.position).add(new THREE.Vector3(0, 0.65, 0));
    } else {
      // 3. Sunset Palm-Tree Mural Showcase Angle
      // Cinematic broadcast rail camera framing the skater with the East Sunset Palm Mural behind.
      // Dynamic dolly & minimum distance buffer ensures the skater is NEVER lost or clipped through.
      const railX = THREE.MathUtils.clamp(ctrl.position.x - 4.6, 6.0, 11.8);
      const railZ = THREE.MathUtils.clamp(ctrl.position.z + 0.6 + Math.sin(performance.now() * 0.0004) * 0.8, -1.0, 8.5);
      const baseHeight = Math.max(1.85, ctrl.position.y + (this.aspectMode === '9:16' ? 2.1 : 1.75));

      targetPos.set(railX, baseHeight, railZ);

      // Always focus cleanly on the skater's upper torso so they remain perfectly framed
      targetLook.copy(ctrl.position).add(new THREE.Vector3(0, 0.78, 0));

      // Enforce safe minimum distance buffer:
      // If the skater skates directly toward or past the camera rail, smoothly dolly back & crane up
      const toCam = targetPos.clone().sub(ctrl.position);
      const horizDist = Math.hypot(toCam.x, toCam.z);
      const minDist = this.aspectMode === '9:16' ? 4.4 : 3.8;

      if (horizDist < minDist) {
        const safeDir = horizDist > 0.01
          ? new THREE.Vector2(toCam.x, toCam.z).normalize()
          : new THREE.Vector2(-1, 0); // fallback: step back westward
        targetPos.x = ctrl.position.x + safeDir.x * minDist;
        targetPos.z = ctrl.position.z + safeDir.y * minDist;
        // Crane up smoothly when close to give a clean overhead/downward view of the bowl
        targetPos.y += (minDist - horizDist) * 0.55;
      }
    }

    // Terrain-aware ground clearance: sample concrete height at the camera's (x, z)
    // and along the skater-to-camera segment so steep bowl walls lift the camera cleanly.
    const targetTerrainY = this.sampleCameraTerrainHeight(
      surface,
      ctrl.position,
      targetPos.x,
      targetPos.z,
      ctrl.currentSurface.height
    );
    const minSafeY = targetTerrainY + clearance;
    if (targetPos.y < minSafeY) targetPos.y = minSafeY;

    // Smooth position & look-at lerp for steady chase cam feel
    const posLerpRate = this.indyOrbitBlend > 0.05 ? 12.0 : this.cameraStyle === 'follow' ? 8.5 : 14.0;
    const lookLerpRate = this.indyOrbitBlend > 0.05 ? 14.0 : this.cameraStyle === 'follow' ? 10.0 : 18.0;
    const posLerpAlpha = Math.min(1, posLerpRate * clampedDt);
    this.currentPos.x = THREE.MathUtils.lerp(this.currentPos.x, targetPos.x, posLerpAlpha);
    this.currentPos.z = THREE.MathUtils.lerp(this.currentPos.z, targetPos.z, posLerpAlpha);

    // Fast upward lift when approaching steep bowl walls, smooth decay back over open ground
    const curTerrainY = this.sampleCameraTerrainHeight(
      surface,
      ctrl.position,
      this.currentPos.x,
      this.currentPos.z,
      ctrl.currentSurface.height
    );
    const curMinSafeY = curTerrainY + clearance;
    const desiredY = Math.max(targetPos.y, curMinSafeY);
    const yLerpRate = desiredY > this.currentPos.y
      ? Math.max(posLerpRate, 20.0)
      : Math.min(posLerpRate, 7.5);
    this.currentPos.y = THREE.MathUtils.lerp(
      this.currentPos.y,
      desiredY,
      Math.min(1, yLerpRate * clampedDt)
    );
    this.currentPos.y = Math.max(this.currentPos.y, curTerrainY + 0.45);
    this.currentLookAt.lerp(targetLook, Math.min(1, lookLerpRate * clampedDt));

    // Wipeout impact camera shake
    if (this.bailShakeTimer > 0) {
      this.bailShakeTimer = Math.max(0, this.bailShakeTimer - clampedDt);
      const shakeFactor = this.bailShakeTimer / Math.max(0.01, this.bailShakeDuration);
      const s = this.bailShakeIntensity * shakeFactor;
      const shakeX = (Math.random() - 0.5) * s * 2;
      const shakeY = (Math.random() - 0.5) * s * 1.5;
      const shakeZ = (Math.random() - 0.5) * s * 2;
      this.currentPos.add(new THREE.Vector3(shakeX, shakeY, shakeZ));
      this.currentLookAt.add(new THREE.Vector3(shakeX * 0.5, shakeY * 0.5, shakeZ * 0.5));
    }

    this.camera.position.copy(this.currentPos);
    // Hard safety floor after lerping & shake so single-sided concrete backface clipping is impossible
    const finalGroundY = surface
      ? surface.sample(this.camera.position.x, this.camera.position.z).height
      : ctrl.currentSurface.height;
    this.camera.position.y = Math.max(this.camera.position.y, finalGroundY + 0.45);
    this.camera.lookAt(this.currentLookAt);
    if (this.rumble > 0) {
      // Turns and lifts the finished view only, so the camera never drifts away
      this.rumbleTime += clampedDt;
      const rt = this.rumbleTime;
      const a = this.rumble;
      this.camera.position.y += Math.max(0, 0.012 + 0.012 * Math.sin(rt * 47)) * a;
      this.camera.rotateX((Math.sin(rt * 53) + 0.6 * Math.sin(rt * 31 + 1)) * 0.0022 * a);
      this.camera.rotateZ((Math.sin(rt * 41 + 2) + 0.6 * Math.sin(rt * 23)) * 0.0026 * a);
    }

    // Dynamic FOV boost with speed & Surf-Zone Overdrive (+6° to +8°) / Perfect Pump Kick
    const baseFov = this.cameraStyle === 'filmer' ? 76 : this.aspectMode === '9:16' ? 70 : 60;
    const speedFovBoost = Math.min(12, ctrl.speed * 0.75);

    let surfZoneFovKick = 0;
    if (ctrl.isSurfZoneActive) {
      surfZoneFovKick += 6.5;
    }
    if (ctrl.perfectPumpFlashTimer > 0) {
      surfZoneFovKick += 4.0 * (ctrl.perfectPumpFlashTimer / 0.45);
    }
    surfZoneFovKick = Math.min(8.0, surfZoneFovKick);

    const targetFov = (baseFov + speedFovBoost + surfZoneFovKick) * (1 - 0.22 * this.snapZoom);
    if (Math.abs(targetFov - this.camera.fov) > 0.05) {
      const fovRate = this.snapZoom > 0.01 ? 14.0 : ctrl.perfectPumpFlashTimer > 0 ? 10.0 : 6.0;
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, targetFov, Math.min(1, fovRate * clampedDt));
      this.camera.updateProjectionMatrix();
    }
  }
}
