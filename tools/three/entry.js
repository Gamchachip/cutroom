// Offline browser surface used by scene-3d.js. Three.js and GLTFLoader share one module.
import {
  Box3, DirectionalLight, HemisphereLight, LoadingManager, Mesh, PerspectiveCamera,
  PlaneGeometry, Scene, ShadowMaterial, Vector3, WebGLRenderer,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';

window.CutThreeLib = Object.freeze({
  Box3, DirectionalLight, HemisphereLight, LoadingManager, Mesh, PerspectiveCamera,
  PlaneGeometry, Scene, ShadowMaterial, Vector3, WebGLRenderer, GLTFLoader, clone,
});
