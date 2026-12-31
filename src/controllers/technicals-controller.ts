import { DEFAULTS } from "../api/contract";
import {
  isTurboModel,
  MODEL_LABELS,
  type EndpointConnections,
  type ModelVariant,
} from "../api/endpoints";
import type { SavedJob } from "../api/jobs";
import { json } from "../api/json";
import type { RunpodClient } from "../api/runpod";
import type { RunControls } from "../components/run-controls";
import type { SettingsPanel } from "../components/settings";
import type { Profile } from "../estimates/memory";
import { $, node, toast } from "../lib/dom";
import { persistenceEnabled, saveProfile } from "../storage/db";

export interface TechnicalsControllerContext {
  connections: EndpointConnections;
  settings: SettingsPanel;
  runControls: RunControls;
  getEndpoint: () => string;
  setEndpoint: (value: string) => void;
  getProfile: () => Profile;
  setProfile: (value: Profile) => void;
  isProfileManual: () => boolean;
  endpointProfile: () => Profile;
  hasConnection: () => boolean;
  client: () => RunpodClient;
  refreshConnection: (target?: string, targetModel?: ModelVariant) => void;
  scheduleRefresh: () => void;
  dialog: (title: string) => HTMLElement;
  resume: (record: SavedJob, refresh?: boolean) => Promise<void>;
}

