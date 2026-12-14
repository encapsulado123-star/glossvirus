import * as THREE from 'three';
import {
  AudioReactiveState,
  MicrophoneAudioAnalyzer,
  ZERO_AUDIO_STATE,
} from './audioReactivity';
import {
  CANVAS_BG_HEX,
  ClusterSide,
  DEFAULT_SIMULATION_PARAMS,
  MERGE_DURATION_SECONDS,
  MergeKinematics,
  SEPARATE_DURATION_SECONDS,
  SimulationParams,
  evaluateClusterMotion,
  evaluateMergeKinematics,
  wrapLoopTime,
} from './clusterMath';
import { createDepthGradientMaterial } from './depthGradientShader';
import {
  ClusterWorldTransform,
  PhysicsSphere,
  computeSquashScales,
  createSphereSwarm,
  getSwarmSpec,
  pokeSphereSwarm,
  stepCrossClusterMerge,
  stepSphereSwarm,
} from './spherePhysics';

export type MergeMode = 'separated' | 'merging' | 'merged' | 'separating';

export interface StageStatusSnapshot {
  timeSeconds: number;
  isPlaying: boolean;
  leftCount: number;
  rightCount: number;
  mergeMode: MergeMode;
  mergeProgress: number;
  audioActive: boolean;
  audioLevel: number;
}

export interface ClusterStageCallbacks {
  onTimeUpdate?: (snapshot: StageStatusSnapshot) => void;
  onContextLost?: () => void;
}

interface ClusterRig {
  side: ClusterSide;
  group: THREE.Group;
  geometry: THREE.BufferGeometry;
  instancedMesh: THREE.InstancedMesh;
  bubbleStateData: Float32Array;
  bubbleStateAttr: THREE.InstancedBufferAttribute;
  material: THREE.ShaderMaterial;
  spheres: PhysicsSphere[];
  baseCenter: THREE.Vector3;
  homeWorldCenter: THREE.Vector3;
  pivotX: number;
  clickPulse: number;
  hoverAmount: number;
  hoverRotX: number;
  hoverRotY: number;
  hoverOffsetX: number;
  hoverOffsetY: number;
  /** Local cursor offset [-1..1] relative to THIS cluster's own base screen center */
  localHoverX: number;
  localHoverY: number;
  /** Smooth C2 radial hover falloff [0..1] (eliminates hard edge snapping) */
  hoverWeight: number;
  pointerLocal: { x: number; y: number; z: number } | null;
  userRotX: number;
  userRotY: number;
  targetUserRotX: number;
  targetUserRotY: number;
  /** Independent fluid angular inertia so hover-sweeps and drags glide smoothly */
  rotVelX: number;
  rotVelY: number;
  targetPolarity: number;
  currentPolarity: number;
}

// Pre-allocated scratch math helpers to avoid per-frame garbage collection
const _posVec = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _worldQuatInv = new THREE.Quaternion();
const _mat4 = new THREE.Matrix4();
const _rotMat4 = new THREE.Matrix4();
const _worldCenter = new THREE.Vector3();
const _sharedMidpoint = new THREE.Vector3();
const _localHome = new THREE.Vector3();
const _localShared = new THREE.Vector3();
const _projectedCenter = new THREE.Vector3();
const _pointerNdc = new THREE.Vector2();
const _raycaster = new THREE.Raycaster();
const _localHit = new THREE.Vector3();
const _localRayDir = new THREE.Vector3();
const _squashAxis = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) ?? '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe/i.test(gpu);
  } catch {
    return false;
  }
}

export class ClusterStage {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private isSoftwareGl: boolean;
  private callbacks: ClusterStageCallbacks;

  private leftRig: ClusterRig;
  private rightRig: ClusterRig;
  private sphereGeometry: THREE.SphereGeometry;
  private hitSpheres: THREE.Mesh[] = [];

  private params: SimulationParams = { ...DEFAULT_SIMULATION_PARAMS };
  private isPlaying = true;
  private loopTime = 0;
  private lastWallMs = 0;
  private smoothedDt = 1 / 60;
  private lastUiNotifyMs = 0;
  private frameId = 0;
  private isDisposed = false;

  // Interactive pointer / isolated per-cluster hover & drag state
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private dragMoved = false;
  private activeDragCluster: ClusterSide = 'left';
  private hoveredSide: ClusterSide | null = null;
  private hasPointerClient = false;
  private pointerClientX = 0;
  private pointerClientY = 0;
  private prevPointerClientX = 0;
  private prevPointerClientY = 0;
  private pendingMoveDx = 0;
  private pendingMoveDy = 0;
  private pointerVelX = 0;
  private pointerVelY = 0;
  private lastPokeTag = 'none';
  private zoomFactor = 1.0;
  private targetZoomFactor = 1.0;
  private baseCameraZ = 9.2;

  // 7-second organic two-sphere fusion state
  private mergeMode: MergeMode = 'separated';
  private mergeProgress = 0;
  private mergeKin: MergeKinematics = evaluateMergeKinematics(0);
  private currentSeparationX = 1.31;
  private sharedCenterY = 0.06;

  // Live microphone audio-reactive analyzer & smoothed bands
  private audioAnalyzer = new MicrophoneAudioAnalyzer();
  private audioState: AudioReactiveState = { ...ZERO_AUDIO_STATE };
  private audioClock = 0;

