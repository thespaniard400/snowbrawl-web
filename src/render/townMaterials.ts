import * as THREE from 'three';

interface SlotConfig {
  texSet: string;
  mortar: [number, number, number];
  roughness: number;
  emissive: number;
}

/** Exact port of harness/ue_python/import_proc_buildings.py SLOTS table. */
const BUILDING_SLOTS: Record<string, SlotConfig> = {
  wall_brick: { texSet: 'brick', mortar: [0.55, 0.53, 0.5], roughness: 0.85, emissive: 0.0 },
  wall_siding: { texSet: 'siding', mortar: [0.12, 0.1, 0.08], roughness: 0.7, emissive: 0.0 },
  wall_plaster: { texSet: 'plaster', mortar: [1, 1, 1], roughness: 0.85, emissive: 0.0 },
  wall_ashlar: { texSet: 'stone', mortar: [0.42, 0.38, 0.32], roughness: 0.85, emissive: 0.0 },
  wall_stucco: { texSet: 'plaster', mortar: [1, 1, 1], roughness: 0.8, emissive: 0.0 },
  wall_painted: { texSet: 'wood', mortar: [0.5, 0.5, 0.5], roughness: 0.45, emissive: 0.0 },
  dome: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.35, emissive: 0.0 },
  beam: { texSet: 'timber', mortar: [0.1, 0.06, 0.03], roughness: 0.6, emissive: 0.0 },
  frame: { texSet: 'wood', mortar: [0.5, 0.5, 0.5], roughness: 0.5, emissive: 0.0 },
  chimney: { texSet: 'brick', mortar: [0.5, 0.48, 0.45], roughness: 0.85, emissive: 0.0 },
  stone: { texSet: 'capstone', mortar: [1, 1, 1], roughness: 0.7, emissive: 0.0 },
  trim: { texSet: 'wood', mortar: [0.5, 0.5, 0.5], roughness: 0.55, emissive: 0.0 },
  door: { texSet: 'wood', mortar: [0.5, 0.5, 0.5], roughness: 0.45, emissive: 0.0 },
  shutter: { texSet: 'wood', mortar: [0.5, 0.5, 0.5], roughness: 0.55, emissive: 0.0 },
  roof: { texSet: 'shingle', mortar: [0.05, 0.04, 0.04], roughness: 0.8, emissive: 0.0 },
  snow: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.5, emissive: 0.0 },
  awning_a: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.9, emissive: 0.0 },
  awning_b: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.9, emissive: 0.0 },
  ice: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.2, emissive: 0.0 },
  garland: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.85, emissive: 0.0 },
  bow: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.6, emissive: 0.0 },
  bulb: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.25, emissive: 1.8 },
  wire: { texSet: 'flat', mortar: [1, 1, 1], roughness: 0.75, emissive: 0.0 },
  glass_lit: { texSet: 'window', mortar: [1, 1, 1], roughness: 0.3, emissive: 1.6 },
  glass_dark: { texSet: 'window', mortar: [1, 1, 1], roughness: 0.08, emissive: 0.0 },
};

export interface TownMaterialBank {
  buildingSlots: Record<string, THREE.MeshStandardMaterial>;
  roadMaterials: Record<string, THREE.MeshStandardMaterial>;
  windowGlowUniform: { value: number };
  signGlowUniform: { value: number };
  christmasTimeUniform: { value: number };
  uvBuildingMaterials: THREE.MeshStandardMaterial[];
}

function loadTex(
  loader: THREE.TextureLoader,
  url: string,
  srgb: boolean,
  repeat = true
): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
        tex.flipY = false; // glTF UV convention
        if (repeat) {
          tex.wrapS = THREE.RepeatWrapping;
          tex.wrapT = THREE.RepeatWrapping;
        }
        tex.anisotropy = 4;
        resolve(tex);
      },
      undefined,
      (err) => reject(new Error(`Failed texture ${url}: ${String(err)}`))
    );
  });
}

