import * as THREE from 'three';
import { SnowFieldSim } from '../sim/snowField';
import { SnowMenuSim, SnowMenuWord, SnowMenuWordId } from '../sim/snowMenu';
import { SnowShaderUniforms } from './snowFieldMesh';

interface WordUniforms {
  uTextMap: { value: THREE.Texture };
  uGlow: { value: number };
  uGlowColor: { value: THREE.Color };
  uSunDir: { value: THREE.Vector3 };
  uWordSize: { value: THREE.Vector2 };
  uCarveDepth: { value: number };
  uPillowSize: { value: number };
  uPillowDepth: { value: number };
  uSmallSize: { value: number };
  uSmallDepth: { value: number };
  uSnowColor: { value: THREE.Color };
  uHollowTint: { value: THREE.Color };
}

interface WordVisual {
  word: SnowMenuWord;
  selectable: boolean;
  mesh: THREE.Mesh;
  geom: THREE.BufferGeometry;
  mat: THREE.MeshStandardMaterial;
  uniforms: WordUniforms;
  glow: number;
}

interface LobbyDecalSpec {
  id: string;
  texFile: string;
  x: number;
  z: number;
  width: number;
  height: number;
  depth: number;
  glow: number;
}

function createCarvedTextMaterial(
  tex: THREE.Texture,
  wordW: number,
  wordH: number,
  carveDepth: number
): {
  mat: THREE.MeshStandardMaterial;
  uniforms: WordUniforms;
} {
  const uniforms: WordUniforms = {
    uTextMap: { value: tex },
    uGlow: { value: 0 },
    uGlowColor: { value: new THREE.Color(1.0, 0.65, 0.24) },
    uSunDir: { value: new THREE.Vector3(-0.5, 0.8, 0.1).normalize() },
    uWordSize: { value: new THREE.Vector2(wordW, wordH) },
    uCarveDepth: { value: carveDepth },
    uPillowSize: { value: 2.4 },
    uPillowDepth: { value: 0.2 },
    uSmallSize: { value: 0.85 },
    uSmallDepth: { value: 0.03 },
    uSnowColor: { value: new THREE.Color(0.9, 0.93, 0.98) },
    uHollowTint: { value: new THREE.Color(0.76, 0.84, 0.97) },
  };

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.72,
    metalness: 0.0,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  mat.customProgramCacheKey = () => 'snow_carved_text_v8';

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vTextUv;
varying vec3 vSurfWorldNormal;
varying vec3 vSnowTextWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vTextUv = uv;
vec4 snowTxtWp = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  snowTxtWp = instanceMatrix * snowTxtWp;
#endif
snowTxtWp = modelMatrix * snowTxtWp;
vSnowTextWorldPos = snowTxtWp.xyz;
mat3 snowTxtNMat = mat3(modelMatrix);
#ifdef USE_INSTANCING
  snowTxtNMat = snowTxtNMat * mat3(instanceMatrix);
#endif
vSurfWorldNormal = normalize(snowTxtNMat * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uTextMap;
uniform float uGlow;
uniform vec3 uGlowColor;
uniform vec3 uSunDir;
uniform vec2 uWordSize;
uniform float uCarveDepth;
uniform float uPillowSize;
uniform float uPillowDepth;
uniform float uSmallSize;
uniform float uSmallDepth;
uniform vec3 uSnowColor;
uniform vec3 uHollowTint;
varying vec2 vTextUv;
varying vec3 vSurfWorldNormal;
varying vec3 vSnowTextWorldPos;

vec2 menuSnowHash2(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}

float menuSnowPillows(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  float s = 0.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = 0.1 + 0.8 * menuSnowHash2(i + g);
      vec2 r = g + o - f;
      s += exp(-7.0 * length(r));
    }
  }
  float d = -log(max(s, 1e-6)) / 7.0;
  return 1.0 - 2.2 * d * d;
}

float menuSnowPillowHeight(vec2 wp) {
  return uPillowDepth * menuSnowPillows(wp / uPillowSize) + uSmallDepth * menuSnowPillows(wp / uSmallSize + 31.7);
}

