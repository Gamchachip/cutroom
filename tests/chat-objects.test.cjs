const { test } = require('node:test');
const assert = require('node:assert/strict');
global.window = global;
require('../scene-model.js');
require('../scene-templates.js');
require('../chat-timeline.js');
require('../renderer.js');

test('chat resolves an independently timed object inside a group without modifying the plan', () => {
  const object = {
    id: 'book',
    type: 'object',
    assetId: 'M2',
    motion: 'drop',
    in: 4,
    x: 0.6,
    y: 0.7,
    travel: 0.4,
    duration: 7,
    rebound: 0.03,
  };
  const spec = {
    source: 'M1',
    sourceSeconds: 0,
    frames: 30,
    layout: 'clean',
    title: '',
    accent: '#123456',
    distortion: 'none',
    distortionFrames: 0,
    volume: 1,
    panelSources: [],
    layers: [{ id: 'props', type: 'group', layers: [object] }],
  };
  const brief = {
    media: [
      { alias: 'M1', id: 'stage', duration: 5 },
      { alias: 'M2', id: 'sprite', duration: 5 },
    ],
  };
  const result = CutChatTimeline.plan(
    { audio: [] },
    brief,
    { action: 'cut', message: '', observations: [], shots: [spec] },
    '',
  );
  const prop = result.effects[0].scene.layers[0].layers[0];
  assert.equal(prop.assetId, 'sprite');
  assert.equal(prop.in, 4);
  assert.ok(Math.abs(CutScene.value(prop, 'y', 0) - 0.3) < 1e-8);
  assert.equal(CutScene.value(prop, 'y', 7), 0.7);
  assert.ok(prop.keys.y.some((k, i) => i > 0 && k.v < 0.7));
  assert.equal(object.type, 'object');
  assert.equal(object.assetId, 'M2');
});

test('unfold holds the chosen pivot and refuses a settling key beyond the layer', () => {
  const item = {
    id: 'desk',
    type: 'object',
    assetId: 'M2',
    motion: 'unfold',
    in: 3,
    duration: 8,
    pivotY: 0.8,
  };
  const layer = CutSceneTemplates.placeObject(item, 20);
  assert.equal(layer.pivotY, 0.8);
  assert.ok(layer.scaleY < 0.2);
  assert.equal(CutScene.value(layer, 'scaleY', 8), 1);
  assert.throws(() => CutSceneTemplates.placeObject(item, 10));
});

test('frame at a rounded cut boundary begins the next clip and its scene together', async () => {
  const boundary = 0.1 + 0.2;
  const clips = [
    { assetId: 'first', duration: boundary },
    { assetId: 'second', duration: 0.7 },
  ];
  const scenes = [];
  global.CutSceneRender = { prepare: async (e) => scenes.push(e.id), draw() {} };
  const ctx = new Proxy({}, { get: () => () => {} });
  const canvas = { width: 32, height: 18, getContext: () => ctx };
  const read = [];
  const assets = new Map(clips.map((c) => [c.assetId, { id: c.assetId, duration: 5 }]));
  await StudioRender.draw(
    canvas,
    {
      clips,
      effects: [
        { type: 'scene', id: 'old', start: 0, end: boundary },
        { type: 'scene', id: 'new', start: boundary, end: 1 },
      ],
    },
    9 / 30,
    assets,
    (a) => {
      read.push(a.id);
      return { width: 32, height: 18 };
    },
  );
  assert.deepEqual(read, ['second']);
  assert.deepEqual(scenes, ['new']);
});
