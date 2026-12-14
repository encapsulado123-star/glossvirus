import * as THREE from 'three';

const VERTEX_SHADER = /* glsl */ `
  attribute vec4 aBubbleState; // x = migrateT [0..1], y = colorAbsorption [0..1], z = homeScale, w = centerScale

  uniform vec3 uHomeCenter;
  uniform vec3 uSharedCenter;
  uniform float uBaseDepthRange;
  uniform float uBaseSoftRadius;
  uniform float uBaseMaxRadius;

  varying float vDepthNorm;
  varying float vColorAbsorb;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  // WebGL1/2-safe hyperbolic tangent for smooth C-infinity membrane compression
  float softTanh(float x) {
    float e = exp(-2.0 * clamp(x, 0.0, 8.0));
    return (1.0 - e) / (1.0 + e);
  }

  vec4 applyMembrane(
    vec3 worldPos,
    vec3 worldNormal,
    vec3 envCenter,
    float softR,
    float maxR,
    out vec3 outNormal
  ) {
    vec3 rel = worldPos - envCenter;
    float d = length(rel);
    vec3 radialDir = (d > 0.0001) ? (rel / d) : vec3(0.0, 1.0, 0.0);

    float span = max(maxR - softR, 0.001);
    float excess = max(d - softR, 0.0);
    float compressedD = softR + span * softTanh(excess / span);
    vec3 pos = (d > softR) ? (envCenter + radialDir * compressedD) : worldPos;

    float flattenFactor = smoothstep(0.0, 1.15, excess / span) * 0.76;
    outNormal = normalize(mix(worldNormal, radialDir, flattenFactor));
    return vec4(pos, 1.0);
  }

  void main() {
    #ifdef USE_INSTANCING
      vec4 localPos4 = instanceMatrix * vec4(position, 1.0);
      mat3 instMat3 = mat3(instanceMatrix);
      vec3 cof0 = cross(instMat3[1], instMat3[2]);
      vec3 cof1 = cross(instMat3[2], instMat3[0]);
      vec3 cof2 = cross(instMat3[0], instMat3[1]);
      vec3 localNormal = normalize(mat3(cof0, cof1, cof2) * normal);
    #else
      vec4 localPos4 = vec4(position, 1.0);
      vec3 localNormal = normalize(normal);
    #endif

    float migrateT = clamp(aBubbleState.x, 0.0, 1.0);
    vColorAbsorb = clamp(aBubbleState.y, 0.0, 1.0);
    float homeScale = max(0.35, aBubbleState.z);
    float centerScale = max(0.45, aBubbleState.w);

    vec4 worldPosRaw = modelMatrix * localPos4;
    vec3 worldNormalRaw = normalize(mat3(modelMatrix) * localNormal);

    // Waiting bubbles flatten gently against their shrinking home sphere;
    // mid-flight droplets stay 100% plump & round;
    // arrived bubbles flatten smoothly against the growing central unified sphere!
    float homeWeight = 1.0 - smoothstep(0.03, 0.25, migrateT);
    float centerWeight = smoothstep(0.74, 0.96, migrateT);

    vec3 deformedWorldPos = worldPosRaw.xyz;
    vec3 deformedWorldNormal = worldNormalRaw;

    if (homeWeight > 0.001) {
      vec3 homeNorm;
      vec4 homePos = applyMembrane(
        worldPosRaw.xyz,
        worldNormalRaw,
        uHomeCenter,
        uBaseSoftRadius * homeScale,
        uBaseMaxRadius * homeScale,
        homeNorm
      );
      deformedWorldPos = mix(deformedWorldPos, homePos.xyz, homeWeight);
      deformedWorldNormal = normalize(mix(deformedWorldNormal, homeNorm, homeWeight));
    }

    if (centerWeight > 0.001) {
      vec3 centerNorm;
      vec4 centerPos = applyMembrane(
        worldPosRaw.xyz,
        worldNormalRaw,
        uSharedCenter,
        uBaseSoftRadius * centerScale,
        uBaseMaxRadius * centerScale,
        centerNorm
      );
      deformedWorldPos = mix(deformedWorldPos, centerPos.xyz, centerWeight);
      deformedWorldNormal = normalize(mix(deformedWorldNormal, centerNorm, centerWeight));
    }

    vec3 depthRefCenter = mix(uHomeCenter, uSharedCenter, migrateT);
    float activeScale = mix(homeScale, centerScale, migrateT);
    float effectiveDepthRange = max(uBaseDepthRange * activeScale, 0.001);

    vec4 mvPosition = viewMatrix * vec4(deformedWorldPos, 1.0);
    vec4 mvCenter = viewMatrix * vec4(depthRefCenter, 1.0);

    float relZ = (mvPosition.z - mvCenter.z) / effectiveDepthRange;
    vDepthNorm = relZ * 0.5 + 0.5;

    vViewNormal = normalize(mat3(viewMatrix) * deformedWorldNormal);
    vViewDir = normalize(-mvPosition.xyz);

    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRAGMENT_SHADER = /* glsl */ `
  uniform float uPolarity;
  uniform float uHoverGlow;

  varying float vDepthNorm;
  varying float vColorAbsorb;
  varying vec3 vViewNormal;
  varying vec3 vViewDir;

  // Calibrated depth spectrum matching the reference video's generous cerulean blue band,
  // luminous lemon-yellow / bubblegum-pink front (left), and crisp lime-green tip / pink rim (right)
  vec3 sampleSpectrum(float t) {
    vec3 cLime   = vec3(0.620, 1.000, 0.486); // #9eff7c Lime Mint
    vec3 cAqua   = vec3(0.361, 0.847, 0.745); // #5cd8be Aqua Seafoam
    vec3 cBlue   = vec3(0.184, 0.596, 0.949); // #2f98f2 Vibrant Sky Blue
    vec3 cViolet = vec3(0.643, 0.455, 0.910); // #a474e8 Crisp Orchid Violet
    vec3 cPink   = vec3(0.965, 0.416, 0.698); // #f66ab2 Bubblegum Hot Pink
    vec3 cPeach  = vec3(0.976, 0.682, 0.384); // #f9ae62 Warm Apricot Peach
    vec3 cYellow = vec3(0.969, 0.882, 0.192); // #f7e131 Luminous Lemon Yellow

    float x = clamp(t, 0.0, 1.0);
    vec3 col = cLime;
    col = mix(col, cAqua,   smoothstep(0.08, 0.21, x));
    col = mix(col, cBlue,   smoothstep(0.21, 0.34, x));
    col = mix(col, cViolet, smoothstep(0.56, 0.64, x));
    col = mix(col, cPink,   smoothstep(0.64, 0.73, x));
    col = mix(col, cPeach,  smoothstep(0.77, 0.88, x));
    col = mix(col, cYellow, smoothstep(0.88, 0.97, x));
    return col;
  }

  void main() {
    vec3 N = normalize(vViewNormal);
    vec3 V = normalize(vViewDir);
    float ndotv = clamp(dot(N, V), 0.0, 1.0);

    float rimRecess = pow(1.0 - ndotv, 1.35) * 0.085;
    float shapedDepth = clamp(vDepthNorm - rimRecess, 0.0, 1.0);

    float leftT = clamp(shapedDepth - 0.02, 0.0, 1.0);
    float rightT = clamp(1.0 - shapedDepth + 0.14, 0.0, 1.0);
    float spectrumT = mix(leftT, rightT, uPolarity);

    // Contact-based pigment absorption during fusion:
    // - Warm bubbles (uPolarity ~ 0) touching cool bubbles shift smoothly along the spectrum into vibrant BLUE & PURPLE
    // - Cool bubbles (uPolarity ~ 1) touching warm bubbles shift smoothly into luminous YELLOW & PINK (zero muddy olive!)
    float absorb = clamp(vColorAbsorb, 0.0, 1.0);
    if (absorb > 0.001) {
      float shiftDir = mix(-0.36, 0.44, uPolarity);
      spectrumT = clamp(spectrumT + shiftDir * absorb, 0.0, 1.0);
    }

    vec3 color = sampleSpectrum(spectrumT);

    if (absorb > 0.001) {
      vec3 cBlue   = vec3(0.185, 0.580, 0.965);
      vec3 cPurple = vec3(0.645, 0.390, 0.955);
      vec3 cPink   = vec3(0.985, 0.410, 0.720);
      vec3 cYellow = vec3(0.990, 0.890, 0.210);

      // Rich radial gradient on absorbed pigment preserving luminous 3D graphic clarity
      float coolBlend = smoothstep(0.10, 0.88, (1.0 - ndotv) * 0.52 + (1.0 - shapedDepth) * 0.48);
      vec3 bluePurpleWash = mix(cBlue, cPurple, coolBlend);

      float warmBlend = smoothstep(0.14, 0.86, ndotv * 0.72 + shapedDepth * 0.28);
      vec3 pinkYellowWash = mix(cPink, cYellow, warmBlend);

      vec3 absorbedTint = mix(bluePurpleWash, pinkYellowWash, uPolarity);
      color = mix(color, absorbedTint, absorb * 0.46);
    }

    // Clean, luminous graphic matte finish with zero harsh specular glare
    float softLight = 0.985 + 0.018 * ndotv;
    color *= softLight;

    // Subtle luminosity lift on hover
    color = mix(color, min(color + vec3(0.032), vec3(1.0)), uHoverGlow * 0.5);

    gl_FragColor = vec4(color, 1.0);
  }
`;

export interface DepthGradientMaterialOptions {
  clusterCenter: THREE.Vector3;
  depthRange: number;
  polarity: number;
  softRadius?: number;
  maxRadius?: number;
}

export function createDepthGradientMaterial(
  options: DepthGradientMaterialOptions,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uHomeCenter: { value: options.clusterCenter.clone() },
      uSharedCenter: { value: new THREE.Vector3(0, options.clusterCenter.y, 0) },
      uBaseDepthRange: { value: options.depthRange },
      uBaseSoftRadius: { value: options.softRadius ?? 0.77 },
      uBaseMaxRadius: { value: options.maxRadius ?? 0.99 },
      uPolarity: { value: options.polarity },
      uHoverGlow: { value: 0.0 },
    },
    depthTest: true,
    depthWrite: true,
    side: THREE.FrontSide,
  });
}
