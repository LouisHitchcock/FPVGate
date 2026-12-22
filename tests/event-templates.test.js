const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../data/event-templates.js'), 'utf8');
const lib = {};
vm.runInNewContext(`${source.replace(/^export /gm, '')}
  lib.makeTemplate = makeTemplate; lib.readTemplate = readTemplate;
  lib.applyTemplateTo = applyTemplateTo; lib.templateNameError = templateNameError;
  lib.simplePlan = simplePlan; lib.BUILTIN_PRESETS = BUILTIN_PRESETS;`, { lib, Date, JSON, Map, Object, Number, String, Array, Math });

// A club event: qualifying rotation feeding a cutline into a final.
function clubEvent() {
  return {
    name: 'Club night', nextId: 20, groupSize: 4,
    pilots: [{ id: 1, name: 'Ann' }, { id: 2, name: 'Bea' }],
    formats: [{ id: 3, name: 'Qual' }, { id: 4, name: 'Final' }],
    groups: [
      { id: 5, name: 'Qual A', formatId: 3, pilotIds: [1, 2], overrides: { 1: 5658 } },
      { id: 6, name: 'Final', formatId: 4, pilotIds: [], overrides: {} },
    ],
    schedule: { pos: 2, auto: true, blocks: [{ id: 7, kind: 'rotate', times: 3, groupIds: [5] }, { id: 8, kind: 'each', times: 1, groupIds: [6] }] },
    graphFlow: {
      seeders: [{ id: 9, source: 'roster', targetGroupIds: [5] }],
      cutlines: [{ id: 10, source: 'block-7', advanceGroupIds: [6], dropGroupIds: [] }],
      stages: { 7: { type: 'qualifying' }, 8: { type: 'chase_the_ace' } },
    },
    graphLayout: { roster: { x: 0, y: 0 }, 'group-5': { x: 260, y: 0 }, 'cutline-10': { x: 600, y: 40 } },
    races: [{ id: 11, groupId: 5, results: [] }],
    active: { groupId: 5, step: 0 },
  };
}

test('a template keeps the plan and leaves out pilots, results and the loaded heat', () => {
  const t = lib.makeTemplate(clubEvent(), 'Club night');
  expect(t.fpvgateTemplate).toBe(1);
  expect(t).not.toHaveProperty('pilots');
  expect(t).not.toHaveProperty('races');
  expect(t).not.toHaveProperty('active');
  expect(t.groups.map(g => g.pilotIds)).toEqual([[], []]);
  expect(t.groups[0].overrides).toEqual({});
  expect(t.schedule).toEqual({ blocks: clubEvent().schedule.blocks });
});