  constructor(container: HTMLElement, callbacks: ClusterStageCallbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(CANVAS_BG_HEX);

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    // Narrow telephoto FOV closely matches the low-distortion sculptural look of the reference video
    this.camera = new THREE.PerspectiveCamera(22, width / height, 0.1, 100);
    this.camera.position.set(0, 0, this.baseCameraZ);
    this.camera.lookAt(0, 0, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setPixelRatio(this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(width, height);
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.touchAction = 'none';
    this.renderer.domElement.style.cursor = 'grab';
    this.renderer.domElement.setAttribute('data-testid', 'kinetic-clusters-canvas');
    container.appendChild(this.renderer.domElement);

    // Smooth unit sphere geometry balanced for crisp silhouettes and locked 60-120fps
    this.sphereGeometry = new THREE.SphereGeometry(1, 24, 18);

    this.leftRig = this.createClusterRig('left', new THREE.Vector3(-1.31, 0.05, 0), 0.0);
    this.rightRig = this.createClusterRig('right', new THREE.Vector3(1.31, 0.05, 0), 1.0);

    this.updateResponsiveLayout(width, height);
    this.bindEvents();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    // Render initial pose immediately so first paint is never empty
    this.prepareClusterAndStepSwarm(this.leftRig, 0.016);
    this.prepareClusterAndStepSwarm(this.rightRig, 0.016);
    this.commitClusterVisuals(this.leftRig);
    this.commitClusterVisuals(this.rightRig);
    this.renderer.render(this.scene, this.camera);

    this.lastWallMs = performance.now();
    this.notifyUi(true);
    this.scheduleNextFrame();
  }

  private createClusterRig(
    side: ClusterSide,
    center: THREE.Vector3,
    initialPolarity: number,
  ): ClusterRig {
    const group = new THREE.Group();
    group.position.copy(center);
    this.scene.add(group);

    const spec = getSwarmSpec(side, this.params.density);
    const spheres = createSphereSwarm(spec);
    const depthRange = 0.92;

    const material = createDepthGradientMaterial({
      clusterCenter: center,
      depthRange,
      polarity: initialPolarity,
    });

    const geometry = this.sphereGeometry.clone();
    const bubbleStateData = new Float32Array(spheres.length * 4);
    for (let i = 0; i < spheres.length; i++) {
      bubbleStateData[i * 4] = 0;
      bubbleStateData[i * 4 + 1] = 0;
      bubbleStateData[i * 4 + 2] = 1;
      bubbleStateData[i * 4 + 3] = 1;
    }
    const bubbleStateAttr = new THREE.InstancedBufferAttribute(bubbleStateData, 4);
    geometry.setAttribute('aBubbleState', bubbleStateAttr);

    const instancedMesh = new THREE.InstancedMesh(geometry, material, spheres.length);
    instancedMesh.frustumCulled = false;
    group.add(instancedMesh);

    // Invisible proxy hit-sphere for isolated per-cluster hover & raycasting (non-overlapping)
    const hitSphere = new THREE.Mesh(
      new THREE.SphereGeometry(1.24, 12, 12),
      new THREE.MeshBasicMaterial({ visible: false }),
    );
    hitSphere.userData.side = side;
    group.add(hitSphere);
    this.hitSpheres.push(hitSphere);

    return {
      side,
      group,
      geometry,
      instancedMesh,
      bubbleStateData,
      bubbleStateAttr,
      material,
      spheres,
      baseCenter: center.clone(),
      homeWorldCenter: center.clone(),
      pivotX: center.x,
      clickPulse: 0,
      hoverAmount: 0,
      hoverRotX: 0,
      hoverRotY: 0,
      hoverOffsetX: 0,
      hoverOffsetY: 0,
      localHoverX: 0,
      localHoverY: 0,
      hoverWeight: 0,
      pointerLocal: null,
      userRotX: 0,
      userRotY: 0,
      targetUserRotX: 0,
      targetUserRotY: 0,
      rotVelX: 0,
      rotVelY: 0,
      targetPolarity: initialPolarity,
      currentPolarity: initialPolarity,
    };
  }

  private rebuildSwarm(rig: ClusterRig, newDensity: number, force = false): void {
    const spec = getSwarmSpec(rig.side, newDensity);
    if (!force && spec.count === rig.spheres.length) return;

    rig.group.remove(rig.instancedMesh);
    rig.instancedMesh.dispose();
    rig.geometry.dispose();

    rig.spheres = createSphereSwarm(spec);
    const geometry = this.sphereGeometry.clone();
    const bubbleStateData = new Float32Array(rig.spheres.length * 4);
    for (let i = 0; i < rig.spheres.length; i++) {
      bubbleStateData[i * 4] = 0;
      bubbleStateData[i * 4 + 1] = 0;
      bubbleStateData[i * 4 + 2] = 1;
      bubbleStateData[i * 4 + 3] = 1;
    }
    const bubbleStateAttr = new THREE.InstancedBufferAttribute(bubbleStateData, 4);
    geometry.setAttribute('aBubbleState', bubbleStateAttr);

    const mesh = new THREE.InstancedMesh(geometry, rig.material, rig.spheres.length);
    mesh.frustumCulled = false;
    rig.geometry = geometry;
    rig.bubbleStateData = bubbleStateData;
    rig.bubbleStateAttr = bubbleStateAttr;
    rig.instancedMesh = mesh;
    rig.group.add(mesh);
  }

  public setParams(next: Partial<SimulationParams>): void {
    const prevDensity = this.params.density;
    this.params = { ...this.params, ...next };

    if (next.density !== undefined && Math.abs(next.density - prevDensity) > 0.005) {
      this.rebuildSwarm(this.leftRig, this.params.density);
      this.rebuildSwarm(this.rightRig, this.params.density);
    }

    const inverted = this.params.invertedSpectrum;
    this.leftRig.targetPolarity = inverted ? 1.0 : 0.0;
    this.rightRig.targetPolarity = inverted ? 0.0 : 1.0;

    this.notifyUi(true);
  }

  public setPlaying(playing: boolean): void {
    this.isPlaying = playing;
    this.lastWallMs = performance.now();
    this.notifyUi(true);
  }

  public setLoopTime(seconds: number): void {
    this.loopTime = wrapLoopTime(seconds);
    this.notifyUi(true);
  }

  public triggerPulse(side: ClusterSide | 'both' = 'both'): void {
    if (side === 'left' || side === 'both') {
      this.leftRig.clickPulse = 1.0;
    }
    if (side === 'right' || side === 'both') {
      this.rightRig.clickPulse = 1.0;
    }
  }

  public toggleMerge(): void {
    if (this.mergeMode === 'separated' || this.mergeMode === 'separating') {
      this.mergeMode = 'merging';
      if (!this.isPlaying) {
        this.isPlaying = true;
      }
    } else {
      this.mergeMode = 'separating';
      if (!this.isPlaying) {
        this.isPlaying = true;
      }
    }
    this.lastWallMs = performance.now();
    this.notifyUi(true);
  }

  public async setAudioReactive(enabled: boolean): Promise<{ active: boolean; error?: string }> {
    if (!enabled) {
      this.audioAnalyzer.stop();
      this.notifyUi(true);
      return { active: false };
    }

    try {
      await this.audioAnalyzer.start();
      this.notifyUi(true);
      return { active: true };
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Não foi possível ativar o microfone.';
      this.audioAnalyzer.stop();
      this.notifyUi(true);
      return { active: false, error: message };
    }
  }

  public resetViewAndParams(): void {
    this.params = { ...DEFAULT_SIMULATION_PARAMS };
    this.mergeMode = 'separated';
    this.mergeProgress = 0;
    this.mergeKin = evaluateMergeKinematics(0);

    this.leftRig.pivotX = -this.currentSeparationX;
    this.rightRig.pivotX = this.currentSeparationX;
    this.leftRig.baseCenter.set(-this.currentSeparationX, this.sharedCenterY, 0);
    this.rightRig.baseCenter.set(this.currentSeparationX, this.sharedCenterY, 0);
    this.leftRig.homeWorldCenter.set(-this.currentSeparationX, this.sharedCenterY, 0);
    this.rightRig.homeWorldCenter.set(this.currentSeparationX, this.sharedCenterY, 0);
    this.leftRig.group.position.copy(this.leftRig.baseCenter);
    this.rightRig.group.position.copy(this.rightRig.baseCenter);

    this.rebuildSwarm(this.leftRig, this.params.density, true);
    this.rebuildSwarm(this.rightRig, this.params.density, true);

    this.leftRig.targetPolarity = 0.0;
    this.rightRig.targetPolarity = 1.0;
    this.leftRig.targetUserRotX = 0;
    this.leftRig.targetUserRotY = 0;
    this.leftRig.rotVelX = 0;
    this.leftRig.rotVelY = 0;
    this.rightRig.targetUserRotX = 0;
    this.rightRig.targetUserRotY = 0;
    this.rightRig.rotVelX = 0;
    this.rightRig.rotVelY = 0;
    this.lastPokeTag = 'none';
    this.targetZoomFactor = 1.0;
    this.loopTime = 0;
    this.isPlaying = true;
    this.notifyUi(true);
  }

  private getTargetPivotX(side: ClusterSide): number {
    // Smoothly re-center each rig's rotation pivot from ±sepX to 0 without moving any bubble in world space
    const t = THREE.MathUtils.clamp((this.mergeProgress - 0.28) / 0.64, 0, 1);
    const pivotBlend = t * t * t * (t * (t * 6 - 15) + 10);
    const sign = side === 'left' ? -1 : 1;
    return sign * this.currentSeparationX * (1 - pivotBlend);
  }

  private shiftPivotPreservingWorld(rig: ClusterRig, nextPivotX: number): void {
    const deltaX = nextPivotX - rig.pivotX;
    if (Math.abs(deltaX) < 1e-6) return;

    const scale = Math.max(0.1, rig.group.scale.x);
    _rotMat4.makeRotationFromQuaternion(rig.group.quaternion);
    const e = _rotMat4.elements;
    // R^T * (deltaX, 0, 0) / scale
    const ldx = (e[0] * deltaX) / scale;
    const ldy = (e[4] * deltaX) / scale;
    const ldz = (e[8] * deltaX) / scale;

    for (let i = 0; i < rig.spheres.length; i++) {
      const s = rig.spheres[i];
      s.x -= ldx;
      s.y -= ldy;
      s.z -= ldz;
      s.rx -= ldx;
      s.ry -= ldy;
      s.rz -= ldz;
    }
    rig.pivotX = nextPivotX;
  }

  private updateResponsiveLayout(width: number, height: number): void {
    const aspect = width / Math.max(1, height);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);

    const isPortrait = aspect < 0.92;
    this.currentSeparationX = isPortrait ? 1.18 : 1.31;
    this.sharedCenterY = isPortrait ? 0.14 : 0.06;

    this.leftRig.homeWorldCenter.set(-this.currentSeparationX, this.sharedCenterY, 0);
    this.rightRig.homeWorldCenter.set(this.currentSeparationX, this.sharedCenterY, 0);

    const leftTargetPivot = this.getTargetPivotX('left');
    const rightTargetPivot = this.getTargetPivotX('right');
    if (this.mergeProgress > 0.001) {
      this.shiftPivotPreservingWorld(this.leftRig, leftTargetPivot);
      this.shiftPivotPreservingWorld(this.rightRig, rightTargetPivot);
    } else {
      this.leftRig.pivotX = leftTargetPivot;
      this.rightRig.pivotX = rightTargetPivot;
    }

    this.leftRig.baseCenter.set(this.leftRig.pivotX, this.sharedCenterY, 0);
    this.rightRig.baseCenter.set(this.rightRig.pivotX, this.sharedCenterY, 0);
    this.leftRig.group.position.copy(this.leftRig.baseCenter);
    this.rightRig.group.position.copy(this.rightRig.baseCenter);

    const vFovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const tanHalfV = Math.tan(vFovRad / 2);
    const totalWidthWorld = (this.currentSeparationX + 1.05) * 2;
    const totalHeightWorld = 2.2;

    const widthFill = isPortrait ? 0.88 : 0.72;
    const heightFill = isPortrait ? 0.56 : 0.58;

    const zForHeight = totalHeightWorld / (2 * tanHalfV * heightFill);
    const zForWidth = totalWidthWorld / (2 * tanHalfV * aspect * widthFill);

    this.baseCameraZ = Math.max(zForHeight, zForWidth);
    this.camera.position.z =
      this.baseCameraZ * this.zoomFactor * this.mergeKin.cameraZoomOffset;
  }

  private isUnifiedControlActive(): boolean {
    return this.mergeProgress > 0.76;
  }

  private computeStreamRatios(): {
    leftRemaining: number;
    rightRemaining: number;
    centerFill: number;
  } {
    let leftStay = 0;
    let rightStay = 0;
    let inCenter = 0;
    const lSpheres = this.leftRig.spheres;
    const rSpheres = this.rightRig.spheres;

    for (let i = 0; i < lSpheres.length; i++) {
      const mt = lSpheres[i].migrateT;
      if (mt < 0.35) leftStay++;
      if (mt > 0.62) inCenter++;
    }
    for (let i = 0; i < rSpheres.length; i++) {
      const mt = rSpheres[i].migrateT;
      if (mt < 0.35) rightStay++;
      if (mt > 0.62) inCenter++;
    }

    const total = Math.max(1, lSpheres.length + rSpheres.length);
    return {
      leftRemaining: leftStay / Math.max(1, lSpheres.length),
      rightRemaining: rightStay / Math.max(1, rSpheres.length),
      centerFill: inCenter / total,
    };
  }

  private buildClusterWorldTransform(
    rig: ClusterRig,
    midpointX: number,
    midpointY: number,
  ): ClusterWorldTransform {
    _rotMat4.makeRotationFromQuaternion(rig.group.quaternion);
    const e = _rotMat4.elements;
    // Convert Three.js column-major Matrix4 rotation basis into row-major 3x3 for stepCrossClusterMerge
    return {
      offsetX: rig.group.position.x - midpointX,
      offsetY: rig.group.position.y - midpointY,
      offsetZ: rig.group.position.z,
      rot: [e[0], e[4], e[8], e[1], e[5], e[9], e[2], e[6], e[10]],
      scale: rig.group.scale.x,
    };
  }

  private prepareClusterAndStepSwarm(
    rig: ClusterRig,
    dt: number,
    homeRemainingRatio = 1.0,
    centerFillRatio = 0.0,
  ): number {
    const kin = this.mergeKin;
    const dampFast = 1 - Math.exp(-9.0 * dt);
    const dampSmooth = 1 - Math.exp(-7.5 * dt);
    const dampCursor = 1 - Math.exp(-(6.5 * (0.65 + 0.35 * kin.reorgBoost)) * dt);

    rig.clickPulse = Math.max(0, rig.clickPulse * Math.exp(-3.4 * dt));
    if (rig.clickPulse < 0.002) rig.clickPulse = 0;

    // Smooth radial hover glow & polarity transitions
    rig.hoverAmount += (rig.hoverWeight - rig.hoverAmount) * dampFast;
    rig.currentPolarity += (rig.targetPolarity - rig.currentPolarity) * dampSmooth;

    const isBeingDragged =
      this.isDragging &&
      (this.isUnifiedControlActive() || this.activeDragCluster === rig.side);

    // Apply silky per-cluster inertial angular momentum (rapidly stabilizes during active merge)
    if (!isBeingDragged) {
      rig.targetUserRotX += rig.rotVelX * dt;
      rig.targetUserRotY += rig.rotVelY * dt;
      const inertiaDamp = Math.exp(-(4.2 + (kin.reorgBoost - 1.0) * 1.4) * dt);
      rig.rotVelX *= inertiaDamp;
      rig.rotVelY *= inertiaDamp;
      if (Math.abs(rig.rotVelX) < 0.0005) rig.rotVelX = 0;
      if (Math.abs(rig.rotVelY) < 0.0005) rig.rotVelY = 0;
    }

    rig.userRotX += (rig.targetUserRotX - rig.userRotX) * dampSmooth;
    rig.userRotY += (rig.targetUserRotY - rig.userRotY) * dampSmooth;

    // Subtle hover tilt & parallax (gently attenuates translational offset as clusters lock into fusion)
    const w = rig.hoverWeight;
    const offsetAtten = 1.0 - kin.blendFactor * 0.45;
    const targetHoverRotY = rig.localHoverX * 0.14 * w;
    const targetHoverRotX = rig.localHoverY * 0.12 * w;
    const targetOffsetX = rig.localHoverX * 0.032 * w * offsetAtten;
    const targetOffsetY = -rig.localHoverY * 0.026 * w * offsetAtten;

    rig.hoverRotX += (targetHoverRotX - rig.hoverRotX) * dampCursor;
    rig.hoverRotY += (targetHoverRotY - rig.hoverRotY) * dampCursor;
    rig.hoverOffsetX += (targetOffsetX - rig.hoverOffsetX) * dampCursor;
    rig.hoverOffsetY += (targetOffsetY - rig.hoverOffsetY) * dampCursor;

    // Keep home world center anchored at ±sepX while smoothly transferring the group's rotation pivot
    // to the central origin WITHOUT sliding any still-waiting bubbles as a solid rigid circle!
    rig.homeWorldCenter.set(
      rig.side === 'left' ? -this.currentSeparationX : this.currentSeparationX,
      this.sharedCenterY,
      0,
    );
    const nextPivotX = this.getTargetPivotX(rig.side);
    this.shiftPivotPreservingWorld(rig, nextPivotX);
    rig.baseCenter.set(rig.pivotX, this.sharedCenterY, 0);

    const motion = evaluateClusterMotion(rig.side, this.loopTime, this.params.turbulence);
    // Keep macro-group rotation extra calm during active bubble streaming so flying droplets arc cleanly
    const streamCalm = 1.0 - kin.swirlPulse * 0.72;
    rig.group.position.set(
      rig.baseCenter.x + rig.hoverOffsetX,
      rig.baseCenter.y + rig.hoverOffsetY,
      rig.baseCenter.z,
    );
    rig.group.rotation.set(
      motion.rx * 0.14 * streamCalm + rig.userRotX + rig.hoverRotX,
      motion.ry * 0.18 * streamCalm + rig.userRotY + rig.hoverRotY,
      motion.rz * 0.08 * streamCalm,
    );

    const calmBreathe = 1.0 + (motion.breatheScale - 1.0) * 0.38;
    const audioBreathe =
      1.0 + this.audioState.bass * 0.042 + this.audioState.beatPulse * 0.026;
    const hoverScale = 1.0 + rig.hoverAmount * 0.01 + rig.clickPulse * 0.022;
    const envelopeScaleComp = 1.08;
    const totalGroupScale = calmBreathe * audioBreathe * hoverScale * envelopeScaleComp;
    rig.group.scale.setScalar(totalGroupScale);
    rig.group.updateMatrixWorld();

    // Check if any sphere inside this cluster is currently recoiling/squashing from a click
    let hasActiveRecoil = false;
    for (let i = 0; i < rig.spheres.length; i++) {
      const s = rig.spheres[i];
      if (
        s.recoilHold > 0.002 ||
        Math.abs(s.squash) > 0.001 ||
        Math.abs(s.renderSquash) > 0.001 ||
        Math.abs(s.squashVel) > 0.002
      ) {
        hasActiveRecoil = true;
        break;
      }
    }

    const isMergeTransitioning =
      this.mergeMode === 'merging' || this.mergeMode === 'separating';
    const hasAudioMotion =
      this.audioAnalyzer.isActive() || this.audioState.level > 0.005;

    // Advance real-time 3D soft-body sphere swarm physics (stays responsive to mic even when paused)
    const simDt =
      this.isPlaying || isMergeTransitioning
        ? dt * (isMergeTransitioning ? Math.max(0.9, this.params.speed) : this.params.speed)
        : hasAudioMotion
          ? dt * 0.85
          : rig.pointerLocal || rig.clickPulse > 0.01 || hasActiveRecoil
            ? dt * 0.75
            : 0;

    if (simDt > 0) {
      // Transform both fixed home center (±sepX) and shared center (0) into this rig's local coordinates
      _localHome.copy(rig.homeWorldCenter);
      rig.group.worldToLocal(_localHome);
      _sharedMidpoint.set(0, this.sharedCenterY, 0);
      _localShared.copy(_sharedMidpoint);
      rig.group.worldToLocal(_localShared);

      stepSphereSwarm(rig.spheres, rig.side, {
        dt: simDt,
        loopTime: this.isPlaying ? this.loopTime : this.audioClock,
        turbulence: this.isPlaying || isMergeTransitioning ? this.params.turbulence : 0.14,
        spacingFactor: this.params.elongation,
        pointerLocal: rig.pointerLocal,
        pointerVelocity: { x: this.pointerVelX, y: -this.pointerVelY },
        pulseStrength: rig.clickPulse,
        recoilElasticity: this.params.recoilElasticity,
        envelopeScale: kin.envelopeScale,
        reorgBoost: kin.reorgBoost,
        mergeProgress: this.mergeProgress,
        homeOffsetLocal: { x: _localHome.x, y: _localHome.y, z: _localHome.z },
        sharedOffsetLocal: { x: _localShared.x, y: _localShared.y, z: _localShared.z },
        homeRemainingRatio,
        centerFillRatio,
        audio: hasAudioMotion ? this.audioState : null,
      });
    }

    return simDt;
  }

  private commitClusterVisuals(
    rig: ClusterRig,
    homeRemainingRatio = 1.0,
    centerFillRatio = 0.0,
  ): void {
    const spheres = rig.spheres;
    const stateData = rig.bubbleStateData;

    // Smooth membrane scale factors for the shrinking home sphere and growing central sphere
    const homeScale =
      this.mergeProgress <= 0.001
        ? 1.0
        : Math.cbrt(Math.max(0.22, Math.min(1.0, homeRemainingRatio)));
    const centerScale = 0.56 + 0.695 * Math.cbrt(Math.max(0.08, Math.min(1.0, centerFillRatio)));

    // Write smoothly filtered sphere positions, squash, and per-instance migration + color absorption state
    for (let i = 0; i < spheres.length; i++) {
      const s = spheres[i];
      _posVec.set(s.rx, s.ry, s.rz);
      const r = s.baseRadius * s.renderScale;
      if (Math.abs(s.renderSquash) > 0.0015) {
        const { axial, lateral } = computeSquashScales(s.renderSquash);
        _squashAxis.set(s.squashAxisX, s.squashAxisY, s.squashAxisZ).normalize();
        _quat.setFromUnitVectors(_upY, _squashAxis);
        _scaleVec.set(r * lateral, r * axial, r * lateral);
      } else {
        // Whisper-subtle organic flow elasticity as individual bubbles glide past neighbors or stream across
        const spd = Math.hypot(s.vx, s.vy, s.vz);
        if (spd > 0.12) {
          const stretch = Math.min(0.085, (spd - 0.12) * 0.038);
          const axial = 1.0 + stretch;
          const lateral = 1.0 / Math.sqrt(axial);
          _squashAxis.set(s.vx / spd, s.vy / spd, s.vz / spd);
          _quat.setFromUnitVectors(_upY, _squashAxis);
          _scaleVec.set(r * lateral, r * axial, r * lateral);
        } else {
          _quat.identity();
          _scaleVec.set(r, r, r);
        }
      }
      _mat4.compose(_posVec, _quat, _scaleVec);
      rig.instancedMesh.setMatrixAt(i, _mat4);

      const idx4 = i * 4;
      stateData[idx4] = s.migrateT;
      stateData[idx4 + 1] = s.renderColorAbsorption;
      stateData[idx4 + 2] = homeScale;
      stateData[idx4 + 3] = centerScale;
    }
    rig.instancedMesh.instanceMatrix.needsUpdate = true;
    rig.bubbleStateAttr.needsUpdate = true;

    // Sync world-space home & shared spherical membrane uniforms
    _worldCenter.set(
      rig.homeWorldCenter.x + rig.hoverOffsetX,
      rig.homeWorldCenter.y + rig.hoverOffsetY,
      0,
    );
    _sharedMidpoint.set(
      (this.leftRig.hoverOffsetX + this.rightRig.hoverOffsetX) * 0.5,
      this.sharedCenterY + (this.leftRig.hoverOffsetY + this.rightRig.hoverOffsetY) * 0.5,
      0,
    );

    const totalGroupScale = rig.group.scale.x;
    const spacingScale = 0.92 + 0.08 * this.params.elongation;
    const baseSoftWorld = 0.72 * spacingScale * totalGroupScale;
    const baseMaxWorld = 0.875 * spacingScale * totalGroupScale;
    const baseDepthRange = baseMaxWorld * 1.02;

    rig.material.uniforms.uHomeCenter.value.copy(_worldCenter);
    rig.material.uniforms.uSharedCenter.value.copy(_sharedMidpoint);
    rig.material.uniforms.uBaseDepthRange.value = baseDepthRange;
    rig.material.uniforms.uBaseSoftRadius.value = baseSoftWorld;
    rig.material.uniforms.uBaseMaxRadius.value = baseMaxWorld;
    rig.material.uniforms.uPolarity.value = rig.currentPolarity;
    rig.material.uniforms.uHoverGlow.value = Math.min(
      1.0,
      rig.hoverAmount + this.audioState.level * 0.45 + this.audioState.beatPulse * 0.25,
    );
  }

  private tick = (): void => {
    if (this.isDisposed) return;

    const now = performance.now();
    const elapsedSec = Math.max(0.001, (now - this.lastWallMs) / 1000);
    const rawDt = Math.min(0.05, elapsedSec);
    const mergeWallDt = Math.min(0.1, elapsedSec);
    this.lastWallMs = now;
    // Gently filter dt against single-frame GC spikes for buttery consistent frame pacing
    this.smoothedDt += (rawDt - this.smoothedDt) * 0.35;
    const dt = Math.min(0.04, Math.max(0.004, this.smoothedDt));
    this.audioClock += dt;

    // Sample live microphone frequency bands (or smoothly decay to zero when off)
    this.audioState = this.audioAnalyzer.sample(dt, this.params.audioSensitivity);

    if (this.isPlaying) {
      this.loopTime = wrapLoopTime(this.loopTime + dt * this.params.speed);
    }

    // Advance exact 7.0-second merge / 2.2-second separate state machine
    if (this.mergeMode === 'merging') {
      this.mergeProgress = Math.min(1, this.mergeProgress + mergeWallDt / MERGE_DURATION_SECONDS);
      if (this.mergeProgress >= 1) {
        this.mergeProgress = 1;
        this.mergeMode = 'merged';
        this.notifyUi(true);
      }
    } else if (this.mergeMode === 'separating') {
      this.mergeProgress = Math.max(
        0,
        this.mergeProgress - mergeWallDt / SEPARATE_DURATION_SECONDS,
      );
      if (this.mergeProgress <= 0) {
        this.mergeProgress = 0;
        this.mergeMode = 'separated';
        this.notifyUi(true);
      }
    }
    this.mergeKin = evaluateMergeKinematics(this.mergeProgress);

    // Consume frame-batched pointer motion cleanly once per frame (zero high-Hz polling spikes)
    const rect = this.renderer.domElement.getBoundingClientRect();
    const normScale = Math.max(240, Math.min(rect.width || 800, rect.height || 600));
    const frameVelX = THREE.MathUtils.clamp((this.pendingMoveDx / normScale) / dt * 0.42, -2.2, 2.2);
    const frameVelY = THREE.MathUtils.clamp((this.pendingMoveDy / normScale) / dt * 0.42, -2.2, 2.2);

    // Gentle hover-to-spin (without holding mouse button): isolated when separated, shared once merged
    if (!this.isDragging && this.hoveredSide) {
      const unified = this.isUnifiedControlActive();
      const targetRigs = unified
        ? [this.leftRig, this.rightRig]
        : [this.hoveredSide === 'left' ? this.leftRig : this.rightRig];
      if (this.pendingMoveDx !== 0 || this.pendingMoveDy !== 0) {
        for (const rig of targetRigs) {
          if (rig.hoverWeight > 0.02) {
            const hoverSpinGain = 0.004 * rig.hoverWeight;
            rig.rotVelY = THREE.MathUtils.clamp(
              rig.rotVelY + (this.pendingMoveDx * hoverSpinGain) / dt * 0.12,
              -1.4,
              1.4,
            );
            rig.rotVelX = THREE.MathUtils.clamp(
              rig.rotVelX + (this.pendingMoveDy * hoverSpinGain) / dt * 0.12,
              -1.2,
              1.2,
            );
          }
        }
      }
    }

    this.pendingMoveDx = 0;
    this.pendingMoveDy = 0;

    // Low-pass filter cursor stirring velocity so bubbles react like liquid
    const velAlpha = 1 - Math.exp(-14.0 * dt);
    this.pointerVelX += (frameVelX - this.pointerVelX) * velAlpha;
    this.pointerVelY += (frameVelY - this.pointerVelY) * velAlpha;

    // Update smooth C2 radial hover zone once per frame when pointer is active
    if (!this.isDragging && this.hasPointerClient) {
      this.evaluateIsolatedHover(this.pointerClientX, this.pointerClientY);
    }

    // Smooth camera zoom damping with subtle fusion framing zoom-in
    const zoomDamp = 1 - Math.exp(-8 * dt);
    this.zoomFactor += (this.targetZoomFactor - this.zoomFactor) * zoomDamp;
    this.camera.position.z =
      this.baseCameraZ * this.zoomFactor * this.mergeKin.cameraZoomOffset;

    const ratios = this.computeStreamRatios();

    // 1. Advance each cluster's transform & individual staggered bubble migration physics
    const leftSimDt = this.prepareClusterAndStepSwarm(
      this.leftRig,
      dt,
      ratios.leftRemaining,
      ratios.centerFill,
    );
    const rightSimDt = this.prepareClusterAndStepSwarm(
      this.rightRig,
      dt,
      ratios.rightRemaining,
      ratios.centerFill,
    );

    // 2. Resolve real 3D cross-cluster collisions, pigment absorption on contact & central interlocking
    const crossDt = Math.max(leftSimDt, rightSimDt);
    if (crossDt > 0 && this.mergeProgress > 0.02) {
      const leftTf = this.buildClusterWorldTransform(this.leftRig, 0, this.sharedCenterY);
      const rightTf = this.buildClusterWorldTransform(this.rightRig, 0, this.sharedCenterY);
      const spacingScale = 0.92 + 0.08 * this.params.elongation;
      const centerScale = 0.56 + 0.695 * Math.cbrt(Math.max(0.08, ratios.centerFill));
      const mergedEnvelopeR = 0.875 * spacingScale * 1.08 * centerScale;

      stepCrossClusterMerge(this.leftRig.spheres, this.rightRig.spheres, leftTf, rightTf, {
        dt: crossDt,
        blendFactor: Math.max(0.25, this.mergeKin.blendFactor),
        swirlPulse: this.mergeKin.swirlPulse,
        reorgBoost: this.mergeKin.reorgBoost,
        spacingFactor: this.params.elongation,
        mergedEnvelopeR,
      });
    }

    // Recompute stream ratios after physics step for exact per-frame membrane scaling
    const postRatios = this.computeStreamRatios();

    // 3. Commit updated matrices, per-instance migration/color attributes & shader uniforms
    this.commitClusterVisuals(this.leftRig, postRatios.leftRemaining, postRatios.centerFill);
    this.commitClusterVisuals(this.rightRig, postRatios.rightRemaining, postRatios.centerFill);

    this.renderer.render(this.scene, this.camera);

    // Throttle React timeline HUD notifications to ~10Hz
    if (now - this.lastUiNotifyMs >= 100) {
      this.notifyUi(false);
    }

    this.scheduleNextFrame();
  };

  private scheduleNextFrame(): void {
    if (this.isDisposed) return;

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.frameId = window.requestAnimationFrame(this.tick);
    }
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    if (gl && typeof gl.fenceSync === 'function') {
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.isDisposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          this.frameId = window.setTimeout(poll, 4);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameId = window.setTimeout(cb, 20);
        }
      };
      this.frameId = window.setTimeout(poll, 4);
    } else {
      this.frameId = window.setTimeout(cb, 24);
    }
  }

  private notifyUi(force: boolean): void {
    const now = performance.now();
    if (!force && now - this.lastUiNotifyMs < 95) return;
    this.lastUiNotifyMs = now;

    // Expose lightweight test/inspection state attributes on canvas (invisible to users)
    const el = this.renderer.domElement;
    el.setAttribute(
      'data-left-rot',
      `${(this.leftRig.userRotX + this.leftRig.hoverRotX).toFixed(2)},${(this.leftRig.userRotY + this.leftRig.hoverRotY).toFixed(2)}`,
    );
    el.setAttribute(
      'data-right-rot',
      `${(this.rightRig.userRotX + this.rightRig.hoverRotX).toFixed(2)},${(this.rightRig.userRotY + this.rightRig.hoverRotY).toFixed(2)}`,
    );
    el.setAttribute('data-last-poke', this.lastPokeTag);
    el.setAttribute('data-merge-mode', this.mergeMode);
    el.setAttribute('data-merge-progress', this.mergeProgress.toFixed(2));
    let absorbedCount = 0;
    for (const s of this.leftRig.spheres) {
      if (s.colorAbsorption > 0.15) absorbedCount++;
    }
    for (const s of this.rightRig.spheres) {
      if (s.colorAbsorption > 0.15) absorbedCount++;
    }
    el.setAttribute('data-absorbed-count', String(absorbedCount));
    el.setAttribute('data-audio-active', this.audioAnalyzer.isActive() ? 'true' : 'false');
    el.setAttribute('data-audio-level', this.audioState.level.toFixed(2));

    this.callbacks.onTimeUpdate?.({
      timeSeconds: this.loopTime,
      isPlaying: this.isPlaying,
      leftCount: this.leftRig.spheres.length,
      rightCount: this.rightRig.spheres.length,
      mergeMode: this.mergeMode,
      mergeProgress: this.mergeProgress,
      audioActive: this.audioAnalyzer.isActive(),
      audioLevel: this.audioState.level,
    });
  }

  private evaluateIsolatedHover(clientX: number, clientY: number): void {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    // Once coalesced into a single central sphere, hover smoothly engages both interlocking swarms together
    if (this.isUnifiedControlActive()) {
      _sharedMidpoint.set(0, this.sharedCenterY, 0);
      _projectedCenter.copy(_sharedMidpoint).project(this.camera);
      const centerScreenX = rect.left + (_projectedCenter.x * 0.5 + 0.5) * rect.width;
      const centerScreenY = rect.top + (-_projectedCenter.y * 0.5 + 0.5) * rect.height;

      const unifiedRadiusPx = Math.max(105, Math.min(rect.width * 0.27, rect.height * 0.38));
      const dxNorm = (clientX - centerScreenX) / unifiedRadiusPx;
      const dyNorm = (clientY - centerScreenY) / unifiedRadiusPx;
      const dist = Math.hypot(dxNorm, dyNorm);

      const t = THREE.MathUtils.clamp(1.0 - dist / 1.38, 0.0, 1.0);
      const weight = t * t * (3.0 - 2.0 * t);
      const clampedX = THREE.MathUtils.clamp(dxNorm, -1.1, 1.1);
      const clampedY = THREE.MathUtils.clamp(dyNorm, -1.1, 1.1);

      this.leftRig.hoverWeight = weight;
      this.rightRig.hoverWeight = weight;
      this.leftRig.localHoverX = clampedX;
      this.leftRig.localHoverY = clampedY;
      this.rightRig.localHoverX = clampedX;
      this.rightRig.localHoverY = clampedY;

      if (weight > 0.02) {
        this.hoveredSide = 'left';
        const hit = this.hitTestCluster(clientX, clientY);
        if (hit) {
          // Project hit point into BOTH rigs so cursor stirs warm & cool interlocking bubbles smoothly
          _pointerNdc.set(
            ((clientX - rect.left) / rect.width) * 2 - 1,
            -((clientY - rect.top) / rect.height) * 2 + 1,
          );
          _raycaster.setFromCamera(_pointerNdc, this.camera);
          const hits = _raycaster.intersectObjects(this.hitSpheres, false);
          if (hits.length > 0) {
            _localHit.copy(hits[0].point);
            this.leftRig.group.worldToLocal(_localHit);
            this.leftRig.pointerLocal = { x: _localHit.x, y: _localHit.y, z: _localHit.z };

            _localHit.copy(hits[0].point);
            this.rightRig.group.worldToLocal(_localHit);
            this.rightRig.pointerLocal = { x: _localHit.x, y: _localHit.y, z: _localHit.z };
          }
          this.renderer.domElement.style.cursor = 'pointer';
        } else {
          this.leftRig.pointerLocal = null;
          this.rightRig.pointerLocal = null;
          this.renderer.domElement.style.cursor = 'grab';
        }
      } else {
        this.hoveredSide = null;
        this.leftRig.pointerLocal = null;
        this.rightRig.pointerLocal = null;
        this.renderer.domElement.style.cursor = 'grab';
      }
      return;
    }

    const side = this.getSideFromClientX(clientX);
    const activeRig = side === 'left' ? this.leftRig : this.rightRig;
    const otherRig = side === 'left' ? this.rightRig : this.leftRig;

    // Reset the opposite cluster's hover state so it remains 100% isolated
    otherRig.hoverWeight = 0;
    otherRig.localHoverX = 0;
    otherRig.localHoverY = 0;
    otherRig.pointerLocal = null;

    // Project the active cluster's FIXED baseCenter so parallax never causes border oscillation
    _projectedCenter.copy(activeRig.baseCenter).project(this.camera);
    const centerScreenX = rect.left + (_projectedCenter.x * 0.5 + 0.5) * rect.width;
    const centerScreenY = rect.top + (-_projectedCenter.y * 0.5 + 0.5) * rect.height;

    const clusterRadiusPx = Math.max(85, Math.min(rect.width * 0.22, rect.height * 0.32));
    const dxNorm = (clientX - centerScreenX) / clusterRadiusPx;
    const dyNorm = (clientY - centerScreenY) / clusterRadiusPx;
    const dist = Math.hypot(dxNorm, dyNorm);

    // Smooth C2 Hermite falloff from center (1.0) to outer halo (0.0 at 1.38x radius)
    const t = THREE.MathUtils.clamp(1.0 - dist / 1.38, 0.0, 1.0);
    const weight = t * t * (3.0 - 2.0 * t);

    activeRig.hoverWeight = weight;
    activeRig.localHoverX = THREE.MathUtils.clamp(dxNorm, -1.1, 1.1);
    activeRig.localHoverY = THREE.MathUtils.clamp(dyNorm, -1.1, 1.1);

    if (weight > 0.02) {
      this.hoveredSide = side;
      // Only raycast pointerLocal for internal bubble stirring when inside the sphere
      const hit = this.hitTestCluster(clientX, clientY);
      if (hit !== side) {
        activeRig.pointerLocal = null;
      }
      this.renderer.domElement.style.cursor = hit === side ? 'pointer' : 'grab';
    } else {
      this.hoveredSide = null;
      activeRig.pointerLocal = null;
      this.renderer.domElement.style.cursor = 'grab';
    }
  }

  private getSideFromClientX(clientX: number): ClusterSide {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return clientX < rect.left + rect.width * 0.5 ? 'left' : 'right';
  }

  private hitTestCluster(clientX: number, clientY: number): ClusterSide | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    _pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    _raycaster.setFromCamera(_pointerNdc, this.camera);
    const hits = _raycaster.intersectObjects(this.hitSpheres, false);
    if (hits.length > 0) {
      const side = (hits[0].object.userData.side as ClusterSide) ?? null;
      if (side) {
        const rig = side === 'left' ? this.leftRig : this.rightRig;
        _localHit.copy(hits[0].point);
        rig.group.worldToLocal(_localHit);
        rig.pointerLocal = { x: _localHit.x, y: _localHit.y, z: _localHit.z };
      }
      return side;
    }
    return null;
  }

  private pokeMiniBallAtClientPos(clientX: number, clientY: number): boolean {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    _pointerNdc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    _raycaster.setFromCamera(_pointerNdc, this.camera);

    // 1. Direct exact picking on InstancedMesh mini-balls (clear cached boundingSphere so streaming bubbles always hit)
    this.leftRig.instancedMesh.boundingSphere = null;
    this.rightRig.instancedMesh.boundingSphere = null;
    const meshHits = _raycaster.intersectObjects(
      [this.leftRig.instancedMesh, this.rightRig.instancedMesh],
      false,
    );
    let targetRig: ClusterRig | null = null;
    let targetIndex = -1;

    if (meshHits.length > 0 && meshHits[0].instanceId !== undefined) {
      targetRig = meshHits[0].object === this.leftRig.instancedMesh ? this.leftRig : this.rightRig;
      targetIndex = meshHits[0].instanceId;
    } else {
      // 2. Fallback: if clicked in a seam between mini-balls on the cluster hit-sphere, pick nearest mini-ball
      const sphereHits = _raycaster.intersectObjects(this.hitSpheres, false);
      if (sphereHits.length > 0) {
        const side = sphereHits[0].object.userData.side as ClusterSide;
        targetRig = side === 'left' ? this.leftRig : this.rightRig;
        _localHit.copy(sphereHits[0].point);
        targetRig.group.worldToLocal(_localHit);
        let bestDistSq = Infinity;
        for (let i = 0; i < targetRig.spheres.length; i++) {
          const s = targetRig.spheres[i];
          const dSq =
            (s.x - _localHit.x) * (s.x - _localHit.x) +
            (s.y - _localHit.y) * (s.y - _localHit.y) +
            (s.z - _localHit.z) * (s.z - _localHit.z);
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            targetIndex = i;
          }
        }
      }
    }

    if (!targetRig || targetIndex < 0) return false;

    // Convert camera ray direction (pointing straight inward from user's click) into cluster-local space
    targetRig.group.getWorldQuaternion(_worldQuatInv).invert();
    _localRayDir.copy(_raycaster.ray.direction).applyQuaternion(_worldQuatInv).normalize();

    pokeSphereSwarm(
      targetRig.spheres,
      targetIndex,
      { x: _localRayDir.x, y: _localRayDir.y, z: _localRayDir.z },
      1.05,
      this.params.recoilElasticity,
    );
    this.lastPokeTag = `${targetRig.side}:${targetIndex}`;
    this.notifyUi(true);
    return true;
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.isDragging = true;
    this.dragMoved = false;
    this.dragStartX = e.clientX;
    this.dragStartY = e.clientY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    // Always isolate drag rotation to a single cluster when separated; rotate unified organism once coalesced
    const hit = this.hitTestCluster(e.clientX, e.clientY);
    this.activeDragCluster = hit ?? this.getSideFromClientX(e.clientX);
    if (this.isUnifiedControlActive()) {
      this.leftRig.rotVelX = 0;
      this.leftRig.rotVelY = 0;
      this.rightRig.rotVelX = 0;
      this.rightRig.rotVelY = 0;
    } else {
      const targetRig = this.activeDragCluster === 'left' ? this.leftRig : this.rightRig;
      targetRig.rotVelX = 0;
      targetRig.rotVelY = 0;
    }

    this.renderer.domElement.style.cursor = 'grabbing';
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private onWindowPointerMove = (e: PointerEvent): void => {
    if (this.hasPointerClient) {
      this.pendingMoveDx += e.clientX - this.prevPointerClientX;
      this.pendingMoveDy += e.clientY - this.prevPointerClientY;
    }
    this.prevPointerClientX = e.clientX;
    this.prevPointerClientY = e.clientY;
    this.pointerClientX = e.clientX;
    this.pointerClientY = e.clientY;
    this.hasPointerClient = true;

    if (!this.isDragging) {
      return;
    }

    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;

    if (Math.hypot(e.clientX - this.dragStartX, e.clientY - this.dragStartY) > 5) {
      this.dragMoved = true;
    }

    const sensitivity = 0.0085;
    const velY = THREE.MathUtils.clamp(dx * 0.22, -4.5, 4.5);
    const velX = THREE.MathUtils.clamp(dy * 0.22, -4.0, 4.0);

    if (this.isUnifiedControlActive()) {
      // Rotate both interlocking swarms cohesively as one unified living sphere
      this.leftRig.targetUserRotY += dx * sensitivity;
      this.leftRig.targetUserRotX += dy * sensitivity;
      this.leftRig.rotVelY = velY;
      this.leftRig.rotVelX = velX;
      this.rightRig.targetUserRotY += dx * sensitivity;
      this.rightRig.targetUserRotX += dy * sensitivity;
      this.rightRig.rotVelY = velY;
      this.rightRig.rotVelX = velX;
    } else {
      // Rotate strictly ONE cluster at a time AND build smooth inertial coast velocity
      const targetRig = this.activeDragCluster === 'left' ? this.leftRig : this.rightRig;
      targetRig.targetUserRotY += dx * sensitivity;
      targetRig.targetUserRotX += dy * sensitivity;
      targetRig.rotVelY = velY;
      targetRig.rotVelX = velX;
    }
  };

  private onPointerLeave = (): void => {
    this.hasPointerClient = false;
    this.hoveredSide = null;
    this.leftRig.pointerLocal = null;
    this.rightRig.pointerLocal = null;
    this.leftRig.hoverWeight = 0;
    this.rightRig.hoverWeight = 0;
    this.leftRig.localHoverX = 0;
    this.leftRig.localHoverY = 0;
    this.rightRig.localHoverX = 0;
    this.rightRig.localHoverY = 0;
    this.pendingMoveDx = 0;
    this.pendingMoveDy = 0;
    this.pointerVelX = 0;
    this.pointerVelY = 0;
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.isDragging) return;
    this.isDragging = false;
    this.renderer.domElement.style.cursor = this.hoveredSide ? 'pointer' : 'grab';
    if (this.renderer.domElement.hasPointerCapture(e.pointerId)) {
      this.renderer.domElement.releasePointerCapture(e.pointerId);
    }

    if (!this.dragMoved) {
      // Click directly on any mini-ball triggers living inward recoil + squash;
      // works seamlessly even during the 7-second merge, and rapidly reorganizes afterward.
      if (this.isUnifiedControlActive()) {
        this.leftRig.rotVelX = 0;
        this.leftRig.rotVelY = 0;
        this.rightRig.rotVelX = 0;
        this.rightRig.rotVelY = 0;
      } else {
        const targetRig = this.activeDragCluster === 'left' ? this.leftRig : this.rightRig;
        targetRig.rotVelX = 0;
        targetRig.rotVelY = 0;
      }
      const poked = this.pokeMiniBallAtClientPos(e.clientX, e.clientY);
      if (!poked) {
        this.triggerPulse(this.isUnifiedControlActive() ? 'both' : this.getSideFromClientX(e.clientX));
      }
    }
  };

  private onDoubleClick = (e: MouseEvent): void => {
    const hit = this.hitTestCluster(e.clientX, e.clientY);
    if (hit === 'left') {
      this.leftRig.targetUserRotX = 0;
      this.leftRig.targetUserRotY = 0;
      this.leftRig.rotVelX = 0;
      this.leftRig.rotVelY = 0;
    } else if (hit === 'right') {
      this.rightRig.targetUserRotX = 0;
      this.rightRig.targetUserRotY = 0;
      this.rightRig.rotVelX = 0;
      this.rightRig.rotVelY = 0;
    } else {
      this.leftRig.targetUserRotX = 0;
      this.leftRig.targetUserRotY = 0;
      this.leftRig.rotVelX = 0;
      this.leftRig.rotVelY = 0;
      this.rightRig.targetUserRotX = 0;
      this.rightRig.targetUserRotY = 0;
      this.rightRig.rotVelX = 0;
      this.rightRig.rotVelY = 0;
      this.targetZoomFactor = 1.0;
    }
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    const next = this.targetZoomFactor + Math.sign(e.deltaY) * 0.06;
    this.targetZoomFactor = THREE.MathUtils.clamp(next, 0.72, 1.45);
  };

  private onResize = (): void => {
    if (this.isDisposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.updateResponsiveLayout(width, height);
  };

  private onContextLost = (e: Event): void => {
    e.preventDefault();
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.callbacks.onContextLost?.();
  };

  private bindEvents(): void {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointermove', this.onWindowPointerMove);
    document.documentElement.addEventListener('pointerleave', this.onPointerLeave);
    el.addEventListener('pointerup', this.onPointerUp);
    el.addEventListener('pointercancel', this.onPointerUp);
    el.addEventListener('dblclick', this.onDoubleClick);
    el.addEventListener('wheel', this.onWheel, { passive: false });
    el.addEventListener('webglcontextlost', this.onContextLost);
    window.addEventListener('resize', this.onResize);
  }

  public dispose(): void {
    this.isDisposed = true;
    window.cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    this.audioAnalyzer.dispose();

    const el = this.renderer.domElement;
    el.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    document.documentElement.removeEventListener('pointerleave', this.onPointerLeave);
    el.removeEventListener('pointerup', this.onPointerUp);
    el.removeEventListener('pointercancel', this.onPointerUp);
    el.removeEventListener('dblclick', this.onDoubleClick);
    el.removeEventListener('wheel', this.onWheel);
    el.removeEventListener('webglcontextlost', this.onContextLost);
    window.removeEventListener('resize', this.onResize);

    this.leftRig.instancedMesh.dispose();
    this.rightRig.instancedMesh.dispose();
    this.leftRig.geometry.dispose();
    this.rightRig.geometry.dispose();
    this.leftRig.material.dispose();
    this.rightRig.material.dispose();
    this.sphereGeometry.dispose();
    for (const hit of this.hitSpheres) {
      hit.geometry.dispose();
      (hit.material as THREE.Material).dispose();
    }

    this.renderer.dispose();
    if (el.parentElement === this.container) {
      this.container.removeChild(el);
    }
  }
}