float snowGrainHash(vec2 p) {
  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
}
float snowGrain(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(snowGrainHash(i), snowGrainHash(i + vec2(1.0, 0.0)), u.x),
    mix(snowGrainHash(i + vec2(0.0, 1.0)), snowGrainHash(i + vec2(1.0, 1.0)), u.x),
    u.y
  );
}

float snowPowderField(vec2 wp) {
  return 0.65 * snowGrain(wp * 13.5) + 0.35 * snowGrain(wp * 32.0 + 17.3);
}

void sampleCarvedPom(vec2 uv, vec3 worldPos, out vec2 hitUv, out float hitDepth) {
  hitUv = uv;
  float d0 = texture2D(uTextMap, uv).b;
  if (d0 <= 0.002) {
    hitDepth = 0.0;
    return;
  }
  vec3 V = normalize(worldPos - cameraPosition);
  float denom = max(-V.y, 0.25);
  vec2 pomMax = vec2(
    (-V.x / denom) * uCarveDepth / max(uWordSize.x, 0.1),
    (V.z / denom) * uCarveDepth / max(uWordSize.y, 0.1)
  );
  const float steps = 16.0;
  float prevT = 0.0;
  for (int i = 1; i <= 16; i++) {
    float t = float(i) / steps;
    vec2 uvt = clamp(uv + pomMax * t, vec2(0.002), vec2(0.998));
    float sd = texture2D(uTextMap, uvt).b;
    if (t >= sd) {
      float lo = prevT;
      float hi = t;
      for (int b = 0; b < 4; b++) {
        float mid = 0.5 * (lo + hi);
        vec2 uvm = clamp(uv + pomMax * mid, vec2(0.002), vec2(0.998));
        float sm = texture2D(uTextMap, uvm).b;
        if (mid >= sm) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      float bestT = 0.5 * (lo + hi);
      hitUv = clamp(uv + pomMax * bestT, vec2(0.002), vec2(0.998));
      hitDepth = texture2D(uTextMap, hitUv).b;
      return;
    }
    prevT = t;
  }
  hitUv = clamp(uv + pomMax, vec2(0.002), vec2(0.998));
  hitDepth = texture2D(uTextMap, hitUv).b;
}

float computeCarvedShadow(vec2 hitUv, float hitDepth) {
  if (hitDepth <= 0.012) return 0.0;
  vec3 S = normalize(uSunDir);
  float denom = max(S.y, 0.28);
  vec2 sunUv = vec2(
    (-S.x / denom) * uCarveDepth / max(uWordSize.x, 0.1),
    (S.z / denom) * uCarveDepth / max(uWordSize.y, 0.1)
  );
  float occSum = 0.0;
  float wSum = 0.0;
  for (int i = 1; i <= 10; i++) {
    float frac = float(i) / 10.0;
    float rayDepth = hitDepth * (1.0 - frac);
    vec2 uvs = clamp(hitUv + sunUv * (hitDepth * frac), vec2(0.002), vec2(0.998));
    float sDepth = texture2D(uTextMap, uvs).b;
    float diff = rayDepth - sDepth;
    float w = 1.20 - 0.58 * frac;
    occSum += smoothstep(0.01, 0.28, diff) * w;
    wSum += w;
  }
  return clamp((occSum / max(wSum, 1e-4)) * 1.40, 0.0, 1.0);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
vec2 pomHitUv;
float pomHitDepth;
sampleCarvedPom(vTextUv, vSnowTextWorldPos, pomHitUv, pomHitDepth);
vec4 tHit = texture2D(uTextMap, pomHitUv);
float outerAlpha = texture2D(uTextMap, vTextUv).a;
float castOcc = computeCarvedShadow(pomHitUv, pomHitDepth);

// Match SnowFieldMesh Voronoi snow pillows + hollow tint seamlessly
float snowH0 = menuSnowPillowHeight(vSnowTextWorldPos.xz);
float snowPeak = max(uPillowDepth + uSmallDepth, 0.001);
float snowHol = clamp(0.35 + 0.65 * snowH0 / snowPeak, 0.0, 1.0);
vec3 snowBase = mix(uHollowTint, uSnowColor, snowHol);

vec2 gxy = tHit.rg * 2.0 - 1.0;
vec3 grooveWs = normalize(vec3(-gxy.x * 2.35, 1.0, -gxy.y * 2.35));
float wallSlope = smoothstep(0.04, 0.44, length(gxy));
float sunFacing = clamp(dot(grooveWs, normalize(uSunDir)), 0.0, 1.0);

// Broad, gentle sunlit snow-rim swell outside the lip (~+0.08 pushed-powder lift, no tight halo)
float rimMask = (1.0 - smoothstep(0.0, 0.08, pomHitDepth)) * smoothstep(0.035, 0.26, length(gxy));
snowBase *= 1.0 + 0.082 * rimMask * (0.28 + 0.72 * sunFacing) - 0.035 * rimMask * (1.0 - sunFacing);

// Rich yet luminous cool periwinkle snow shadow gradient (split cleanly between Round 2 & Round 3)
vec3 icyWall = vec3(0.53, 0.61, 0.83);
vec3 deepTrough = vec3(0.39, 0.47, 0.73);
vec3 baseCol = mix(snowBase, icyWall, smoothstep(0.015, 0.50, pomHitDepth));
baseCol = mix(baseCol, deepTrough, smoothstep(0.40, 0.96, pomHitDepth));

// Directional contrast: warm sunlit opposite inner walls vs rich cool periwinkle shadowed bowl
vec3 warmWall = vec3(0.99, 0.96, 0.91);
float sunlitWall = sunFacing * wallSlope * (1.0 - castOcc * 0.70) * smoothstep(0.015, 0.28, pomHitDepth);
baseCol = mix(baseCol, warmWall, clamp(sunlitWall * 0.74, 0.0, 0.78));

// Balanced soft-penumbra periwinkle self-shadow without dark royal-blue ink crushing
vec3 shadowTint = vec3(0.54, 0.61, 0.84);
baseCol *= mix(vec3(1.0), shadowTint, castOcc * 0.84);
baseCol = max(baseCol, vec3(0.30, 0.37, 0.60));

// Tactile granular winter snowpack grain across rims, walls, and troughs
float powder = snowPowderField(vSnowTextWorldPos.xz);
float microGrain = (powder - 0.5) * (0.048 + 0.035 * smoothstep(0.0, 0.5, pomHitDepth));
diffuseColor.rgb = baseCol * (1.0 + microGrain * outerAlpha);
diffuseColor.a = outerAlpha;`
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
const float menuSnowEps = 0.03;
float msh0 = menuSnowPillowHeight(vSnowTextWorldPos.xz);
float mshx = menuSnowPillowHeight(vSnowTextWorldPos.xz + vec2(menuSnowEps, 0.0));
float mshz = menuSnowPillowHeight(vSnowTextWorldPos.xz + vec2(0.0, menuSnowEps));
vec3 menuSnowGrad = vec3((mshx - msh0) / menuSnowEps, 0.0, (mshz - msh0) / menuSnowEps) * mix(1.0, 0.40, pomHitDepth);

const float gEps = 0.018;
float pg0 = snowPowderField(vSnowTextWorldPos.xz);
float pgx = snowPowderField(vSnowTextWorldPos.xz + vec2(gEps, 0.0));
float pgz = snowPowderField(vSnowTextWorldPos.xz + vec2(0.0, gEps));
vec3 powderGrad = vec3((pgx - pg0) / gEps, 0.0, (pgz - pg0) / gEps) * 0.008 * (0.55 + 0.45 * clamp(length(gxy) + pomHitDepth, 0.0, 1.0));

vec3 surfWs = length(vSurfWorldNormal) > 1e-4 ? normalize(vSurfWorldNormal) : vec3(0.0, 1.0, 0.0);
vec3 pillowSurfWs = normalize(surfWs - (menuSnowGrad - surfWs * dot(surfWs, menuSnowGrad)));
vec3 carvedWs = normalize(grooveWs - (menuSnowGrad - grooveWs * dot(grooveWs, menuSnowGrad)) * 0.60 - powderGrad);
vec3 blendedWs = normalize(mix(pillowSurfWs, carvedWs, clamp(tHit.a * 1.25, 0.0, 1.0)));
normal = normalize((viewMatrix * vec4(blendedWs, 0.0)).xyz);`
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
reflectedLight.indirectDiffuse *= mix(vec3(1.0), vec3(0.54, 0.61, 0.84), pomHitDepth * 0.82);`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
float bowlBounce = smoothstep(0.12, 0.85, pomHitDepth) * (0.35 + 0.65 * castOcc);
totalEmissiveRadiance += vec3(0.014, 0.020, 0.044) * bowlBounce;
totalEmissiveRadiance += uGlowColor * uGlow * (0.20 + pomHitDepth) * 0.85;`
      );
  };

  return { mat, uniforms };
}