test('applying renumbers every ID above the event nextId and keeps references consistent', () => {
  const template = lib.makeTemplate(clubEvent(), 'Club night');
  // The target event's pilots use the same IDs as the template's groups.
  const target = { nextId: 100, pilots: [{ id: 5, name: 'Cal' }, { id: 7, name: 'Dee' }], schedule: { pos: 0, auto: false, blocks: [] }, races: [], groups: [], formats: [] };
  const seeders = lib.applyTemplateTo(target, template);

  const ids = [...target.formats, ...target.groups, ...target.schedule.blocks, ...target.graphFlow.seeders, ...target.graphFlow.cutlines].map(x => x.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(Math.min(...ids)).toBeGreaterThanOrEqual(100);
  expect(target.nextId).toBe(Math.max(...ids) + 1);
  expect(target.pilots).toEqual([{ id: 5, name: 'Cal' }, { id: 7, name: 'Dee' }]);
  expect(target.schedule.pos).toBe(0);

  const [qual, final] = target.formats, [groupA, groupFinal] = target.groups, [rotation, ace] = target.schedule.blocks;
  expect(groupA.formatId).toBe(qual.id);
  expect(groupFinal.formatId).toBe(final.id);
  expect(rotation.groupIds).toEqual([groupA.id]);
  expect(ace.groupIds).toEqual([groupFinal.id]);
  const [seeder] = target.graphFlow.seeders, [cut] = target.graphFlow.cutlines;
  expect(seeder.targetGroupIds).toEqual([groupA.id]);
  expect(cut.source).toBe(`block-${rotation.id}`);
  expect(cut.advanceGroupIds).toEqual([groupFinal.id]);
  expect(Object.keys(target.graphFlow.stages).sort()).toEqual([String(rotation.id), String(ace.id)].sort());
  expect(target.graphFlow.stages[rotation.id]).toEqual({ type: 'qualifying' });
  expect(Object.keys(target.graphLayout).sort()).toEqual(['roster', `group-${groupA.id}`, `cutline-${cut.id}`].sort());
  expect(seeders).toEqual([seeder]);
});

test('a template survives a file round trip', () => {
  const file = JSON.parse(JSON.stringify(lib.makeTemplate(clubEvent(), 'Club night')));
  const target = { nextId: 1, pilots: [], schedule: { blocks: [] }, races: [] };
  lib.applyTemplateTo(target, lib.readTemplate(file));
  expect(target.groups.map(g => g.name)).toEqual(['Qual A', 'Final']);
  expect(target.groupSize).toBe(4);
});

test('a whole event or another file is refused as a template', () => {
  expect(() => lib.readTemplate({ fpvgateEvent: 1, pilots: [] })).toThrow(/Import event/);
  expect(() => lib.readTemplate({ hello: 1 })).toThrow(/not an FPVGate event template/);
  expect(() => lib.readTemplate({ fpvgateTemplate: 1, formats: [] })).toThrow(/missing/);
});

test('template names match what the gate accepts', () => {
  expect(lib.templateNameError('Club night 2')).toBe('');
  expect(lib.templateNameError('qual_finals-v2')).toBe('');
  expect(lib.templateNameError('')).toMatch(/name/);
  expect(lib.templateNameError(' padded')).toMatch(/spaces/);
  expect(lib.templateNameError('a/b')).toMatch(/letters/);
  expect(lib.templateNameError('x'.repeat(41))).toMatch(/40/);
});

test('malformed graph nodes are rejected before changing the event', () => {
  const template = lib.makeTemplate(clubEvent(), 'Club night');
  template.graphFlow.seeders = [null];
  const target = clubEvent();
  expect(() => lib.applyTemplateTo(target, template)).toThrow(/invalid flow nodes/);
  expect(target).toEqual(clubEvent());
});

test('a template without flow nodes clears the previous flow', () => {
  const template = lib.makeTemplate(clubEvent(), 'Club night');
  template.graphFlow = null;
  const target = clubEvent();
  lib.applyTemplateTo(target, template);
  expect(target.graphFlow).toBeNull();
});

test('race workflow travels with a template and a bracket has no club rounds', () => {
  const event = clubEvent(); event.schedule.requireReview = true; event.schedule.autoChannels = false;
  const t = lib.makeTemplate(event, 'Club night');
  expect(t.workflow).toEqual({ auto: true, requireReview: true, autoChannels: false });
  expect(t.club).toBeNull();
  const target = { nextId: 1, pilots: [], schedule: { blocks: [], auto: false }, races: [] };
  lib.applyTemplateTo(target, JSON.parse(JSON.stringify(t)));
  expect(target.schedule).toMatchObject({ auto: true, requireReview: true, autoChannels: false });
});

test('a single rotation over every group is a simple plan', () => {
  const groups = [{ id: 1 }, { id: 2 }];
  expect(lib.simplePlan({ groups, schedule: { blocks: [{ kind: 'rotate', groupIds: [1, 2], times: 4 }] } })).toEqual({ rounds: 4, kind: 'rotate' });
  expect(lib.simplePlan({ groups, schedule: { blocks: [{ kind: 'each', groupIds: [1], times: 2 }] } })).toBeNull();
  expect(lib.simplePlan({ groups, schedule: { blocks: [] } })).toBeNull();
});

test('built-in presets are valid templates and bad workflow or rounds are refused', () => {
  for (const preset of lib.BUILTIN_PRESETS) expect(() => lib.readTemplate(JSON.parse(JSON.stringify(preset)))).not.toThrow();
  const t = lib.makeTemplate(clubEvent(), 'x');
  expect(() => lib.readTemplate({ ...t, workflow: { auto: 'yes' } })).toThrow(/workflow/);
  expect(() => lib.readTemplate({ ...t, club: { rounds: 0, kind: 'rotate' } })).toThrow(/rounds/);
});
