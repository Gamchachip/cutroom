// The project stores only aliases and content IDs. Original font bytes use the archive's
// binary payload and IndexedDB, so a large font is not copied into every undo snapshot.
(() => {
  'use strict';
  const faces = new Map();
  const maxFont = 32 * 1024 * 1024, maxTotal = 64 * 1024 * 1024;
  function check(ok, message) {
    if (!ok) throw new Error(message);
  }
  function checkName(name) {
    check(typeof name === 'string' && name === name.trim() &&
      /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._-]{0,63}$/u.test(name),
    '글꼴 이름은 1~64자의 글자·숫자·공백·마침표·밑줄·하이픈을 사용하세요.');
  }
  function validate(records = []) {
    check(Array.isArray(records) && records.length <= 16, '프로젝트 글꼴은 최대 16개입니다.');
    const names = new Set(), sizes = new Map();
    let total = 0;
    for (const record of records) {
      checkName(record?.name);
      check(!names.has(record.name) && /^font-[a-f0-9]{64}$/.test(record.id) &&
        Number.isInteger(record.size) && record.size > 0 && record.size <= maxFont,
      '글꼴 이름 중복 또는 원본 정보 오류입니다 (파일당 최대 32 MiB).');
      names.add(record.name);
      if (!sizes.has(record.id)) total += record.size;
      else check(sizes.get(record.id) === record.size, '같은 글꼴의 원본 크기가 일치하지 않습니다.');
      sizes.set(record.id, record.size);
    }
    check(total <= maxTotal, '프로젝트의 글꼴 원본은 합계 64 MiB까지 지원합니다.');
    return names;
  }
  const family = id => 'CUTROOM-' + id;
  async function stage(name, blob, expected) {
    checkName(name);
    check(blob instanceof Blob && blob.size >= 12 && blob.size <= maxFont &&
      (!expected || blob.size === expected.size), '글꼴 파일 크기를 확인하세요 (최대 32 MiB).');
    const bytes = await blob.arrayBuffer();
    const signature = new DataView(bytes).getUint32(0);
    check([0x774f4632, 0x00010000, 0x4f54544f, 0x74727565].includes(signature),
      'WOFF2, TTF 또는 OTF 글꼴 파일을 선택하세요.');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const id = 'font-' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
    check(!expected || id === expected.id, '프로젝트 글꼴 원본의 검사값이 다릅니다.');
    const face = faces.get(id) ?? new FontFace(family(id), bytes);
    try { await face.load(); }
    catch { throw new Error('브라우저에서 글꼴 원본을 해석할 수 없습니다.'); }
    return { meta: { name, id, size: blob.size }, face, blob };
  }
  function install({meta, face}) {
    if (faces.has(meta.id)) return;
    document.fonts.add(face);
    faces.set(meta.id, face);
  }
  function retain(ids) {
    for (const [id, face] of faces) if (!ids.has(id)) {
      document.fonts.delete(face);
      faces.delete(id);
    }
  }
  function resolve(records, name) {
    const id = records.find(record => record.name === name)?.id;
    check(faces.has(id), '프로젝트 글꼴을 열 수 없습니다 · ' + name);
    return family(id);
  }
  window.CutSceneFonts = Object.freeze({ validate, stage, install, retain, resolve });
})();