/**
 * Renders the carved Snow Start Menu words ("SnowBrawl", "Story", "Versus", "How To Play", "Settings")
 * using 16-step binary-refined POM + soft penumbra shadows + Voronoi pillow parity draped onto the heightfield.
 */
export class SnowMenuRenderer {
  readonly group = new THREE.Group();
  readonly lobbyGroup = new THREE.Group();
  private readonly visuals: WordVisual[] = [];
  private readonly lobbyVisuals: Array<{
    spec: LobbyDecalSpec;
    geom: THREE.BufferGeometry;
    uniforms: WordUniforms;
  }> = [];
  private lastFieldEditSeq = -1;
  private lastLobbyFieldEditSeq = -1;

  constructor(menu: SnowMenuSim) {
    this.group.name = 'SnowStartMenu';
    this.lobbyGroup.name = 'SnowOnlineLobby';
    this.lobbyGroup.visible = false;
    this.group.parent?.add(this.lobbyGroup);
    const texLoader = new THREE.TextureLoader();

    const lobbySpecs: LobbyDecalSpec[] = [
      { id: 'Line', texFile: 'T_SnowText_Line.webp', x: 0, z: 0, width: 2.1, height: 17.5, depth: 0.34, glow: 0 },
      { id: 'Red', texFile: 'T_SnowText_Red.webp', x: -5.6, z: 0, width: 4.8, height: 2.4, depth: 0.4, glow: 0.35 },
      { id: 'Blue', texFile: 'T_SnowText_Blue.webp', x: 5.6, z: 0, width: 4.8, height: 2.4, depth: 0.4, glow: 0.35 },
    ];
    for (const ls of lobbySpecs) {
      const segX = Math.max(8, Math.round((ls.width / ls.height) * 8));
      const segZ = ls.id === 'Line' ? 16 : 8;
      const geom = new THREE.PlaneGeometry(ls.width, ls.height, segX, segZ);
      geom.rotateX(-Math.PI * 0.5);
      geom.rotateY(Math.PI);

      const tex = texLoader.load(`./assets/ui/snow_text/${ls.texFile}`);
      tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.anisotropy = 8;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;

      const { mat, uniforms } = createCarvedTextMaterial(tex, ls.width, ls.height, ls.depth);
      if (ls.id === 'Red') uniforms.uGlowColor.value.setRGB(1.0, 0.32, 0.28);
      else if (ls.id === 'Blue') uniforms.uGlowColor.value.setRGB(0.28, 0.65, 1.0);
      uniforms.uGlow.value = ls.glow;

      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(ls.x, 0, ls.z);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      this.lobbyGroup.add(mesh);
      this.lobbyVisuals.push({ spec: ls, geom, uniforms });
    }

    for (const w of menu.words) {
      const width = w.height * w.aspect;
      const segX = Math.max(8, Math.round(w.aspect * 8));
      const geom = new THREE.PlaneGeometry(width, w.height, segX, 8);
      geom.rotateX(-Math.PI * 0.5);
      // Mirror horizontally & vertically so carved text faces ArenaCam (-Z looking +Z) right-side-up!
      geom.rotateY(Math.PI);

      const tex = texLoader.load(`./assets/ui/snow_text/${w.texFile}`);
      tex.flipY = false;
      tex.colorSpace = THREE.NoColorSpace;
      tex.anisotropy = 8;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;

      const { mat, uniforms } = createCarvedTextMaterial(tex, width, w.height, w.selectable ? 0.37 : 0.42);
      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(w.x, 0, w.z);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.userData.wordId = w.id;
      this.group.add(mesh);

      this.visuals.push({
        word: w,
        selectable: w.selectable,
        mesh,
        geom,
        mat,
        uniforms,
        glow: 0,
      });
    }
  }

