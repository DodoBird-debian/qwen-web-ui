import { ASPECTS } from "../api/contract";

const QUICK_SIZES: [string, string][] = [
  ["1024x1024", "1024 × 1024 · 1K (1:1)"],
  ["512x512", "512 × 512 · Draft"],
];

export function layout(): string {
  const aspectOptions = [
    `<optgroup label="Quick sizes">${QUICK_SIZES.map(
      ([value, label]) =>
        `<option value="${value}"${value === "1024x1024" ? " selected" : ""}>${label}</option>`,
    ).join("")}</optgroup>`,
    `<optgroup label="2K native ratios">${Object.entries(ASPECTS)
      .map(
        ([ratio, [w, h]]) =>
          `<option value="${ratio}">${w} × ${h} · ${ratio}</option>`,
      )
      .join("")}</optgroup>`,
    `<option value="custom">Custom dimensions</option>`,
  ].join("");

  return `
  <a class="skip-link" href="#prompt">Skip to workspace</a>
  <div class="app-shell">
    <!-- ============================================================
         BAND 1: TOP TITLE BAR & MS OFFICE 6-TAB RIBBON DECK
         ============================================================ -->
    <header class="top-chrome">
      <div class="title-bar">
        <div class="brand-group">
          <a class="brand" href="/" aria-label="Qwen Image Studio home">
            <span class="brand-mark">Q</span>
            <span class="brand-name">Qwen / Image Studio</span>
            <span class="brand-ver">2.1</span>
          </a>

          <nav class="office-tabs" role="tablist" aria-label="Studio Ribbon Tabs">
            <button type="button" class="office-tab active" data-tab="generation" role="tab" aria-selected="true" aria-controls="panel-generation">
              Image Generation
            </button>
            <button type="button" class="office-tab" data-tab="edit" role="tab" aria-selected="false" aria-controls="panel-edit">
              Edit &amp; Mask
            </button>
            <button type="button" class="office-tab" data-tab="grid" role="tab" aria-selected="false" aria-controls="panel-grid">
              Compare Grid
            </button>
            <button type="button" class="office-tab" data-tab="vram" role="tab" aria-selected="false" aria-controls="panel-vram">
              Size &amp; VRAM <span id="vram-tab-badge" class="tab-badge">— / 48 GiB</span>
            </button>
            <button type="button" class="office-tab" data-tab="projects" role="tab" aria-selected="false" aria-controls="panel-projects">
              Projects <span id="projects-tab-badge" class="tab-badge">0</span>
            </button>
            <button type="button" class="office-tab" data-tab="technicals" role="tab" aria-selected="false" aria-controls="panel-technicals">
              Technicals
            </button>
          </nav>
        </div>

        <div class="status-group">
          <div class="status-pill" id="workspace-status-pill">
            <span class="dot-live"></span>
            <span id="workspace-status-label">Independent workspace</span>
          </div>
          <button type="button" id="connection-open" class="model-pill" title="Active RunPod Endpoint">
            <span id="connection-dot" class="status-dot"></span>
            <span id="connection-model-name">Qwen-Image 2.1</span>
            <span class="model-sep">·</span>
            <span id="connection-label">Connect RunPod</span>
          </button>
        </div>
      </div>

      <div class="ribbon-deck">
        <!-- TAB 1: IMAGE GENERATION -->
        <div class="ribbon-panel active" id="panel-generation" role="tabpanel">
          <!-- MODE -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="seg-group modes" role="group" aria-label="Generation mode">
                  <button type="button" data-mode="generate" class="seg-btn mode active" aria-pressed="true">Create <span class="kbd">Alt+1</span></button>
                  <button type="button" id="intent-edit" class="seg-btn mode" aria-pressed="false">Edit</button>
                </div>
                <div class="ribbon-row">
                  <div class="dropdown-wrap" id="edit-mode-dropdown">
                    <button type="button" id="edit-mode-trigger" class="btn btn-sm dropdown-trigger" aria-haspopup="menu" aria-expanded="false">
                      <span id="edit-mode-label">Edit mode: Whole image</span> <span class="kbd" id="edit-mode-kbd">Alt+2</span> ▾
                    </button>
                    <div class="dropdown-menu" role="menu">
                      <button type="button" data-mode="edit" class="dropdown-item mode" role="menuitem"><span>Whole image</span><span class="kbd">Alt+2</span></button>
                      <button type="button" data-mode="inpaint" class="dropdown-item mode" role="menuitem"><span>Paint an area (Inpaint)</span><span class="kbd">Alt+3</span></button>
                      <button type="button" id="open-outpaint" class="dropdown-item mode" role="menuitem"><span>Extend edges (Outpaint)</span><span class="kbd">Alt+4</span></button>
                    </div>
                  </div>
                  <div id="whole-source" hidden>
                    <button type="button" id="match-source" class="btn btn-sm"></button>
                  </div>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Mode</div>
          </div>

          <!-- BATCH & RUN -->
          <div class="ribbon-group" id="run-controls-bar">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <div id="image-presets" class="seg-group" role="group" aria-label="Image count shortcuts"></div>
                  <select id="image-count" class="select" style="width: 118px;" aria-label="Images per request" title="Images per API request (max 4)">
                    <option value="1" selected>1 · single</option>
                    <option value="2">Up to 2 / req</option>
                    <option value="3">Up to 3 / req</option>
                    <option value="4">Up to 4 / req</option>
                  </select>
                  <input id="series-total" class="input-num" type="number" min="1" max="100" value="20" style="width: 54px;" aria-label="Total images in series" title="Total images (1–100)" hidden>
                  <select id="series-batch" class="select" style="width: 112px;" aria-label="Series images per request" hidden>
                    <option value="1">1 · separate</option>
                    <option value="2">Up to 2 / req</option>
                    <option value="3">Up to 3 / req</option>
                    <option value="4" selected>Up to 4 / req</option>
                  </select>
                </div>
                <div class="ribbon-row">
                  <label class="toggle-wrap" title="Send one image at a time">
                    <input id="separate-jobs" class="toggle-input" type="checkbox" role="switch">
                    <span>Separate output jobs</span>
                  </label>
                  <button type="button" id="batch-plan-open" class="btn btn-sm" hidden>Plan ▾</button>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Batch &amp; Run</div>
          </div>

          <!-- CANVAS SIZE -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <select id="aspect" class="select" style="width: 178px;" aria-label="Canvas size">${aspectOptions}</select>
                <div class="ribbon-row">
                  <label class="field-label" for="width">W</label>
                  <input id="width" class="input-num" type="number" value="1024" min="256" max="4096" step="32" aria-label="Width">
                  <label class="field-label" for="height">× H</label>
                  <input id="height" class="input-num" type="number" value="1024" min="256" max="4096" step="32" aria-label="Height">
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Canvas Size</div>
          </div>

          <!-- SAMPLING -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="steps" style="width: 34px;">Steps</label>
                  <input id="steps" class="input-num" type="number" value="8" min="1" max="100" style="width: 50px;" title="Inference steps (Turbo locked to 8)">
                  <span id="step-presets" class="ribbon-row">
                    <button type="button" class="btn btn-sm step-preset" data-steps="25" aria-pressed="false" title="Base model fast preset">Fast · 25</button>
                    <button type="button" class="btn btn-sm step-preset" data-steps="40" aria-pressed="false" title="Base model quality preset">Quality · 40</button>
                  </span>
                  <span id="turbo-steps-note" class="ribbon-hint" hidden>Turbo fixed 8 steps</span>
                </div>
                <div class="ribbon-row">
                  <label class="field-label" for="cfg" style="width: 34px;">CFG</label>
                  <input id="cfg" class="cfg-range" type="range" min="1" max="4" step="0.1" value="1" aria-label="True CFG scale">
                  <output id="cfg-output" class="cfg-readout">1.0</output>
                  <label class="field-label" for="seed" style="margin-left: 6px;">Seed</label>
                  <input id="seed" class="input-num" type="text" inputmode="numeric" value="-1" autocomplete="off" style="width: 68px;" title="-1 chooses a random seed">
                  <button type="button" id="random-seed" class="btn btn-sm" title="Use random seed" aria-label="Use random seed">⤨</button>
                </div>
                <small id="cfg-import-note" class="ribbon-hint" hidden></small>
              </div>
            </div>
            <div class="ribbon-group-label">Sampling</div>
          </div>

          <!-- OUTPUT & ALPHA -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <select id="format" class="select" style="width: 82px;" aria-label="Output format">
                    <option value="png" selected>PNG</option>
                    <option value="webp">WebP</option>
                    <option value="jpeg">JPEG</option>
                  </select>
                  <label class="field-label" for="quality">Quality</label>
                  <input id="quality" class="input-num" type="number" min="1" max="100" value="95" style="width: 52px;">
                </div>
                <div class="ribbon-row" style="gap: 12px;">
                  <label class="toggle-wrap" title="Prompt the model for RGBA output">
                    <input id="transparent" class="toggle-input" type="checkbox" role="switch">
                    <span>Transparent (RGBA)</span>
                  </label>
                  <label id="transparent-wrap-field" class="toggle-wrap" title="Adds transparency framing around your prompt">
                    <input id="transparent-prompt-wrap" class="toggle-input" type="checkbox" role="switch" checked>
                    <span>Wrap RGBA prompt</span>
                  </label>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Output &amp; Alpha</div>
          </div>
        </div>

        <!-- TAB 2: EDIT & MASK -->
        <div class="ribbon-panel" id="panel-edit" role="tabpanel">
          <!-- PAINT & CANVAS TOOLS -->
          <div class="ribbon-group" id="editor-tools">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="btn btn-sm" for="source-upload">Load source<input id="source-upload" type="file" accept="image/png,image/jpeg,image/webp" hidden></label>
                  <div class="seg-group" role="group" aria-label="Mask editor tools">
                    <button type="button" data-tool="brush" class="seg-btn active" aria-pressed="true" title="Brush (B)">Brush</button>
                    <button type="button" data-tool="erase" class="seg-btn" aria-pressed="false" title="Erase (E)">Erase</button>
                    <button type="button" data-tool="rectangle" class="seg-btn" aria-pressed="false" title="Rectangle (R)">Rect</button>
                    <button type="button" data-tool="ellipse" class="seg-btn" aria-pressed="false" title="Ellipse (O)">Ellipse</button>
                    <button type="button" data-tool="pan" class="seg-btn" aria-pressed="false" title="Pan (H or hold Space)">Pan</button>
                  </div>
                </div>
                <div class="ribbon-row">
                  <button type="button" id="mask-undo" class="btn btn-sm" aria-label="Undo mask" title="Undo mask (Ctrl/Cmd+Z)">↶ Undo</button>
                  <button type="button" id="mask-redo" class="btn btn-sm" aria-label="Redo mask" title="Redo mask (Ctrl/Cmd+Shift+Z)">↷ Redo</button>
                  <button type="button" id="mask-invert" class="btn btn-sm">Invert</button>
                  <button type="button" id="mask-clear" class="btn btn-sm">Clear</button>
                  <select id="canvas-zoom" class="select" style="width: 78px;" aria-label="Canvas zoom" title="Canvas zoom">
                    <option value="0.5">50%</option>
                    <option value="1" selected>Fit</option>
                    <option value="1.5">150%</option>
                    <option value="2">200%</option>
                    <option value="4">400%</option>
                  </select>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Paint &amp; Canvas Tools (Alt+3)</div>
          </div>

          <!-- MASK GEOMETRY -->
          <div class="ribbon-group" id="inpaint-options">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="brush-size">Size</label>
                  <input id="brush-size" class="input-num" type="number" min="2" max="500" value="60" style="width: 52px;">
                  <output id="brush-output" hidden>60</output>
                  <label class="field-label" for="mask-feather">Feather</label>
                  <input id="mask-feather" class="input-num" type="number" value="0" min="0" max="100" style="width: 48px;">
                  <label class="field-label" for="crop-padding">Context</label>
                  <input id="crop-padding" class="input-num" type="number" value="64" min="0" max="2048" step="8" style="width: 54px;">
                </div>
                <div class="ribbon-row" style="gap: 8px;">
                  <label class="toggle-wrap">
                    <input id="crop-mask" class="toggle-input" type="checkbox" checked>
                    <span>Crop around mask</span>
                  </label>
                  <label class="btn btn-sm" for="mask-upload">Import mask<input id="mask-upload" type="file" accept="image/png,image/jpeg,image/webp" hidden></label>
                  <button type="button" id="mask-export" class="btn btn-sm">Export mask</button>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Mask Geometry</div>
          </div>

          <!-- EXTEND EDGES / OUTPAINT -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="extend-top">T</label>
                  <input id="extend-top" class="input-num" type="number" min="0" max="4096" value="0" style="width: 54px;">
                  <label class="field-label" for="extend-right">R</label>
                  <input id="extend-right" class="input-num" type="number" min="0" max="4096" value="256" style="width: 58px;">
                  <label class="field-label" for="extend-bottom">B</label>
                  <input id="extend-bottom" class="input-num" type="number" min="0" max="4096" value="0" style="width: 54px;">
                  <label class="field-label" for="extend-left">L</label>
                  <input id="extend-left" class="input-num" type="number" min="0" max="4096" value="0" style="width: 54px;">
                  <label class="field-label" for="extend-seam">Blend px</label>
                  <input id="extend-seam" class="input-num" type="number" min="0" max="256" value="0" style="width: 50px;" title="0 preserves the original, except painted edit regions">
                </div>
                <div class="ribbon-row">
                  <label class="toggle-wrap" title="Enable edge extension (outpaint)">
                    <input id="outpaint-enabled" class="toggle-input" type="checkbox">
                    <span>Extend</span>
                  </label>
                  <select id="extend-anchor" class="select" style="width: 126px;" aria-label="Outpaint anchor">
                    <option value="center" selected>Anchor: Centre</option>
                    <option value="start">Top / left</option>
                    <option value="end">Bottom / right</option>
                  </select>
                  <select id="extend-ratio" class="select" style="width: 82px;" aria-label="Outpaint target ratio">
                    <option value="1">1:1</option>
                    <option value="1.7777777777777777" selected>16:9</option>
                    <option value="0.5625">9:16</option>
                    <option value="1.5">3:2</option>
                  </select>
                  <button type="button" id="extend-apply-ratio" class="btn btn-sm">Apply target ratio</button>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Extend Edges / Outpaint (Alt+4)</div>
          </div>
        </div>

        <!-- TAB 3: COMPARE GRID -->
        <div class="ribbon-panel" id="panel-grid" role="tabpanel">
          <!-- X-AXIS -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="grid-x" style="width: 56px;">Columns</label>
                  <select id="grid-x" class="select" style="width: 96px;">
                    <option value="steps" selected>Steps</option>
                    <option value="cfg">CFG</option>
                    <option value="seed">Seed</option>
                  </select>
                  <label class="field-label" for="grid-x-values" style="margin-left: 4px;">Values</label>
                  <input id="grid-x-values" class="input-text" type="text" value="20,40,60" style="width: 146px;" placeholder="comma separated">
                </div>
                <span class="ribbon-hint">Sweeps parameter horizontally across columns</span>
              </div>
            </div>
            <div class="ribbon-group-label">X-Axis (Columns)</div>
          </div>

          <!-- Y-AXIS -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="grid-y" style="width: 38px;">Rows</label>
                  <select id="grid-y" class="select" style="width: 148px;">
                    <option value="none">None · one-axis strip</option>
                    <option value="cfg" selected>CFG</option>
                    <option value="steps">Steps</option>
                    <option value="seed">Seed</option>
                  </select>
                  <label class="field-label" for="grid-y-values" style="margin-left: 4px;">Values</label>
                  <input id="grid-y-values" class="input-text" type="text" value="1,2,3" style="width: 120px;" placeholder="comma separated">
                </div>
                <span class="ribbon-hint">Optional Y-axis for 2D comparison matrix</span>
              </div>
            </div>
            <div class="ribbon-group-label">Y-Axis (Rows)</div>
          </div>

          <!-- COMPARISON TOOLS -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <select id="run-kind" class="select" style="width: 158px;" aria-label="Run mode">
                    <option value="single" selected>Single / batch (1–4)</option>
                    <option value="series">Series (up to 100)</option>
                    <option value="grid">Parameter grid (XY)</option>
                    <option value="variants">Prompt variants</option>
                  </select>
                  <select id="grid-batch" class="select" style="width: 112px;" aria-label="Grid grouping" title="Grid grouping">
                    <option value="1" selected>1 · controlled</option>
                    <option value="4">Up to 4 · grouped</option>
                  </select>
                  <button type="button" id="open-variants-btn" class="btn btn-sm">Compare prompts</button>
                  <button type="button" id="open-guide-instruction-btn" class="btn btn-sm">Edit guide instruction</button>
                </div>
                <span id="run-summary" class="ribbon-hint">Side-by-side matrix &amp; prompt diff preview</span>
              </div>
            </div>
            <div class="ribbon-group-label">Comparison Tools</div>
          </div>
        </div>

        <!-- TAB 4: SIZE & VRAM -->
        <div class="ribbon-panel" id="panel-vram" role="tabpanel">
          <!-- GPU BUDGET -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="gpu-inline-preset">GPU Preset</label>
                  <select id="gpu-inline-preset" class="select" style="width: 158px;">
                    <option value="48" selected>48 GiB · AMPERE_48</option>
                    <option value="24">24 GiB · L4 / 4090</option>
                    <option value="80">80 GiB · A100 / H100</option>
                    <option value="16">16 GiB</option>
                    <option value="32">32 GiB</option>
                    <option value="custom">Custom VRAM</option>
                  </select>
                  <button type="button" id="profile-open" class="btn btn-sm" title="Advanced GPU configuration">Configure ↗</button>
                </div>
                <div class="ribbon-row">
                  <label class="field-label" for="gpu-inline-capacity">VRAM (GiB)</label>
                  <input id="gpu-inline-capacity" class="input-num" type="number" min="1" max="1024" step="0.1" value="80" style="width: 56px;">
                  <label class="field-label" for="safety-adder" style="margin-left: 4px;">Safety</label>
                  <input id="safety-adder" class="input-num" type="number" min="0" max="10" step="1" value="3" style="width: 46px;">
                  <output id="safety-output" class="field-label">+3 GiB</output>
                  <button type="button" id="gpu-profile-reset" class="btn btn-sm" hidden>Use endpoint default</button>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">GPU Budget</div>
          </div>

          <!-- MEMORY STRATEGY -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="gpu-inline-offload">CPU Offload</label>
                  <select id="gpu-inline-offload" class="select" style="width: 156px;">
                    <option value="model" selected>Model offload</option>
                    <option value="sequential">Sequential offload</option>
                    <option value="text_encoder">Text encoder only</option>
                    <option value="none">None (keep on GPU)</option>
                  </select>
                  <select id="batch-preview-count" class="select" style="width: 100px;" aria-label="Batch preview" title="What-if batch size preview">
                    <option value="1">1× preview</option>
                    <option value="2">2× preview</option>
                    <option value="3">3× preview</option>
                    <option value="4" selected>4× preview</option>
                  </select>
                </div>
                <div class="ribbon-row">
                  <label class="toggle-wrap" title="Faster inference, more VRAM">
                    <input id="kv-cache" class="toggle-input" type="checkbox" role="switch" checked>
                    <span>Reference KV cache <span class="ribbon-hint">(faster, +VRAM)</span></span>
                  </label>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Memory Strategy</div>
          </div>

          <!-- PREDICTED VRAM & PAYLOAD BREAKDOWN -->
          <div class="ribbon-group ribbon-group-grow">
            <div class="ribbon-controls">
              <div id="memory-estimate" style="width: 100%;"></div>
            </div>
            <div class="ribbon-group-label">Predicted VRAM &amp; Payload Breakdown</div>
          </div>
          <span id="worker-offload-note" hidden></span>
          <span id="gpu-profile-note" hidden></span>
          <span id="payload-value" hidden>0.00 / 10 MB</span>
          <meter id="payload-meter" min="0" max="10000000" value="0" hidden></meter>
          <span id="payload-message" hidden></span>
        </div>

        <!-- TAB 5: PROJECTS -->
        <div class="ribbon-panel" id="panel-projects" role="tabpanel">
          <!-- WORKSPACE PERSISTENCE -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <div class="dropdown-wrap" id="projects-dropdown">
                    <button type="button" id="projects-dropdown-trigger" class="btn dropdown-trigger" aria-haspopup="menu" aria-expanded="false">
                      <span id="projects-dropdown-label">Saved projects / series (0)</span> ▾
                    </button>
                    <div id="projects-dropdown-menu" class="dropdown-menu" role="menu"></div>
                  </div>
                  <button type="button" id="project-open" class="btn" hidden>Saved projects</button>
                  <button type="button" id="save-project" class="btn">▤ Save project locally</button>
                  <button type="button" id="ribbon-image-history" class="btn">Image history ▾</button>
                </div>
                <div class="ribbon-row">
                  <button type="button" id="history-open" class="btn btn-sm">↶ Job history</button>
                  <button type="button" id="history-browse" class="btn btn-sm">All jobs ↗</button>
                  <label class="toggle-wrap" style="margin-left: 4px;">
                    <input id="persist-browser" class="toggle-input" type="checkbox">
                    <span>Enable browser storage</span>
                  </label>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Workspace Persistence</div>
          </div>

          <!-- PORTABILITY -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <button type="button" id="import-request" class="btn">Import JSON</button>
                  <button type="button" id="export-request" class="btn">Export JSON</button>
                  <button type="button" id="shortcuts-open" class="btn">Shortcuts</button>
                </div>
                <span class="ribbon-hint">Includes JSON, prompts &amp; base64 images (max 10 MB)</span>
              </div>
            </div>
            <div class="ribbon-group-label">Portability</div>
          </div>

          <!-- PROMPT LIBRARY -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <div class="dropdown-wrap" id="presets-dropdown">
                    <button type="button" class="btn dropdown-trigger" aria-haspopup="menu" aria-expanded="false">
                      ✧ Ready-to-use prompts ▾
                    </button>
                    <div id="presets-dropdown-menu" class="dropdown-menu" style="min-width: 268px;" role="menu"></div>
                  </div>
                  <button type="button" id="browse-images-btn" class="btn">Browse images</button>
                </div>
                <span id="storage-mode-note" class="ribbon-hint">Session only · reload ends local pending runs</span>
              </div>
            </div>
            <div class="ribbon-group-label">Prompt Library</div>
          </div>

          <!-- IMAGE HISTORY FILMSTRIP -->
          <div class="ribbon-group ribbon-group-grow">
            <div class="ribbon-controls">
              <section id="image-history" class="image-history" aria-label="Image history" hidden>
                <div class="section-heading">
                  <h2>
                    <button type="button" id="history-toggle" class="text-button" aria-expanded="true" aria-controls="image-history-content">Image history ▾</button>
                    <span id="image-history-count" class="subtle"></span>
                  </h2>
                  <div class="button-row">
                    <button type="button" id="history-current" class="text-button" hidden>Current generation</button>
                  </div>
                </div>
                <div id="image-history-content">
                  <div id="image-history-list" class="image-history-list"></div>
                  <p id="image-history-note" class="subtle"></p>
                </div>
              </section>
            </div>
            <div class="ribbon-group-label">Image History</div>
          </div>
        </div>

        <!-- TAB 6: TECHNICALS -->
        <div class="ribbon-panel" id="panel-technicals" role="tabpanel">
          <!-- RUNPOD CONNECTION -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <div class="seg-group" id="tech-model-switch" role="group" aria-label="Model variant">
                    <button type="button" class="seg-btn" data-model-switch="turbo">Turbo</button>
                    <button type="button" class="seg-btn" data-model-switch="heretic">Heretic</button>
                    <button type="button" class="seg-btn active" data-model-switch="base">Base</button>
                  </div>
                  <button type="button" id="tech-health-btn" class="btn btn-sm">Check endpoint health</button>
                </div>
                <div class="ribbon-row">
                  <input id="tech-api-key" class="input-text" type="password" autocomplete="off" placeholder="RunPod API key (rpa_…)" style="width: 148px;" title="RunPod API key (kept in tab memory only)">
                  <button type="button" id="tech-connect-btn" class="btn btn-sm">Connect RunPod ↗</button>
                  <button type="button" id="tech-endpoint-default" class="btn btn-sm">Use endpoint default</button>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">RunPod Connection</div>
          </div>

          <!-- PIPELINE POLICY -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <label class="field-label" for="ref-resolution" style="width: 96px;">Reference proc.</label>
                  <select id="ref-resolution" class="select" style="width: 148px;">
                    <option value="512">512 · lower memory</option>
                    <option value="1024" selected>1024 · default</option>
                    <option value="2048">2048 · more detail</option>
                  </select>
                </div>
                <div class="ribbon-row">
                  <label class="field-label" for="delivery-policy" style="width: 96px;">Delivery policy</label>
                  <select id="delivery-policy" class="select" style="width: 148px;">
                    <option value="fit" selected>fit · auto-fit ≤ 8 MB</option>
                    <option value="strict">strict · fail over 8 MB</option>
                    <option value="lossless_only">lossless_only · no lossy</option>
                    <option value="no_resize">no_resize · keep size</option>
                    <option value="no_partial">no_partial · all/none</option>
                  </select>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Pipeline Policy</div>
          </div>

          <!-- RECOVERY & DIAGNOSTICS -->
          <div class="ribbon-group">
            <div class="ribbon-controls">
              <div class="ribbon-col">
                <div class="ribbon-row">
                  <input id="tech-resume-id" class="input-text" type="text" placeholder="Resume RunPod job ID..." style="width: 158px;">
                  <button type="button" id="tech-check-job" class="btn btn-sm">Check job</button>
                  <button type="button" id="tech-retry-failed" class="btn btn-sm">Retry failed</button>
                  <button type="button" id="tech-continue-missing" class="btn btn-sm">Continue missing</button>
                </div>
                <div class="ribbon-row">
                  <button type="button" id="technical-request-preview" class="btn btn-sm">{ } Preview API JSON</button>
                  <button type="button" id="tech-model-defaults" class="btn btn-sm">Use model defaults</button>
                  <button type="button" id="reset-settings" class="btn btn-sm">Reset all</button>
                </div>
              </div>
            </div>
            <div class="ribbon-group-label">Recovery &amp; Diagnostics</div>
          </div>
        </div>
      </div>
    </header>

    <!-- ============================================================
         BAND 2: COMPACT EDITORIAL CANVAS STAGE
         ============================================================ -->
    <main class="stage-band">
      <section class="stage-frame workspace" aria-label="Workspace stage">
        <div class="stage-topbar">
          <div id="stage-telemetry" class="stage-corner-tl">STAGE · 1024 × 1024 · 1K · PNG · 8 STEPS</div>
          <div class="stage-corner-tr">
            <span id="workspace-title" hidden>What will you create?</span>
            <span id="result-count" class="subtle" hidden>Qwen-Image 2.1</span>
            <div class="seg-group" role="group" aria-label="Stage view">
              <button type="button" id="view-editor" class="seg-btn active" aria-pressed="true">Current generation</button>
              <button type="button" id="view-results" class="seg-btn" aria-pressed="false">Results</button>
            </div>
            <button type="button" id="request-preview" class="btn btn-sm" aria-label="Preview API request" title="Preview API request">{ } API</button>
          </div>
        </div>

        <div class="stage-banners">
          <div id="draft-recovery" class="notice recovery-actions" aria-label="Draft recovery" hidden></div>
          <details id="saved-series" class="notice recovery-actions" hidden>
            <summary>Saved series</summary>
            <div id="saved-series-list"></div>
          </details>
          <section id="generation-activity" class="generation-activity" aria-label="Generation activity" hidden></section>
          <div id="run-status" class="run-status" hidden>
            <strong id="run-progress" role="status"></strong>
            <p id="run-message"></p>
            <div id="run-batches" class="batch-plan" aria-label="Request progress"></div>
            <div class="button-row">
              <button type="button" id="series-reconcile" class="btn btn-sm" hidden>Check accepted job</button>
              <button type="button" id="series-verify" class="btn btn-sm" hidden>Resolve unconfirmed submission</button>
              <button type="button" id="series-continue" class="btn btn-sm" hidden>Continue missing images</button>
              <button type="button" id="series-retry" class="btn btn-sm" hidden>Retry failed images</button>
            </div>
          </div>
        </div>

        <div class="stage-content">
          <div class="canvas-layout">
            <div id="canvas-area" class="canvas-area">
              <div id="empty-state" class="empty-state">
                <div id="generate-empty">
                  <div class="stage-kicker">A LITTLE IMAGINATION, A NEW IMAGE</div>
                  <h1 class="stage-title">What will you create?</h1>
                  <p id="stage-sub" class="stage-sub">Make room for an idea — start with a prompt, bring a reference below, or choose a direction.</p>
                  <div class="starter-chips suggestions">
                    <button type="button" class="chip" data-example="A sculptural ceramic vase on pale stone, a single branch of olive leaves, soft morning shadows, editorial still life photography">Still life ↗</button>
                    <button type="button" class="chip" data-example="A tiny glass greenhouse in a lush moss garden, delicate architectural details, overcast light, macro photography">Small worlds ↗</button>
                    <button type="button" class="chip" data-example="An editorial portrait in warm sunset light, natural textures, soft film grain, muted earth tones">Portrait ↗</button>
                    <button type="button" class="chip" data-example="A minimalist matte ceramic bottle floating centered on a clean transparent background, crisp studio rim lighting, sharp alpha cutout" data-example-transparent="true">Isolated Product (RGBA) ↗</button>
                  </div>
                </div>
                <div id="edit-empty" hidden>
                  <div class="stage-kicker">START WITH AN IMAGE</div>
                  <h2 id="edit-empty-title" class="stage-title"></h2>
                  <p id="edit-empty-description" class="stage-sub"></p>
                  <div class="source-actions">
                    <button type="button" id="empty-browse" class="btn">Browse images</button>
                    <button type="button" id="empty-choose" class="btn">Choose an existing image</button>
                  </div>
                  <p class="subtle" style="margin-top: 8px;">PNG · JPEG · WebP</p>
                </div>
              </div>

              <div id="canvas-viewport" class="canvas-viewport checkerboard" hidden></div>
              <div id="results" class="results-grid" hidden></div>
            </div>

            <div id="edit-panels" class="edit-panels" hidden>
              <div id="inpaint-guides" class="edit-guides" hidden></div>
              <section id="region-panel" class="region-panel"></section>
              <section id="outpaint-controls" class="outpaint-panel" hidden>
                <canvas id="outpaint-preview" aria-label="Expanded canvas preview"></canvas>
                <p id="outpaint-size" class="notice"></p>
              </section>
            </div>
          </div>
        </div>

        <div id="output-budget" class="sr-status"></div>
        <div id="job-status" class="sr-status" role="status">Ready when you are.</div>
      </section>
    </main>

    <!-- ============================================================
         BAND 3: BOTTOM DECK (380px 2-COL REFERENCES + PROMPT COMPOSER)
         ============================================================ -->
    <section class="bottom-deck" aria-label="References and prompt composer">
      <!-- Lower-Left: 2-Column Scrollable References -->
      <aside class="refs-pane" id="drop-zone" aria-label="Reference images">
        <div class="refs-header">
          <div class="refs-title">
            <span>References</span>
            <span id="reference-count" class="refs-count">0 / 10</span>
          </div>
          <div class="refs-header-actions">
            <button type="button" id="auto-fit-references" class="btn btn-sm" title="Auto-fit references to 10 MB">Auto-fit 10 MB</button>
            <label class="btn btn-sm" for="reference-upload">+ Add<input id="reference-upload" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden></label>
          </div>
        </div>
        <div id="reference-budget-helper" class="refs-subbar" hidden>
          <span id="reference-budget-status" role="status"></span>
        </div>
        <div id="inpaint-ref-note" class="refs-subbar" hidden>
          <span>Source + guide use slots 1–2. Supporting references start at image 3.</span>
        </div>
        <small id="reference-slots" hidden></small>
        <div class="refs-scroll">
          <div id="references" class="refs-grid"></div>
        </div>
      </aside>

      <!-- Lower-Right: Prompt Composer -->
      <div class="prompt-pane">
        <div class="prompt-header">
          <div class="prompt-label-group">
            <label id="prompt-label" class="prompt-label" for="prompt">Your prompt</label>
            <span id="prompt-length" class="prompt-counter">0 / 20,000</span>
          </div>
          <span id="prompt-tag-hint" class="prompt-tag-hint">
            Insert an image tag (<code>&lt;image1&gt;</code>) to reference it. Order is preserved in the API request.
          </span>
        </div>

        <textarea id="prompt" class="prompt-textarea" placeholder="Describe an image. A place, a feeling, a detail worth imagining..." spellcheck="true"></textarea>
        <div id="tag-suggestions" class="tag-suggestions" hidden></div>

        <div id="negative-field" class="neg-prompt-row" hidden>
          <label class="field-label" for="negative-prompt" style="font-weight: 600;">Negative:</label>
          <textarea id="negative-prompt" class="neg-input" rows="1" placeholder="Elements to avoid (requires CFG > 1; adds a second transformer pass)..."></textarea>
        </div>

        <div class="validation-bar">
          <p id="validation" class="validation" role="status" aria-live="polite"></p>
          <div id="validation-actions" hidden>
            <button type="button" id="validation-auto-fit" class="btn btn-sm">Auto-fit references to 10 MB</button>
          </div>
        </div>

        <div class="prompt-footer">
          <div class="prompt-tools">
            <button type="button" id="negative-enable" class="btn btn-sm" title="Requires CFG above 1; adds a second transformer pass">+ Negative prompt · enable with CFG 2</button>
            <span id="negative-hint" class="sr-status" hidden>Requires CFG above 1</span>
            <button type="button" id="insert-tag" class="btn btn-sm">+ Image tag</button>
            <button type="button" id="prompt-presets-open" class="btn btn-sm">✧ Prompts</button>
          </div>

          <div class="prompt-submit-group">
            <div class="payload-readout">
              <div id="composer-run-summary">1 image · 1 request</div>
              <div id="inline-payload">0.00 / 10 MB · PNG 1K</div>
            </div>
            <button type="button" id="generate" class="generate-btn" aria-describedby="validation" aria-keyshortcuts="Control+Enter Meta+Enter" title="Generate (Ctrl/Cmd+Enter)">Generate image <span>↗</span></button>
          </div>
        </div>
      </div>
    </section>
  </div>

  <!-- ============================================================
       DIALOGS & OVERLAYS
       ============================================================ -->
  <dialog id="connection-dialog">
    <form id="connection-form">
      <div class="dialog-heading">
        <div>
          <span class="eyebrow">YOUR COMPUTE, YOUR WORKSPACE</span>
          <h2>Connect to RunPod</h2>
        </div>
        <button type="button" class="icon-button" data-close aria-label="Close">×</button>
      </div>
      <p class="subtle">Choose a model. Each keeps its own endpoint and API key.</p>
      <label class="field">Model
        <select id="endpoint-model">
          <option value="base">Qwen-Image 2.1 · Base</option>
          <option value="turbo">Qwen-Image 2.1 Turbo · 8 steps</option>
          <option value="heretic">Qwen-Image 2.1 Turbo Heretic · 8 steps</option>
        </select>
        <small id="endpoint-model-note"></small>
      </label>
      <label class="field">Endpoint ID
        <input id="endpoint-id" placeholder="Endpoint ID or https://api.runpod.ai/v2/…/runsync" autocomplete="off" required>
      </label>
      <label class="field">RunPod API key
        <input id="api-key" type="password" autocomplete="off" placeholder="rpa_…" required>
      </label>
      <p class="notice">The key stays in this tab's memory. Re-enter it after reload. Nginx forwards requests to RunPod.</p>
      <div class="dialog-actions">
        <button id="endpoint-defaults" type="button" class="btn">Use model defaults</button>
        <button id="connection-test" type="button" class="btn">Check endpoint health</button>
        <button type="submit" class="btn btn-primary">Connect ↗</button>
      </div>
      <pre id="health-result" class="health-result" hidden></pre>
    </form>
  </dialog>

  <dialog id="profile-dialog">
    <div class="dialog-heading">
      <div>
        <span class="eyebrow">ESTIMATION ASSUMPTIONS</span>
        <h2>GPU configuration</h2>
      </div>
      <button type="button" class="icon-button" data-close aria-label="Close">×</button>
    </div>
    <p class="subtle" style="margin-bottom: 10px;">Describe your deployed GPU. These settings only change the local calculator.</p>
    <form id="profile-form">
      <label class="field">GPU VRAM preset
        <select id="gpu-preset">
          <option value="custom">Custom capacity</option>
          <option value="8">8 GiB</option>
          <option value="12">12 GiB</option>
          <option value="16">16 GiB</option>
          <option value="24">24 GiB</option>
          <option value="32">32 GiB</option>
          <option value="40">40 GiB</option>
          <option value="48">48 GiB</option>
          <option value="64">64 GiB</option>
          <option value="80">80 GiB</option>
          <option value="96">96 GiB</option>
          <option value="128">128 GiB</option>
          <option value="192">192 GiB</option>
        </select>
      </label>
      <label class="field">GPU capacity (GiB)
        <input id="gpu-capacity" type="number" min="1" max="1024" step="0.1" value="80" required>
      </label>
      <label class="field">CPU offload
        <select id="gpu-offload">
          <option value="text_encoder">Text encoder only</option>
          <option value="none">None — all resident</option>
          <option value="model" selected>Model offload</option>
          <option value="sequential">Sequential offload — conservative estimate</option>
        </select>
      </label>
      <label class="field safety-control">
        <span>Flat safety addition <output id="gpu-safety-output">+3 GiB</output></span>
        <input id="gpu-safety" type="range" min="0" max="10" step="1" value="3">
        <small>Added once to both sequential and physical batch peaks.</small>
      </label>
      <p class="notice">GiB = 1,073,741,824 bytes. The buffer is calculator-only and does not change the worker. GPU telemetry is unavailable; estimates cannot guarantee admission or prevent OOM.</p>
      <div class="dialog-actions">
        <button id="gpu-dialog-reset" type="button" class="btn">Use endpoint default</button>
        <button class="btn btn-primary" type="submit">Save GPU configuration</button>
      </div>
    </form>
  </dialog>

  <dialog id="variants-dialog">
    <div class="dialog-heading">
      <div>
        <span class="eyebrow">PROMPT COMPARISON</span>
        <h2>Compare prompt variants</h2>
      </div>
      <button type="button" class="icon-button" data-close aria-label="Close">×</button>
    </div>
    <div class="field">
      <label for="prompt-variants">Prompt variants (one <code>name | instruction</code> per line)</label>
      <textarea id="prompt-variants" rows="6" placeholder="Warm light | A vase in warm light&#10;Cool light | A vase in cool light"></textarea>
      <small>Each variant appends to the optional shared prompt and shares the same seed, source, references, and settings.</small>
    </div>
    <div class="dialog-actions">
      <button type="button" class="btn" id="variants-disable">Use single prompt</button>
      <button type="button" class="btn btn-primary" id="variants-apply">Apply variants</button>
    </div>
  </dialog>

  <dialog id="guide-instruction-dialog">
    <div class="dialog-heading">
      <div>
        <span class="eyebrow">MASK-GUIDED EDIT</span>
        <h2>Edit guide instruction</h2>
      </div>
      <button type="button" class="icon-button" data-close aria-label="Close">×</button>
    </div>
    <label class="field" for="inpaint-instruction">Instruction prepended to your edit prompt
      <textarea id="inpaint-instruction" rows="4">Edit &lt;image1&gt;. &lt;image2&gt; shows the coloured edit regions; use it only as a location guide. Follow each region instruction, remove all guide markings in the result, and preserve composition and surrounding details.</textarea>
    </label>
    <div class="dialog-actions">
      <button type="button" class="btn btn-primary" data-close>Done</button>
    </div>
  </dialog>

  <dialog id="batch-plan-dialog">
    <div class="dialog-heading">
      <div>
        <span class="eyebrow">REQUEST PLAN</span>
        <h2>Planned API requests</h2>
      </div>
      <button type="button" class="icon-button" data-close aria-label="Close">×</button>
    </div>
    <div id="batch-plan" class="batch-plan" aria-label="Planned requests" style="margin-bottom: 10px;"></div>
    <p id="batch-details" class="notice"></p>
    <div class="dialog-actions">
      <button type="button" class="btn btn-primary" data-close>Close</button>
    </div>
  </dialog>

  <dialog id="content-dialog" class="wide-dialog">
    <div class="dialog-heading">
      <h2 id="content-title">Details</h2>
      <button type="button" class="icon-button" data-close aria-label="Close">×</button>
    </div>
    <div id="content-body"></div>
  </dialog>

  <input id="json-upload" type="file" accept="application/json,.json" hidden>
  <div id="toast" class="toast" role="status"></div>`;
}