export function bindTechnicalsController(ctx: TechnicalsControllerContext) {
  function syncTechnicalsBar() {
    const { connections } = ctx;
    const turboId =
      connections.saved.turbo.endpoint || connections.presets.turbo.endpointId;
    const hereticId =
      connections.saved.heretic.endpoint || connections.presets.heretic.endpointId;
    const baseId =
      connections.saved.base.endpoint || connections.presets.base.endpointId;
    const turboBtn = document.querySelector<HTMLButtonElement>(
      '[data-model-switch="turbo"]',
    );
    const hereticBtn = document.querySelector<HTMLButtonElement>(
      '[data-model-switch="heretic"]',
    );
    const baseBtn = document.querySelector<HTMLButtonElement>(
      '[data-model-switch="base"]',
    );
    if (turboBtn) {
      turboBtn.textContent = turboId ? `Turbo (${turboId})` : "Turbo";
      turboBtn.classList.toggle("active", connections.model === "turbo");
      turboBtn.setAttribute(
        "aria-pressed",
        String(connections.model === "turbo"),
      );
    }
    if (hereticBtn) {
      hereticBtn.textContent = hereticId ? `Heretic (${hereticId})` : "Heretic";
      hereticBtn.classList.toggle("active", connections.model === "heretic");
      hereticBtn.setAttribute(
        "aria-pressed",
        String(connections.model === "heretic"),
      );
    }
    if (baseBtn) {
      baseBtn.textContent = baseId ? `Base (${baseId})` : "Base";
      baseBtn.classList.toggle("active", connections.model === "base");
      baseBtn.setAttribute(
        "aria-pressed",
        String(connections.model === "base"),
      );
    }
    const modelName = document.querySelector("#connection-model-name");
    if (modelName) modelName.textContent = MODEL_LABELS[connections.model];
    const connLabel = document.querySelector<HTMLElement>("#connection-label");
    if (connLabel) {
      connLabel.textContent = ctx.hasConnection()
        ? ctx.getEndpoint()
        : "Connect RunPod";
      connLabel.title = MODEL_LABELS[connections.model];
    }
    const dot = document.querySelector("#connection-dot");
    if (dot) dot.classList.toggle("connected", ctx.hasConnection());
  }

  function openConnectionDialogFor(
    targetEndpoint?: string,
    targetModel?: ModelVariant,
  ) {
    ctx.refreshConnection(targetEndpoint, targetModel);
    const connDialog = $<HTMLDialogElement>("#connection-dialog");
    if (!connDialog.open) connDialog.showModal();
  }

  function connectTechnicalsEndpoint(
    model: ModelVariant,
    targetEndpoint: string,
    key: string,
    options?: {
      openDialogOnError?: boolean;
      fallbackToast?: string;
      silentOnError?: boolean;
    },
  ): boolean {
    try {
      const currentEndpoint = ctx.getEndpoint();
      if (currentEndpoint && ctx.isProfileManual()) {
        saveProfile(currentEndpoint, ctx.getProfile());
      }
      ctx.connections.connect(model, targetEndpoint, key);
      ctx.setEndpoint(ctx.connections.current.endpoint);
      ctx.setProfile(ctx.endpointProfile());
      ctx.settings.setTurbo(isTurboModel(model));
      ctx.runControls.setTurbo(isTurboModel(model));
      $<HTMLInputElement>("#tech-api-key").value = "";
      try {
        if (persistenceEnabled()) ctx.connections.persist();
      } catch {
        /* Optional persistence. */
      }
      ctx.refreshConnection();
      syncTechnicalsBar();
      ctx.scheduleRefresh();
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (options?.openDialogOnError) {
        openConnectionDialogFor(targetEndpoint, model);
        toast(options.fallbackToast || message);
      } else if (!options?.silentOnError) {
        toast(message, true);
      }
      return false;
    }
  }

  for (const switchBtn of document.querySelectorAll<HTMLButtonElement>(
    "[data-model-switch]",
  )) {
    switchBtn.addEventListener("click", () => {
      const model = switchBtn.dataset.modelSwitch as ModelVariant;
      const saved = ctx.connections.saved[model];
      const targetEndpoint =
        saved.endpoint || ctx.connections.presets[model].endpointId;
      if (!targetEndpoint) {
        openConnectionDialogFor(undefined, model);
        return;
      }
      if (
        connectTechnicalsEndpoint(model, targetEndpoint, saved.key, {
          openDialogOnError: true,
          fallbackToast: `Enter a RunPod API key to connect to ${MODEL_LABELS[model]}.`,
        })
      ) {
        toast(`Switched to ${MODEL_LABELS[model]}.`);
      }
    });
  }

  document
    .querySelector("#tech-health-btn")
    ?.addEventListener("click", async () => {
      if (!ctx.hasConnection()) {
        $("#connection-open").click();
        return;
      }
      try {
        const health = await ctx.client().health();
        const body = ctx.dialog("Endpoint health");
        body.append(node("pre", "health-result", json(health, true)));
      } catch (error) {
        toast(String(error), true);
      }
    });

  document.querySelector("#tech-connect-btn")?.addEventListener("click", () => {
    const keyInput = $<HTMLInputElement>("#tech-api-key");
    const enteredKey = keyInput.value.trim();
    if (!enteredKey) {
      $("#connection-open").click();
      return;
    }
    const model = ctx.connections.model;
    const targetEndpoint =
      ctx.getEndpoint() || ctx.connections.presets[model].endpointId;
    if (!targetEndpoint) {
      openConnectionDialogFor(undefined, model);
      return;
    }
    if (connectTechnicalsEndpoint(model, targetEndpoint, enteredKey)) {
      toast("API key saved in this tab's memory.");
    }
  });

  document
    .querySelector("#tech-endpoint-default")
    ?.addEventListener("click", () => {
      const model = ctx.connections.model;
      const defaultEp = ctx.connections.presets[model].endpointId;
      if (!defaultEp) {
        toast("No server default endpoint configured for this model.", true);
        return;
      }
      if (
        connectTechnicalsEndpoint(model, defaultEp, "", {
          openDialogOnError: true,
          fallbackToast:
            "Enter a RunPod API key to connect to the default endpoint.",
        })
      ) {
        toast("Restored endpoint default.");
      }
    });

  document
    .querySelector("#tech-model-defaults")
    ?.addEventListener("click", () => {
      const model = ctx.connections.model;
      const defaultEp = ctx.connections.presets[model].endpointId;
      ctx.settings.reset();
      if (defaultEp) {
        const ok = connectTechnicalsEndpoint(model, defaultEp, "", {
          silentOnError: true,
        });
        if (ok) {
          toast("Restored model defaults.");
        } else {
          toast(
            "Restored model settings. Enter a RunPod API key to connect to the default endpoint.",
          );
        }
      } else {
        toast("Restored model defaults.");
      }
    });

  document
    .querySelector("#tech-check-job")
    ?.addEventListener("click", async () => {
      const idInput = $<HTMLInputElement>("#tech-resume-id");
      const jobId = idInput.value.trim();
      if (!jobId) {
        const reconcile =
          document.querySelector<HTMLButtonElement>("#series-reconcile");
        if (reconcile && !reconcile.hidden && !reconcile.disabled) {
          reconcile.click();
        } else {
          toast("Enter a RunPod job ID to check.", true);
        }
        return;
      }
      if (!/^[A-Za-z0-9_-]+$/.test(jobId)) {
        toast(
          "Enter a valid RunPod job ID (letters, numbers, hyphens, and underscores only).",
          true,
        );
        return;
      }
      if (!ctx.hasConnection()) {
        $("#connection-open").click();
        return;
      }
      const ep = ctx.getEndpoint();
      const record: SavedJob = {
        id: `${ep}:${jobId}`,
        runpodId: jobId,
        endpoint: ep,
        created: Date.now(),
        status: "IN_QUEUE",
        input: { ...DEFAULTS },
        metadataKnown: false,
      };
      await ctx.resume(record);
    });

  document
    .querySelector("#tech-retry-failed")
    ?.addEventListener("click", () => {
      const retryBtn =
        document.querySelector<HTMLButtonElement>("#series-retry");
      if (retryBtn && !retryBtn.hidden && !retryBtn.disabled) retryBtn.click();
      else toast("No failed series images to retry.");
    });

  document
    .querySelector("#tech-continue-missing")
    ?.addEventListener("click", () => {
      const contBtn =
        document.querySelector<HTMLButtonElement>("#series-continue");
      if (contBtn && !contBtn.hidden && !contBtn.disabled) contBtn.click();
      else toast("No missing series images to continue.");
    });

  return {
    syncTechnicalsBar,
  };
}