  private drapeToHeightfield(field: SnowFieldSim): void {
    for (const v of this.visuals) {
      const posAttr = v.geom.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < posAttr.count; i++) {
        const wx = v.word.x + posAttr.getX(i);
        const wz = v.word.z + posAttr.getZ(i);
        posAttr.setY(i, field.sampleHeightBilinear(wx, wz) + 0.015);
      }
      posAttr.needsUpdate = true;
      v.geom.computeVertexNormals();
      v.geom.computeBoundingBox();
      v.geom.computeBoundingSphere();
    }
  }

  pickWordAtRay(ray: THREE.Ray): SnowMenuWordId | null {
    const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
    const meshes = this.visuals.filter((v) => v.selectable).map((v) => v.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.wordId as SnowMenuWordId | undefined) ?? null;
  }

  sync(
    visible: boolean,
    menu: SnowMenuSim,
    field: SnowFieldSim,
    dt: number,
    sunDir?: THREE.Vector3,
    snowUniforms?: SnowShaderUniforms,
    votedWordId?: SnowMenuWordId | null
  ): void {
    this.group.visible = visible;
    if (!visible) return;

    if (field.editSeq !== this.lastFieldEditSeq) {
      this.drapeToHeightfield(field);
      this.lastFieldEditSeq = field.editSeq;
    }

    for (const v of this.visuals) {
      if (sunDir) {
        v.uniforms.uSunDir.value.copy(sunDir);
      }
      if (snowUniforms) {
        v.uniforms.uPillowSize.value = snowUniforms.uPillowSize.value;
        v.uniforms.uPillowDepth.value = snowUniforms.uPillowDepth.value;
        v.uniforms.uSmallSize.value = snowUniforms.uSmallSize.value;
        v.uniforms.uSmallDepth.value = snowUniforms.uSmallDepth.value;
        v.uniforms.uSnowColor.value.copy(snowUniforms.uSnowColor.value);
        v.uniforms.uHollowTint.value.copy(snowUniforms.uHollowTint.value);
      }
      const isHover = v.selectable && menu.hoveredId === v.word.id;
      const isVoted = v.selectable && votedWordId === v.word.id;
      const targetGlow = isHover ? 1 : isVoted ? 0.62 : 0;
      v.glow += (targetGlow - v.glow) * Math.min(1, 10 * dt);
      v.uniforms.uGlow.value = v.glow;
    }
  }

  syncOnlineLobby(
    visible: boolean,
    field: SnowFieldSim,
    myTeam: 0 | 1,
    sunDir?: THREE.Vector3,
    snowUniforms?: SnowShaderUniforms
  ): void {
    this.lobbyGroup.visible = visible;
    if (!visible) return;

    if (field.editSeq !== this.lastLobbyFieldEditSeq) {
      for (const lv of this.lobbyVisuals) {
        const posAttr = lv.geom.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < posAttr.count; i++) {
          const wx = lv.spec.x + posAttr.getX(i);
          const wz = lv.spec.z + posAttr.getZ(i);
          posAttr.setY(i, field.sampleHeightBilinear(wx, wz) + 0.015);
        }
        posAttr.needsUpdate = true;
        lv.geom.computeVertexNormals();
      }
      this.lastLobbyFieldEditSeq = field.editSeq;
    }

    for (const lv of this.lobbyVisuals) {
      if (sunDir) lv.uniforms.uSunDir.value.copy(sunDir);
      if (snowUniforms) {
        lv.uniforms.uPillowSize.value = snowUniforms.uPillowSize.value;
        lv.uniforms.uPillowDepth.value = snowUniforms.uPillowDepth.value;
        lv.uniforms.uSmallSize.value = snowUniforms.uSmallSize.value;
        lv.uniforms.uSmallDepth.value = snowUniforms.uSmallDepth.value;
        lv.uniforms.uSnowColor.value.copy(snowUniforms.uSnowColor.value);
        lv.uniforms.uHollowTint.value.copy(snowUniforms.uHollowTint.value);
      }
      if (lv.spec.id === 'Red') {
        lv.uniforms.uGlow.value = myTeam === 0 ? 0.85 : 0.15;
      } else if (lv.spec.id === 'Blue') {
        lv.uniforms.uGlow.value = myTeam === 1 ? 0.85 : 0.15;
      }
    }
  }
}
