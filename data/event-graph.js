// A linear graph of the heat-order blocks the gate already understands.
const MAX_NODES = 32;
const MAX_HEATS = 240;
const PREVIEW_HEATS = 12;
const esc = value => String(value ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const kindLabel = kind => kind === "rotate" ? "Rotate groups" : "Repeat groups";

export function openHeatGraph({ groups, blocks, sequence, locked, apply }) {
  const names = new Map(groups.map(g => [g.id, g.name]));
  const groupName = id => names.has(id) ? names.get(id) : "Missing group";
  const draft = blocks.slice(0, MAX_NODES).map(b => ({ ...b, groupIds: b.groupIds.slice() }));
  const original = JSON.stringify(draft);
  let selected = 0;
  let message = "";

  const trigger = document.activeElement;
  const dialog = document.createElement("dialog");
  dialog.className = "ev-graph";
  dialog.setAttribute("aria-labelledby", "evGraphTitle");
  dialog.innerHTML = `
    <div class="ev-graph-head">
      <h2 id="evGraphTitle">Heat order</h2>
      <button type="button" class="c5p-btn" data-graph="close" autofocus>Close</button>
    </div>
    <div class="ev-graph-body">
      <ol class="ev-graph-track" aria-label="Heat order nodes"></ol>
      <section class="ev-graph-inspector" aria-label="Selected node"></section>
      <p class="ev-graph-preview" aria-live="polite"></p>
    </div>
    <div class="ev-graph-footer">
      <p class="ev-graph-status" role="status"></p>
      <button type="button" class="calib-wizard-btn" data-graph="apply">Apply heat order</button>
    </div>`;
  const find = selector => dialog.querySelector(selector);
  const track = find(".ev-graph-track");
  const inspector = find(".ev-graph-inspector");
  const preview = find(".ev-graph-preview");
  const status = find(".ev-graph-status");
  const applyButton = find('[data-graph="apply"]');
  const button = (action, label, disabled = false) => `<button type="button" class="c5p-btn" data-graph="${action}"${disabled ? " disabled" : ""}>${label}</button>`;
  const readOnly = locked || (blocks.length > MAX_NODES ? `This order exceeds the prototype’s ${MAX_NODES}-node limit. The existing editor can open the complete order.` : "");

  function inspect(node) {
    if (!node) return "<p>Add a node to schedule a group or a rotation.</p>";
    if (readOnly) return `<h3>${kindLabel(node.kind)}</h3><p>${esc(node.groupIds.map(groupName).join(", "))} × ${esc(node.times)}</p>`;
    const options = groups.filter(g => !node.groupIds.includes(g.id))
      .map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("");
    return `
      <div class="ev-graph-controls">
        <label>Run groups<select class="c5p-mini" data-graph="kind"><option value="each"${node.kind === "each" ? " selected" : ""}>One group at a time</option>
          <option value="rotate"${node.kind === "rotate" ? " selected" : ""}>Rotate in order</option></select></label>
        <label>Repeats<input class="c5p-mini" type="number" data-graph="times" min="1" max="50" step="1" value="${esc(node.times)}"></label>
        ${button("earlier", "Move earlier", selected === 0)}
        ${button("later", "Move later", selected === draft.length - 1)}
        ${button("remove", "Remove node")}
      </div>
      <ol class="ev-graph-groups" aria-label="Group order">${node.groupIds.map((id, i) => `<li>${esc(groupName(id))}
        <button type="button" class="c5p-btn c5p-small" data-graph="remove-group" data-index="${i}" aria-label="Remove ${esc(groupName(id))} from this node">×</button></li>`).join("")}</ol>
      ${options ? `<label>Add group<select class="c5p-mini" data-graph="group"><option value="">Choose a group</option>${options}</select></label>` : ""}`;
  }

  function render(focus = "", refreshInspector = true) {
    track.innerHTML = `<li class="ev-graph-endpoint">Start</li>${draft.map((node, i) => {
      const summary = node.groupIds.slice(0, 3).map(groupName).join(", ") || "Choose groups";
      const more = node.groupIds.length > 3 ? ` +${node.groupIds.length - 3}` : "";
      const times = Number.isFinite(node.times) ? `×${node.times}` : "—";
      return `<li><button type="button" class="ev-graph-node" data-graph="select" data-index="${i}" aria-pressed="${i === selected}">
        <strong>${kindLabel(node.kind)} <span>${times}</span></strong><span>${esc(summary + more)}</span></button></li>`;
    }).join("")}<li class="ev-graph-endpoint">Finish</li>`;
    const chosenNode = track.querySelector('[aria-pressed="true"]');
    if (chosenNode) {
      const item = chosenNode.parentElement;
      const left = item.offsetLeft, right = left + item.offsetWidth;
      track.scrollLeft = Math.max(right - track.clientWidth + 12, Math.min(left - 12, track.scrollLeft));
    }
    const cannotAdd = readOnly || draft.length >= MAX_NODES || !groups.length;
    if (refreshInspector) inspector.innerHTML = inspect(draft[selected]) + (readOnly ? "" : `<div class="ev-graph-controls ev-graph-add">
      ${button("add-each", "Add repeat node", cannotAdd)}
      ${button("add-rotate", "Add rotation node", cannotAdd)}
    </div>`);
    const validTimes = draft.every(node => Number.isInteger(node.times) && node.times >= 1 && node.times <= 50);
    const heatCount = draft.reduce((count, node) => count + node.groupIds.filter(id => names.has(id)).length * node.times, 0);
    const invalid = draft.some(node => !node.groupIds.length || node.groupIds.some(id => !names.has(id)));
    const dirty = JSON.stringify(draft) !== original;
    let reason = readOnly;
    if (!reason) {
      if (!validTimes) reason = "Set each repeat count between 1 and 50.";
      else if (heatCount > MAX_HEATS) reason = `Use up to ${MAX_HEATS} heats in the prototype.`;
      else if (invalid) reason = "Every node needs at least one existing group.";
    }
    const sample = validTimes && heatCount <= MAX_HEATS ? sequence(draft).slice(0, PREVIEW_HEATS) : [];
    preview.textContent = validTimes ? `${heatCount} heat${heatCount === 1 ? "" : "s"}${sample.length ? " · " + sample.map(groupName).join(" → ") : ""}${sample.length && heatCount > sample.length ? " → …" : ""}` : "";
    if (blocks.length > MAX_NODES) preview.textContent = "Showing the first " + MAX_NODES + " nodes.";
    status.textContent = message || reason;
    applyButton.disabled = !dirty || !!reason;
    if (focus) {
      const chosen = find(focus);
      (chosen && !chosen.disabled ? chosen : find('[aria-pressed="true"]') || find('[data-graph="close"]')).focus();
    }
  }

  dialog.addEventListener("input", event => {
    if (readOnly || event.target.dataset.graph !== "times") return;
    draft[selected].times = event.target.valueAsNumber;
    message = "";
    render("", false);
  });
  dialog.addEventListener("change", event => {
    if (readOnly) return;
    const field = event.target.dataset.graph;
    const node = draft[selected];
    if (field === "kind") node.kind = event.target.value;
    else if (field === "group" && event.target.value) {
      const group = groups.find(g => String(g.id) === event.target.value);
      if (group) node.groupIds.push(group.id);
    }
    else return;
    message = "";
    render(field === "group" ? '[data-graph="group"]' : "", field === "group");
  });
  dialog.addEventListener("click", event => {
    const target = event.target.closest("button[data-graph]");
    if (!target || target.disabled) return;
    const action = target.dataset.graph;
    if (action === "close") { dialog.close(); return; }
    if (action === "select") {
      selected = Number(target.dataset.index);
    } else if (!readOnly) {
      message = "";
      if (action === "apply") {
        message = apply(draft);
        if (!message) { dialog.close(); return; }
      } else if (action === "add-each" || action === "add-rotate") {
        draft.push({ kind: action === "add-rotate" ? "rotate" : "each", groupIds: [], times: 1 });
        selected = draft.length - 1;
      } else if (action === "remove") {
        draft.splice(selected, 1);
        selected = Math.max(0, Math.min(selected, draft.length - 1));
      } else if (action === "remove-group") {
        draft[selected].groupIds.splice(Number(target.dataset.index), 1);
      } else if (action === "earlier" || action === "later") {
        const next = selected + (action === "earlier" ? -1 : 1);
        [draft[selected], draft[next]] = [draft[next], draft[selected]];
        selected = next;
      }
    }
    render(action.startsWith("add-") || action === "remove-group" ? '[data-graph="group"]' : '[aria-pressed="true"]');
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (trigger?.isConnected) trigger.focus();
    else document.getElementById("eventPanel")?.querySelector('[data-act="edit-order"]')?.focus();
  }, { once: true });
  render();
  document.body.appendChild(dialog);
  dialog.showModal();
}
