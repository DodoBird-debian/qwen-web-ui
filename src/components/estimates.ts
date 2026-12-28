import { type Profile, GiB } from "../estimates/memory";
import {
  projectBatches,
  routeLabel,
  routeReason,
  type GenerationRoute,
} from "../estimates/batching";
import { $, gibLabel, node } from "../lib/dom";
import type { Input } from "../api/contract";

export function bindEstimatorControls(change: () => void) {
  $("#batch-preview-count").addEventListener("change", change);
}

function memoryBar(
  label: string,
  raw: number,
  safety: number,
  capacity: number,
  kind: "sequential" | "parallel",
) {
  const root = node("div", `vram-comparison ${kind}`);
  root.dataset.kind = kind;
  root.dataset.rawBytes = String(raw);
  root.dataset.safetyBytes = String(safety);
  root.dataset.totalBytes = String(raw + safety);
  const heading = node("div", "vram-bar-heading");
  heading.append(
    node("span", "", label),
    node("strong", "mono", gibLabel(raw + safety)),
  );
  const track = node("div", "vram-track");
  const base = node("span", "vram-base");
  const buffer = node("span", "vram-safety");
  track.setAttribute("role", "img");
  track.setAttribute(
    "aria-label",
    `${label}: ${gibLabel(raw)} plus ${gibLabel(safety)} safety, out of ${gibLabel(capacity)} GPU VRAM`,
  );
  const basePercent = Math.min(100, (raw / capacity) * 100);
  base.style.width = `${basePercent}%`;
  buffer.style.width = `${Math.max(0, Math.min(100 - basePercent, (safety / capacity) * 100))}%`;
  track.append(base, buffer);
  root.append(heading, track);
  if (raw + safety > capacity) {
    root.append(
      node(
        "small",
        "vram-overflow",
        `${gibLabel(raw + safety - capacity)} over capacity`,
      ),
    );
  }
  return root;
}