function createBuildingSlotMaterial(
  name: string,
  maskTex: THREE.Texture,
  normalTex: THREE.Texture,
  cfg: SlotConfig,
  windowGlowUniform: { value: number }
): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    name,
    map: maskTex,
    normalMap: normalTex,
    roughness: cfg.roughness,
    metalness: 0.0,
    vertexColors: true,
  });

  const isLit = cfg.emissive > 0;
  mat.customProgramCacheKey = () => (isLit ? 'town_bld_lit_v1' : 'town_bld_v1');

  const mortarColor = new THREE.Color(cfg.mortar[0], cfg.mortar[1], cfg.mortar[2]);

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uMortar = { value: mortarColor };
    if (isLit) {
      shader.uniforms.uEmissiveGlow = windowGlowUniform;
    }

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform vec3 uMortar;
${isLit ? 'uniform float uEmissiveGlow;' : ''}`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
  vec3 bldMask = texture2D( map, vMapUv ).rgb;
  vec3 bldVc = vec3(1.0);
  #ifdef USE_COLOR
    bldVc = vColor.rgb;
  #endif
  vec3 bldTinted = bldVc * bldMask.g;
  vec3 bldCol = mix(uMortar, bldTinted, bldMask.r) * bldMask.b;
  diffuseColor.rgb *= bldCol;
#endif`
      )
      .replace('#include <color_fragment>', '// vertex color already consumed in map_fragment');

    if (isLit) {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#ifdef USE_MAP
  vec3 bldVcEm = vec3(1.0);
  #ifdef USE_COLOR
    bldVcEm = vColor.rgb;
  #endif
  float bldTone = texture2D( map, vMapUv ).g;
  totalEmissiveRadiance = bldVcEm * bldTone * uEmissiveGlow;
#endif`
      );
    }
  };

  return mat;
}

function applyPaintedRoadOverlay(
  mat: THREE.MeshStandardMaterial,
  paintedTex: THREE.Texture,
  snowFloor: number
): void {
  mat.defines = { ...(mat.defines ?? {}), USE_UV1: '' };
  mat.customProgramCacheKey = () => 'road_painted_atlas_v2';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uRoadPaintedMap = { value: paintedTex };
    shader.uniforms.uRoadSnowFloor = { value: snowFloor };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec2 vRoadAtlasUv;
varying vec2 vRoadWorldXZ;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vRoadAtlasUv = uv1;
vec4 roadWp = modelMatrix * vec4( transformed, 1.0 );
vRoadWorldXZ = roadWp.xz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform sampler2D uRoadPaintedMap;
uniform float uRoadSnowFloor;
varying vec2 vRoadAtlasUv;
varying vec2 vRoadWorldXZ;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
float roadAx = abs(vRoadWorldXZ.x);
float roadWz = vRoadWorldXZ.y;
float roadAz = abs(roadWz);
float roadInSouth = step(-23.41, roadWz) * step(roadWz, -12.19) * smoothstep(32.0, 30.0, roadAx);
float roadInNorth = step(12.19, roadWz) * step(roadWz, 23.41) * smoothstep(36.0, 34.0, roadAx);
float roadInNS = step(12.19, roadAx) * step(roadAx, 23.41) * smoothstep(36.0, 34.0, roadAz);
float roadInBounds = clamp(max(max(roadInSouth, roadInNorth), roadInNS), 0.0, 1.0);
vec3 paintedRoadCol = texture2D(uRoadPaintedMap, vRoadAtlasUv).rgb;
diffuseColor.rgb = mix(diffuseColor.rgb, paintedRoadCol, roadInBounds);
float roadSnowMask = roadInBounds * smoothstep(uRoadSnowFloor, uRoadSnowFloor + 0.25, dot(paintedRoadCol, vec3(0.2126, 0.7152, 0.0722)));`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.82, roadSnowMask);`
      );
  };
}

