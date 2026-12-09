import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

let sharedLoader: GLTFLoader | null = null;

export async function getGltfLoader(): Promise<GLTFLoader> {
  if (!sharedLoader) {
    await MeshoptDecoder.ready;
    sharedLoader = new GLTFLoader();
    sharedLoader.setMeshoptDecoder(MeshoptDecoder);
  }
  return sharedLoader;
}
