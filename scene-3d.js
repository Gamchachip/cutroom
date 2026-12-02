// GLB geometry stays in project units (+Y up). One transparent WebGL surface is
// shared across preview and export. Its pixels are composited before the next draw.
(() => {
  'use strict';
  const T = window.CutThreeLib;
  const models = new WeakMap();
  let stage;

  async function parseGLB(buffer) {
    const header = new DataView(buffer);
    if (header.byteLength < 20 || header.getUint32(0) !== 0x676c5446 ||
      header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== header.byteLength)
      throw new Error('glTF 2.0 바이너리(.glb) 파일을 선택하세요.');
    const manager = new T.LoadingManager();
    let failedImage = false;
    manager.onError = () => { failedImage = true; };
    manager.setURLModifier(url => {
      if (!/^(data:|blob:)/i.test(url)) throw new Error('GLB 안에 모델 원본과 텍스처를 포함하세요.');
      return url;
    });
    const loader = new T.GLTFLoader(manager);
    loader.register(parser => ({
      name: 'CUTROOM_embedded_resources',
      beforeRoot() {
        const json = parser.json;
        for (const resource of [...(json.buffers ?? []), ...(json.images ?? [])])
          if (resource.uri !== undefined && !/^data:/i.test(resource.uri))
            throw new Error('외부 파일을 사용한 GLB입니다. 버퍼와 텍스처를 GLB 안에 포함하세요.');
        for (const ext of json.extensionsRequired ?? [])
          if (!(ext in parser.extensions) || ['KHR_texture_basisu', 'EXT_meshopt_compression',
            'KHR_meshopt_compression', 'KHR_draco_mesh_compression'].includes(ext))
            throw new Error('지원하지 않는 필수 GLB 확장입니다 · ' + ext);
      },
    }));
    const { scene, scenes, parser } = await loader.parseAsync(buffer, '');
    const parsed = { scene, scenes, nodes: [] };
    try {
      if (failedImage) throw new Error('GLB에 포함된 텍스처를 열 수 없습니다.');
      const bounds = new T.Box3().setFromObject(scene);
      if (bounds.isEmpty() || ![...bounds.min.toArray(), ...bounds.max.toArray()].every(Number.isFinite))
        throw new Error('GLB 기본 장면에 표시할 지오메트리가 없습니다.');
      parsed.bounds = { min: bounds.min.toArray(), max: bounds.max.toArray() };
      // GLTFLoader sanitizes and uniquifies Object3D.name. Preserve authoring names,
      // including punctuation, and expose only unambiguous original glTF nodes.
      const named = new Map();
      scene.traverse(object => {
        const index = parser.associations.get(object)?.nodes;
        const name = parser.json.nodes?.[index]?.name;
        if (name?.trim()) named.set(name, named.has(name) ? null : object);
      });
      for (const [name, object] of named) {
        if (object) parsed.nodes.push(name);
        else named.delete(name);
      }
      models.set(scene, { bounds, named });
      return parsed;
    } catch (error) {
      disposeGLB(parsed);
      throw error;
    }
  }

  function disposeGLB({ scene, scenes = [scene] }) {
    const geometries = new Set(), materials = new Set(), textures = new Set(), images = new Set();
    const disposeObject = object => {
      if (object.geometry) geometries.add(object.geometry);
      if (object.material)
        for (const material of [].concat(object.material)) materials.add(material);
      object.skeleton?.dispose();
      object.shadow?.dispose();
    };
    for (const model of scenes) model.traverse(disposeObject);
    models.get(scene)?.copy?.traverse(disposeObject);
    for (const material of materials) {
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      material.dispose();
    }
    for (const texture of textures) {
      images.add(texture.image);
      texture.dispose();
    }
    for (const image of images) image?.close?.();
    for (const geometry of geometries) geometry.dispose();
    models.delete(scene);
  }

  function createStage() {
    let gl;
    try { gl = new T.WebGLRenderer({ alpha: true, antialias: true }); }
    catch { throw new Error('3D 장면을 표시하려면 WebGL 2를 사용할 수 있는 브라우저가 필요합니다.'); }
    gl.setClearColor(0, 0);
    gl.shadowMap.enabled = true;
    const scene = new T.Scene(), camera = new T.PerspectiveCamera();
    const key = new T.DirectionalLight(0xffe8c0, 2.3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const floor = new T.Mesh(new T.PlaneGeometry(1, 1), new T.ShadowMaterial({ opacity: .4 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(new T.HemisphereLight(0xfff3da, 0xa4b9c5, 1.85), key, key.target, floor);
    return { gl, scene, camera, key, floor };
  }
  function instance(source) {
    const model = models.get(source);
    if (!model) throw new Error('GLB 원본을 다시 열어 주세요.');
    if (model.copy) return model;
    const objects = [], copies = [];
    const copy = T.clone(source);
    source.traverse(o => objects.push(o));
    copy.traverse(o => {
      copies.push(o);
      if (o.isMesh) o.castShadow = o.receiveShadow = true;
    });
    const byOriginal = new Map(objects.map((o, i) => [o, copies[i]]));
    const parts = new Map();
    for (const [name, original] of model.named) {
      const node = byOriginal.get(original);
      parts.set(name, { node, position: node.position.clone(), scale: node.scale.clone(), visible: node.visible });
    }
    const center = model.bounds.getCenter(new T.Vector3());
    const radius = Math.max(1e-6, model.bounds.getSize(new T.Vector3()).length() / 2);
    return Object.assign(model, { copy, parts, center, radius });
  }
  function ease(t, mode) {
    if (mode === 'hold') return t < 1 ? 0 : 1;
    if (mode === 'in') return t * t;
    if (mode === 'out') return 1 - (1 - t) ** 3;
    if (mode === 'spring') return 1 - (1 - t) ** 3 * Math.cos(3 * Math.PI * t);
    return t;
  }
  function partOffset(part, frame) {
    const { impact, peak, duration } = CutScene.partTiming(part);
    const unfolding = part.motion === 'unfold';
    const start = unfolding ? (part.scaleY ?? .06) - 1 : (part.travel ?? 1) * (part.motion === 'rise' ? -1 : 1);
    const rebound = part.rebound ?? (unfolding ? .1 : .05);
    if (frame < impact) return start * (1 - ease(frame / impact, part.approach ?? (part.motion === 'drop' ? 'linear' : 'out')));
    if (frame < peak) return rebound * ease((frame - impact) / (peak - impact), 'out');
    if (frame < duration) return rebound * (1 - (frame - peak) / (duration - peak));
    return 0;
  }
  function pose(model, specs, frame) {
    // Walk in hierarchy order so world-space travel also works under transformed parents.
    const changes = new Map();
    for (const spec of specs) {
      const part = model.parts.get(spec.name);
      if (!part) throw new Error('GLB에 고유한 부품 이름이 없습니다 · ' + spec.name);
      changes.set(part.node, { part, spec });
    }
    const offset = new T.Vector3(), origin = new T.Vector3();
    model.copy.traverse(node => {
      const change = changes.get(node);
      if (!change) return;
      const { part, spec } = change, age = frame - (spec.in ?? 0);
      node.visible = part.visible && age >= 0;
      if (age < 0 || !spec.motion || spec.motion === 'show') return;
      const amount = partOffset(spec, age);
      if (spec.motion === 'unfold') node.scale.y = part.scale.y * Math.max(0, 1 + amount);
      else if (amount) {
        const parent = node.parent;
        parent.worldToLocal(offset.set(0, amount, 0));
        parent.worldToLocal(origin.set(0, 0, 0));
        node.position.add(offset.sub(origin));
      }
    });
  }
  function cameraValue(camera, key, frame, fallback) {
    let previous = camera[key] ?? fallback, start = 0;
    for (const k of camera.keys ?? []) {
      if (!(key in k)) continue;
      if (frame < k.f) {
        const t = ease((frame - start) / (k.f - start), k.ease);
        return Array.isArray(previous) ? previous.map((v, i) => v + (k[key][i] - v) * t)
          : previous + (k[key] - previous) * t;
      }
      previous = k[key];
      start = k.f;
    }
    return previous;
  }
  function frameStage(model, layer, frame, aspect) {
    const { camera, key, floor } = stage;
    const { center, radius, bounds } = model, settings = layer.camera ?? {};
    camera.aspect = aspect;
    camera.fov = Math.max(1, Math.min(150, cameraValue(settings, 'fov', frame, 34)));
    // Auto-fit uses the initial lens. Later lens keys can zoom from that fixed position.
    const vHalfAngle = cameraValue(settings, 'fov', 0, 34) * Math.PI / 360;
    const halfAngle = Math.min(vHalfAngle, Math.atan(Math.tan(vHalfAngle) * aspect));
    const distance = 1.06 * radius / Math.sin(halfAngle);
    const position = new T.Vector3(.66, .45, 1).setLength(distance).add(center).toArray();
    camera.position.fromArray(cameraValue(settings, 'position', frame, position));
    camera.lookAt(...cameraValue(settings, 'target', frame, center.toArray()));
    const cameraDistance = camera.position.distanceTo(center);
    camera.near = Math.max(1e-8, Math.min(radius * .01, cameraDistance * .005));
    camera.far = Math.max(radius * 80, cameraDistance + radius * 40);
    camera.updateProjectionMatrix();

    key.position.set(-2.5, 5, 3.3).multiplyScalar(radius).add(center);
    key.target.position.copy(center);
    key.castShadow = floor.visible = layer.shadow !== false;
    if (floor.visible) {
      const shadow = key.shadow.camera;
      shadow.left = shadow.bottom = -2.8 * radius;
      shadow.right = shadow.top = 2.8 * radius;
      shadow.near = radius * .02;
      shadow.far = radius * 14;
      shadow.updateProjectionMatrix();
      key.shadow.normalBias = radius * .006;
      floor.position.set(center.x, bounds.min.y - radius * .001, center.z);
      floor.scale.setScalar(radius * 18);
    }
  }
  function draw(ctx, source, layer, frame, width, height) {
    const model = instance(source);
    stage ??= createStage();
    const { gl, scene } = stage;
    if (gl.getContext().isContextLost()) throw new Error('WebGL 2 연결이 끊어졌습니다. 다시 시도하세요.');
    const limit = Math.min(gl.capabilities.maxTextureSize, Math.max(ctx.canvas.width, ctx.canvas.height));
    const scale = Math.min(1, limit / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    if (gl.domElement.width !== w || gl.domElement.height !== h) gl.setSize(w, h, false);
    scene.add(model.copy);
    const specs = layer.parts ?? [];
    try {
      if (specs.length) pose(model, specs, frame);
      frameStage(model, layer, frame, width / height);
      gl.render(scene, stage.camera);
      ctx.drawImage(gl.domElement, -width / 2, -height / 2, width, height);
    } finally {
      for (const spec of specs) {
        const part = model.parts.get(spec.name);
        if (part) {
          part.node.position.copy(part.position);
          part.node.scale.copy(part.scale);
          part.node.visible = part.visible;
        }
      }
      scene.remove(model.copy);
    }
  }
  window.CutThree = Object.freeze({ parseGLB, disposeGLB, draw });
})();