export async function loadTownMaterials(): Promise<TownMaterialBank> {
  const loader = new THREE.TextureLoader();
  const windowGlowUniform = { value: 0.25 };
  const signGlowUniform = { value: 0.12 };
  const christmasTimeUniform = { value: 0 };

  const texSetNames = [...new Set(Object.values(BUILDING_SLOTS).map((s) => s.texSet))];
  const texSets: Record<string, { mask: THREE.Texture; normal: THREE.Texture }> = {};

  await Promise.all([
    ...texSetNames.map(async (set) => {
      const [mask, normal] = await Promise.all([
        loadTex(loader, `./assets/buildings/tex/${set}_mask.webp`, false, true),
        loadTex(loader, `./assets/buildings/tex/${set}_normal.webp`, false, true),
      ]);
      texSets[set] = { mask, normal };
    }),
    loadTex(loader, './assets/buildings/tex/sign_atlas.webp', true, false).then((atlas) => {
      texSets['__sign_atlas'] = { mask: atlas, normal: atlas };
    }),
  ]);

  const buildingSlots: Record<string, THREE.MeshStandardMaterial> = {};
  for (const [slotName, cfg] of Object.entries(BUILDING_SLOTS)) {
    const pair = texSets[cfg.texSet];
    buildingSlots[slotName] = createBuildingSlotMaterial(
      slotName,
      pair.mask,
      pair.normal,
      cfg,
      windowGlowUniform
    );
  }

  const signAtlas = texSets['__sign_atlas'].mask;
  const signMat = new THREE.MeshStandardMaterial({
    name: 'sign',
    map: signAtlas,
    emissiveMap: signAtlas,
    emissive: new THREE.Color(1, 0.95, 0.85),
    emissiveIntensity: 0.2,
    roughness: 0.55,
    metalness: 0.0,
  });
  buildingSlots['sign'] = signMat;

  const roadMaterials: Record<string, THREE.MeshStandardMaterial> = {};
  const roadSurfs = ['ROAD_STRAIGHT', 'ROAD_INTERSECTION', 'PAVERS', 'CURB'] as const;
  const paintedRoadTexPromise = loadTex(
    loader,
    './assets/roads/tex/roads_snow_atlas_4k.webp',
    true,
    false
  );
  await Promise.all([
    ...roadSurfs.map(async (surf) => {
      const [base, rough, norm] = await Promise.all([
        loadTex(loader, `./assets/roads/tex/${surf}_basecolor.webp`, true, true),
        loadTex(loader, `./assets/roads/tex/${surf}_roughness.webp`, false, true),
        loadTex(loader, `./assets/roads/tex/${surf}_normal.webp`, false, true),
      ]);
      roadMaterials[surf] = new THREE.MeshStandardMaterial({
        name: `road_${surf}`,
        map: base,
        roughnessMap: rough,
        normalMap: norm,
        roughness: 1.0,
        metalness: 0.0,
      });
    }),
    paintedRoadTexPromise,
  ]);
  const paintedRoadTex = await paintedRoadTexPromise;
  paintedRoadTex.anisotropy = 16;
  for (const surf of roadSurfs) {
    const snowFloor = surf === 'ROAD_STRAIGHT' || surf === 'ROAD_INTERSECTION' ? 0.2 : 0.42;
    applyPaintedRoadOverlay(roadMaterials[surf], paintedRoadTex, snowFloor);
  }

  return { buildingSlots, roadMaterials, windowGlowUniform, signGlowUniform, christmasTimeUniform, uvBuildingMaterials: [] };
}

/**
 * Matches a GLTF material name (e.g. "/mat/wall_brick") to one of the 21 M_TownBuilding slots.
 */
export function resolveBuildingSlotMaterial(
  matName: string,
  bank: TownMaterialBank
): THREE.MeshStandardMaterial | null {
  const lower = matName.toLowerCase();
  let bestKey: string | null = null;
  for (const key of Object.keys(bank.buildingSlots)) {
    if (lower.endsWith(key) && (!bestKey || key.length > bestKey.length)) {
      bestKey = key;
    }
  }
  return bestKey ? bank.buildingSlots[bestKey] : null;
}
