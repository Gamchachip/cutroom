// Scene layers use project-local names. Binary originals and the parsed Three.js scenes
// are shared by content ID, including across aliases and undo/redo snapshots.
(() => {
  'use strict';

  const installed = new Map();
  const aliasPattern = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,63}$/u;
  function check(condition, message) {
    if (!condition) throw new Error(message);
  }
  function checkName(name) {
    check(typeof name === 'string' && name === name.trim() && aliasPattern.test(name),
      '3D 모델 이름은 1~64자의 글자·숫자·공백·마침표·밑줄·하이픈을 사용하세요.');
  }
  function validate(records = []) {
    check(Array.isArray(records), '프로젝트 3D 모델 목록을 확인하세요.');
    const names = new Set(), sizes = new Map();
    for (const record of records) {
      checkName(record?.name);
      check(!names.has(record.name) && /^model-[0-9a-f]{64}$/.test(record.id) &&
        Number.isSafeInteger(record.size) && record.size >= 20 && record.size <= 0xffffffff,
      '3D 모델 이름 중복 또는 GLB 원본 정보 오류입니다.');
      check(!sizes.has(record.id) || sizes.get(record.id) === record.size,
        '같은 GLB 원본의 크기가 일치하지 않습니다.');
      names.add(record.name);
      sizes.set(record.id, record.size);
    }
    return names;
  }
  async function stage(name, blob, expected) {
    checkName(name);
    check(blob instanceof Blob && blob.size >= 20 && blob.size <= 0xffffffff &&
      (!expected || expected.size === blob.size), 'GLB 원본 파일의 크기를 확인하세요.');
    const bytes = await blob.arrayBuffer();
    const header = new DataView(bytes);
    check(header.getUint32(0, true) === 0x46546c67 && header.getUint32(4, true) === 2 &&
      header.getUint32(8, true) === blob.size, 'GLB 2.0 원본 파일을 선택하세요.');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const id = 'model-' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
    check(!expected || expected.id === id, 'GLB 원본 검사값이 다릅니다.');
    const parsed = installed.get(id)?.parsed ?? await CutThree.parseGLB(bytes);
    return { meta: { name, id, size: blob.size }, parsed, blob };
  }
  // A stage may share an already installed scene with the current project.
  function release(staged) {
    if (staged && installed.get(staged.meta.id)?.parsed !== staged.parsed) CutThree.disposeGLB(staged.parsed);
  }
  function install(staged) {
    if (installed.has(staged.meta.id)) release(staged);
    else installed.set(staged.meta.id, staged);
  }
  function prune(keep) {
    const removed = [];
    for (const [id, staged] of installed) {
      if (keep(id)) continue;
      installed.delete(id);
      CutThree.disposeGLB(staged.parsed);
      removed.push(id);
    }
    return removed;
  }
  function resolve(records, name) {
    const id = (records ?? []).find(entry => entry.name === name)?.id;
    const staged = installed.get(id);
    check(staged, '프로젝트 3D 모델을 찾을 수 없습니다 · ' + name);
    return { id, scene: staged.parsed.scene };
  }
  function describe(records = []) {
    return records.map(({ name, id, size }) => {
      const { nodes, bounds } = installed.get(id).parsed;
      return { name, size, nodes: [...nodes], bounds: structuredClone(bounds) };
    });
  }
  function nodeMap(records = [], stages = installed) {
    return new Map(records.map(({ name, id }) => {
      const asset = stages.get(id) ?? installed.get(id);
      return [name, new Set(asset.parsed.nodes)];
    }));
  }
  function importName(fileName, records = []) {
    const base = Array.from(fileName.replace(/\.glb$/i, '').normalize('NFC')
      .replace(/[^\p{L}\p{N}\p{M} ._-]/gu, '-').replace(/^[^\p{L}\p{N}]+/u, '').trim()).slice(0, 64).join('').trim() || 'GLB';
    const taken = new Set(records.map(m => m.name));
    let name = base;
    for (let i = 2; taken.has(name); i++) {
      const suffix = ' ' + i;
      name = Array.from(base).slice(0, 64 - suffix.length).join('').trimEnd() + suffix;
    }
    return name;
  }
  window.CutSceneModels = Object.freeze({
    validate, stage, install, prune, release, resolve, describe, nodeMap, importName,
    original: id => installed.get(id)?.blob,
  });
})();