export function renderEstimates(
  input: Input,
  sizes: { width: number; height: number }[],
  profile: Profile,
  separateJobs = false,
) {
  const batches = projectBatches(input, sizes, profile);
  const previewCount = Number(
    $<HTMLSelectElement>("#batch-preview-count").value,
  );
  const preview = batches[previewCount - 1];
  const current = batches[(separateJobs ? 1 : input.num_images) - 1];
  const memory = preview.memory;
  const container = $("#memory-estimate");

  const actualRoute: GenerationRoute =
    separateJobs && current.route !== "over-capacity"
      ? "separate-jobs"
      : current.route;
  const actualPeak =
    actualRoute === "parallel"
      ? current.memory.safeParallelPeak
      : current.memory.safePeak;

  const capacityBytes = profile.gpuGiB * GiB;
  const actualGiB = actualPeak / GiB;
  const pct = capacityBytes > 0 ? (actualPeak / capacityBytes) * 100 : 0;
  const headroomGiB = profile.gpuGiB - actualGiB;

  const actualPhases =
    actualRoute === "parallel"
      ? current.memory.parallel
      : current.memory.sequential;
  const peakPhase = actualPhases.reduce((a, b) => (b.bytes > a.bytes ? b : a));
  const phaseIndex = actualPhases.indexOf(peakPhase);
  const phaseTensors =
    actualRoute === "parallel"
      ? current.memory.batchTensors
      : current.memory.tensors;

  const weightsBytes = current.memory.placement[phaseIndex];
  const tensorsBytes = phaseTensors[peakPhase.name];
  const safetyBytes = current.memory.safetyBytes;

  // Update the live VRAM tab badge in the MS Office Title Bar
  const vramBadge = document.querySelector("#vram-tab-badge");
  if (vramBadge) {
    vramBadge.textContent = `${actualGiB.toFixed(1)} / ${profile.gpuGiB} GiB`;
  }

  const existing = container.querySelector<HTMLDetailsElement>(".memory-details");
  const detailsOpen = existing
    ? existing.open
    : container.dataset.detailsOpen === "true";

  container.replaceChildren();

  const box = node("div", "vram-meter-box");

  // Top row: 18px bold peak + blue/ink route pill
  const topRow = node("div", "vram-top-row");
  const bigNum = node("div", "vram-big-num");
  bigNum.textContent = `${actualGiB.toFixed(2)} GiB `;
  bigNum.append(
    node(
      "span",
      "",
      `/ ${profile.gpuGiB.toFixed(2)} GiB buffered peak (${pct.toFixed(1)}%)`,
    ),
  );

  const routeBadge = node("div", "vram-route-badge actual-route");
  routeBadge.dataset.route = actualRoute;
  const fitsText =
    headroomGiB >= 0
      ? `Fits (+${headroomGiB.toFixed(2)} GiB)`
      : `Over by ${Math.abs(headroomGiB).toFixed(2)} GiB`;
  routeBadge.textContent = `${routeLabel(actualRoute)} · ${fitsText}`;
  routeBadge.title = routeReason(actualRoute);
  topRow.append(bigNum, routeBadge);
  box.append(topRow);

  // 12px 3-segment bar: Weights (#111) + Worker tensors (#1D4ED8) + Safety (#3B82F6 @ 45%)
  const track = node("div", "vram-bar-track");
  track.setAttribute("role", "img");
  track.setAttribute(
    "aria-label",
    `Peak VRAM ${actualGiB.toFixed(2)} GiB of ${profile.gpuGiB} GiB: ${gibLabel(weightsBytes)} weights, ${gibLabel(tensorsBytes)} worker tensors, ${gibLabel(safetyBytes)} safety`,
  );
  const wPct = Math.min(100, (weightsBytes / capacityBytes) * 100);
  const tPct = Math.min(100 - wPct, (tensorsBytes / capacityBytes) * 100);
  const sPct = Math.max(0, Math.min(100 - wPct - tPct, (safetyBytes / capacityBytes) * 100));

  const segW = node("div", "vram-seg-weights");
  segW.style.width = `${wPct}%`;
  segW.title = `Weights: ${gibLabel(weightsBytes)}`;

  const segT = node("div", "vram-seg-tensors");
  segT.style.width = `${tPct}%`;
  segT.title = `Worker tensors (${peakPhase.name}): ${gibLabel(tensorsBytes)}`;

  const segS = node("div", "vram-seg-safety");
  segS.style.width = `${sPct}%`;
  segS.title = `Extra safety buffer: ${gibLabel(safetyBytes)}`;

  track.append(segW, segT, segS);
  box.append(track);

  // Legend row
  const legend = node("div", "vram-legend");
  const makeLegendItem = (color: string, label: string, opacity = "1") => {
    const span = node("span");
    const dot = node("i", "legend-dot");
    dot.style.background = color;
    dot.style.opacity = opacity;
    span.append(dot, document.createTextNode(label));
    return span;
  };
  const payloadText = document.querySelector("#payload-value")?.textContent || "0.00 / 10 MB";
  legend.append(
    makeLegendItem("#111111", `Weights: ${gibLabel(weightsBytes)}`),
    makeLegendItem("var(--blue-600)", `Tensors (${peakPhase.name}): ${gibLabel(tensorsBytes)}`),
    makeLegendItem("var(--blue-400)", `Safety: +${gibLabel(safetyBytes)}`, "0.5"),
    node("span", "vram-payload-chip", `Payload: ${payloadText}`),
  );
  box.append(legend);

  // Expandable full breakdown (1-4x batch comparison, phase placement, worker tensors, output budget & profile note)
  const details = node("details", "memory-details");
  details.open = detailsOpen;
  container.dataset.detailsOpen = String(detailsOpen);
  details.addEventListener("toggle", () => {
    if (details.isConnected)
      container.dataset.detailsOpen = String(details.open);
  });
  details.append(
    node(
      "summary",
      "",
      `Compare 1–4× batches, phase peaks & output budget (${previewCount}× preview: ${routeLabel(preview.route)})`,
    ),
  );

  const detailsBody = node("div", "memory-details-body");

  // Preview comparison bars
  const barsCol = node("div", "ribbon-col");
  barsCol.append(
    memoryBar(
      "Sequential · 1× at a time",
      memory.peak,
      memory.safetyBytes,
      capacityBytes,
      "sequential",
    ),
    memoryBar(
      `Parallel · ${previewCount}× physical batch`,
      memory.parallelPeak,
      memory.safetyBytes,
      capacityBytes,
      "parallel",
    ),
  );
  detailsBody.append(barsCol);

  // 1-4x batch table
  const comparison = node("table", "batch-comparison");
  comparison.innerHTML =
    "<caption>Buffered physical batch estimates</caption><thead><tr><th>Batch</th><th>Peak</th><th>Route</th></tr></thead>";
  const rows = node("tbody");
  for (const batch of batches) {
    const row = node("tr");
    if (batch.count === previewCount) row.className = "selected";
    row.append(
      node("th", "", `${batch.count}×`),
      node("td", "mono", gibLabel(batch.memory.safeParallelPeak)),
      node("td", "", routeLabel(batch.route)),
    );
    rows.append(row);
  }
  comparison.append(rows);
  detailsBody.append(comparison);

  // Phase placement table
  const phases = node("table", "batch-comparison phase-comparison");
  phases.innerHTML = `<caption>Phase placement + tensors + safety</caption><thead><tr><th>Phase</th><th>Seq</th><th>${previewCount}× par</th></tr></thead>`;
  const phaseRows = node("tbody");
  memory.sequential.forEach((phase, index) => {
    const row = node("tr");
    row.title = `${gibLabel(memory.placement[index])} weights + ${gibLabel(memory.tensors[phase.name])} tensors + ${gibLabel(memory.safetyBytes)} safety`;
    row.append(
      node("th", "", phase.name),
      node("td", "mono", gibLabel(phase.bytes + memory.safetyBytes)),
      node("td", "mono", gibLabel(memory.parallel[index].bytes + memory.safetyBytes)),
    );
    phaseRows.append(row);
  });
  phases.append(phaseRows);
  detailsBody.append(phases);

  // Worker tensor table
  const tensorTable = node("table", "batch-comparison worker-tensors");
  tensorTable.innerHTML =
    "<caption>Worker log tensors (before weights & safety)</caption><thead><tr><th>Phase</th><th>Seq</th><th>Batch</th></tr></thead>";
  const tensorRows = node("tbody");
  for (const phase of memory.sequential) {
    const row = node("tr");
    row.append(
      node("th", "", phase.name),
      node("td", "mono", gibLabel(memory.tensors[phase.name])),
      node("td", "mono", gibLabel(memory.batchTensors[phase.name])),
    );
    tensorRows.append(row);
  }
  tensorTable.append(tensorRows);
  detailsBody.append(tensorTable);

  const metaFooter = node("div", "vram-meta-footer");
  const profileNote = document.querySelector("#gpu-profile-note")?.textContent || "";
  metaFooter.append(
    node("div", "output-warning", `Output · ${current.output.message}`),
    node(
      "div",
      "",
      `KV ${gibLabel(memory.kv)} / ${gibLabel(memory.parallelKv)} (${previewCount}×) · Ref tokens ${memory.imageTokens.toLocaleString()} · target ${memory.target.toLocaleString()} · ${profile.offload} offload.${profileNote ? ` ${profileNote}` : ""}`,
    ),
  );
  detailsBody.append(metaFooter);
  details.append(detailsBody);
  box.append(details);

  container.append(box);
  $("#output-budget").textContent = `Output · ${current.output.message}`;
}
