import * as THREE from 'three';
import { SnowFieldSim } from '../sim/snowField';
import { SnowMenuSim, SnowMenuWordId } from '../sim/snowMenu';

interface WordVisual {
  id: SnowMenuWordId;
  selectable: boolean;
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  baseW: number;
  baseH: number;
  glow: number;
}

/**
 * Renders the carved Snow Start Menu words ("SnowBrawl", "Story", "Versus", "Start")
 * directly on the arena snow field with hover glow and click-to-select raycasting.
 */
export class SnowMenuRenderer {
  readonly group = new THREE.Group();
  private readonly visuals: WordVisual[] = [];
  private readonly baseTint = new THREE.Color(0x5a7399);
  private readonly hoverTint = new THREE.Color(0xffb347);

  constructor(menu: SnowMenuSim) {
    this.group.name = 'SnowStartMenu';
    const texLoader = new THREE.TextureLoader();

    for (const w of menu.words) {
      const width = w.height * w.aspect;
      const geom = new THREE.PlaneGeometry(width, w.height);
      geom.rotateX(-Math.PI * 0.5);
      // Mirror horizontally & vertically so carved text faces ArenaCam (-Z looking +Z) right-side-up!
      geom.rotateY(Math.PI);

      const tex = texLoader.load(`./assets/ui/snow_text/${w.texFile}`);
      tex.flipY = false;
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;

      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        color: w.selectable ? this.baseTint.clone() : new THREE.Color(0x475e80),
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      });

      const mesh = new THREE.Mesh(geom, mat);
      mesh.position.set(w.x, 0.035, w.z);
      mesh.userData.wordId = w.id;
      this.group.add(mesh);

      this.visuals.push({
        id: w.id,
        selectable: w.selectable,
        mesh,
        mat,
        baseW: width,
        baseH: w.height,
        glow: 0,
      });
    }
  }

  pickWordAtRay(ray: THREE.Ray): SnowMenuWordId | null {
    const raycaster = new THREE.Raycaster(ray.origin, ray.direction);
    const meshes = this.visuals.filter((v) => v.selectable).map((v) => v.mesh);
    const hits = raycaster.intersectObjects(meshes, false);
    if (hits.length === 0) return null;
    return (hits[0].object.userData.wordId as SnowMenuWordId | undefined) ?? null;
  }

  sync(visible: boolean, menu: SnowMenuSim, field: SnowFieldSim, dt: number): void {
    this.group.visible = visible;
    if (!visible) return;

    for (const v of this.visuals) {
      const w = menu.words.find((x) => x.id === v.id)!;
      const isHover = v.selectable && menu.hoveredId === v.id;
      const targetGlow = isHover ? 1 : 0;
      v.glow += (targetGlow - v.glow) * Math.min(1, 10 * dt);

      if (v.selectable) {
        v.mat.color.copy(this.baseTint).lerp(this.hoverTint, v.glow);
        v.mat.opacity = 0.88 + 0.12 * v.glow;
        v.mesh.scale.setScalar(1 + 0.06 * v.glow);
      }
      const surfY = field.sampleHeightBilinear(w.x, w.z);
      v.mesh.position.y = Math.max(0.035, surfY + 0.04);
    }
  }
}
