// Event templates: an event's plan (formats, groups, heat order, seeders,
// cutlines and node layout) without its pilots or results, so a club can
// reuse a format. Saved to the gate's SD card (/api/event-templates) or to a
// file. Used by the Node Editor (event-graph.js).

export const TEMPLATE_VERSION = 1;

const NODE_KEY = /^(group|format|block|seeder|cutline)-(\d+)(.*)$/;
const clone = value => JSON.parse(JSON.stringify(value));
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);
const isId = value => Number.isSafeInteger(value) && value > 0;
const isIdList = value => Array.isArray(value) && value.every(isId);

// The gate stores templates under their name, so names stay file-safe.
export function templateNameError(name) {
  const value = String(name ?? "");
  if (!value.trim()) return "Give the template a name.";
  if (value.length > 40) return "Use at most 40 characters.";
  if (value !== value.trim()) return "Remove the spaces at the start or end.";
  if (!/^[A-Za-z0-9 _-]+$/.test(value)) return "Use only letters, numbers, spaces, - and _.";
  return "";
}

export function makeTemplate(event, name) {
  const e = clone(event);
  return {
    fpvgateTemplate: TEMPLATE_VERSION,
    name,
    saved: new Date().toISOString(),
    groupSize: e.groupSize,
    band: e.band,
    seed: e.seed,
    formats: e.formats || [],
    // Pilots belong to the event, not the plan; seeders refill the groups.
    groups: (e.groups || []).map(g => ({ ...g, pilotIds: [], overrides: {} })),
    schedule: { blocks: e.schedule?.blocks || [] },
    graphFlow: e.graphFlow || null,
    graphLayout: e.graphLayout || {},
  };
}

// Throws with a message for the director if the file is not a template.
export function readTemplate(data) {
  if (!data || typeof data !== "object") throw new Error("not a JSON object");
  if (data.fpvgateEvent && Array.isArray(data.pilots)) throw new Error("this is a whole event; use Import event instead");
  if (data.fpvgateTemplate !== TEMPLATE_VERSION) throw new Error("not an FPVGate event template");
  if (!Array.isArray(data.formats) || !Array.isArray(data.groups) || !Array.isArray(data.schedule?.blocks))
    throw new Error("the template is missing its formats, groups or heat order");
  const { formats, groups, schedule, graphFlow, graphLayout } = data;
  if (!formats.length || !formats.every(f => isObject(f) && isId(f.id) && typeof f.name === "string") ||
      !groups.every(g => isObject(g) && isId(g.id) && isId(g.formatId) && typeof g.name === "string") ||
      !schedule.blocks.every(b => isObject(b) && isId(b.id) && isIdList(b.groupIds))) {
    throw new Error("the template has invalid formats, groups or heat order");
  }
  if (graphFlow != null && (!isObject(graphFlow) ||
      (graphFlow.seeders != null && (!Array.isArray(graphFlow.seeders) ||
        !graphFlow.seeders.every(s => isObject(s) && isId(s.id) && isIdList(s.targetGroupIds)))) ||
      (graphFlow.cutlines != null && (!Array.isArray(graphFlow.cutlines) ||
        !graphFlow.cutlines.every(c => isObject(c) && isId(c.id) && isIdList(c.advanceGroupIds) && isIdList(c.dropGroupIds)))) ||
      (graphFlow.stages != null && (!isObject(graphFlow.stages) ||
        !Object.entries(graphFlow.stages).every(([id, meta]) => isId(Number(id)) && isObject(meta)))))) {
    throw new Error("the template has invalid flow nodes");
  }
  if (graphLayout != null && (!isObject(graphLayout) ||
      !Object.values(graphLayout).every(p => isObject(p) && Number.isFinite(p.x) && Number.isFinite(p.y)))) {
    throw new Error("the template has invalid node positions");
  }
  return data;
}

// Put a template's plan into an event. Template IDs are renumbered from the
// event's nextId so they can never collide with its pilots. Returns the
// seeders that start from the roster, for the caller to run.
export function applyTemplateTo(event, template) {
  const t = readTemplate(clone(template));
  const ids = new Map();
  let next = Math.max(1, Number(event.nextId) || 1);
  const id = old => {
    if (old == null) return old;
    if (!ids.has(old)) ids.set(old, next++);
    return ids.get(old);
  };
  const key = value => {
    const m = NODE_KEY.exec(String(value ?? ""));
    return m ? `${m[1]}-${id(Number(m[2]))}${m[3]}` : value;
  };
  // Number in a fixed order so a re-applied template gives the same layout.
  const formats = t.formats.map(f => ({ ...f, id: id(f.id) }));
  const groups = t.groups.map(g => ({ ...g, id: id(g.id), formatId: id(g.formatId), pilotIds: [], overrides: {} }));
  const blocks = t.schedule.blocks.map(b => ({ ...b, id: id(b.id), groupIds: (b.groupIds || []).map(id) }));
  let flow = null;
  if (t.graphFlow) {
    flow = {
      seeders: (t.graphFlow.seeders || []).map(s => ({ ...s, id: id(s.id), source: key(s.source), targetGroupIds: (s.targetGroupIds || []).map(id) })),
      cutlines: (t.graphFlow.cutlines || []).map(c => ({ ...c, id: id(c.id), source: key(c.source),
        advanceGroupIds: (c.advanceGroupIds || []).map(id), dropGroupIds: (c.dropGroupIds || []).map(id) })),
      stages: Object.fromEntries(Object.entries(t.graphFlow.stages || {}).map(([blockId, meta]) => [String(id(Number(blockId))), meta])),
    };
  }
  const layout = Object.fromEntries(Object.entries(t.graphLayout || {}).map(([k, v]) => [key(k), v]));

  event.formats = formats;
  event.groups = groups;
  event.schedule = { ...event.schedule, blocks };
  event.graphFlow = flow;
  event.graphLayout = layout;
  if (Number.isInteger(t.groupSize) && t.groupSize >= 2 && t.groupSize <= 8) event.groupSize = t.groupSize;
  if (["A", "B", "E", "F", "R", "L"].includes(t.band)) event.band = t.band;
  if (["roster", "best", "best3", "random", "elo"].includes(t.seed)) event.seed = t.seed;
  event.nextId = next;
  return (flow?.seeders || []).filter(s => (s.source || "roster") === "roster");
}
