// Event templates: an event's plan (formats, groups, heat order, seeders,
// cutlines, node layout and race workflow) without its pilots or results, so
// a club can reuse a format. Saved to the gate's SD card
// (/api/event-templates) or to a file. Used by the Node Editor
// (event-graph.js) and, as "event presets", by the Guided and Club pages
// (event-director-ui.js).

export const TEMPLATE_VERSION = 1;

const NODE_KEY = /^(group|format|block|seeder|cutline)-(\d+)(.*)$/;
const clone = value => JSON.parse(JSON.stringify(value));
const isObject = value => !!value && typeof value === "object" && !Array.isArray(value);
const isId = value => Number.isSafeInteger(value) && value > 0;
const isIdList = value => Array.isArray(value) && value.every(isId);
const WORKFLOW_KEYS = ["requireReview", "auto", "autoChannels"];
const ORDER_KINDS = ["rotate", "each"];

// A plan the Guided and Club pages can rebuild for any roster size: one
// rotate or repeat block over every group, and no bracket nodes. Returns
// { rounds, kind } or null for plans that only the Node Editor can rebuild.
export function simplePlan(event) {
  const blocks = event?.schedule?.blocks || [], groups = event?.groups || [];
  const flow = event?.graphFlow;
  if (flow && ((flow.cutlines || []).length || Object.values(flow.stages || {}).some(s => s && s.type && !ORDER_KINDS.includes(s.type)))) return null;
  if (!blocks.length) return null;
  if (blocks.length === 1 && ORDER_KINDS.includes(blocks[0].kind)) {
    const ids = new Set(blocks[0].groupIds || []);
    if (groups.every(g => ids.has(g.id))) return { rounds: Math.max(1, Math.min(50, blocks[0].times || 1)), kind: blocks[0].kind };
  }
  return null;
}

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
    workflow: Object.fromEntries(WORKFLOW_KEYS.filter(k => typeof e.schedule?.[k] === "boolean").map(k => [k, e.schedule[k]])),
    // Lets the Guided and Club pages regroup a different roster size.
    club: simplePlan(e),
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
  if (data.workflow != null && (!isObject(data.workflow) || !Object.values(data.workflow).every(v => typeof v === "boolean")))
    throw new Error("the template has invalid race workflow settings");
  if (data.club != null && (!isObject(data.club) || !ORDER_KINDS.includes(data.club.kind) ||
      !Number.isInteger(data.club.rounds) || data.club.rounds < 1 || data.club.rounds > 50))
    throw new Error("the template has invalid group rounds");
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
  for (const k of WORKFLOW_KEYS) if (typeof t.workflow?.[k] === "boolean") event.schedule[k] = t.workflow[k];
  event.graphFlow = flow;
  event.graphLayout = layout;
  if (Number.isInteger(t.groupSize) && t.groupSize >= 2 && t.groupSize <= 8) event.groupSize = t.groupSize;
  if (["A", "B", "E", "F", "R", "L"].includes(t.band)) event.band = t.band;
  if (["roster", "best", "best3", "random", "elo"].includes(t.seed)) event.seed = t.seed;
  event.nextId = next;
  return (flow?.seeders || []).filter(s => (s.source || "roster") === "roster");
}

// Built-in presets for the Guided and Club pages. Each one regroups the
// roster by groupSize and repeats the groups `club.rounds` times.
const preset = (name, summary, art, format, club, extra = {}) => ({
  fpvgateTemplate: TEMPLATE_VERSION, name, summary, art, builtin: true,
  groupSize: 4, seed: "roster", formats: [{ id: 1, minLapS: 3, countdown: 0, finishGraceS: 30, ...format }],
  groups: [], schedule: { blocks: [] }, graphFlow: null, graphLayout: {}, club, ...extra,
});

export const BUILTIN_PRESETS = [
  preset("Club race night", "Groups of 4 race to 3 laps. Every group flies 4 rounds in turn.", "rotate",
    { name: "3 laps", maxLaps: 3, timeLimitS: 0, win: "first_to" }, { rounds: 4, kind: "rotate" }),
  preset("Timed practice", "2 minute heats, ranked by fastest lap. Groups of 4 take turns for 3 rounds.", "timer",
    { name: "Practice 2m", maxLaps: 0, timeLimitS: 120, win: "fastest_lap", countdown: 0 }, { rounds: 3, kind: "rotate" }),
  preset("Qualifying", "2 minute heats, ranked by best 3 consecutive laps. Ideal for seeding a final.", "podium",
    { name: "Qualifier 2m", maxLaps: 0, timeLimitS: 120, win: "fastest_consecutive", countdown: 0 }, { rounds: 3, kind: "rotate" }),
  preset("Most laps endurance", "3 minute heats. Most laps wins, ties go to the fastest total. 2 rounds.", "laps",
    { name: "Endurance 3m", maxLaps: 0, timeLimitS: 180, win: "most_laps" }, { rounds: 2, kind: "rotate" }),
  preset("Back-to-back heats", "Each group flies 3 heats in a row before the next group takes over. Fewer pilot swaps.", "repeat",
    { name: "3 laps", maxLaps: 3, timeLimitS: 0, win: "first_to" }, { rounds: 3, kind: "each" }),
];
