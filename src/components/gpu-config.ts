import { $, toast } from "../lib/dom";
import { clearProfile, saveProfile } from "../storage/db";
import { validProfile, type Profile, type Offload } from "../estimates/profile";

interface GPUConfigContext {
  endpoint: () => string;
  profile: () => Profile;
  workerOffload: () => Offload | undefined;
  setProfile: (profile: Profile) => void;
  resetProfile?: () => Profile;
  change: () => void;
}

export function matchingPreset(
  select: HTMLSelectElement,
  gpuGiB: number,
): string {
  const value = String(gpuGiB);
  return [...select.options].some(
    (o) => o.value !== "custom" && o.value === value,
  )
    ? value
    : "custom";
}

export function syncGPUInputs(
  profile: Profile,
  workerOffload?: Offload,
  manual?: boolean,
) {
  const inlineCap = $<HTMLInputElement>("#gpu-inline-capacity");
  inlineCap.value = String(profile.gpuGiB);
  inlineCap.setCustomValidity("");

  const inlinePreset = document.querySelector<HTMLSelectElement>("#gpu-inline-preset");
  if (inlinePreset) {
    inlinePreset.value = matchingPreset(inlinePreset, profile.gpuGiB);
  }

  $<HTMLInputElement>("#safety-adder").value = String(profile.safetyGiB);
  $<HTMLSelectElement>("#gpu-inline-offload").value = profile.offload;
  $("#worker-offload-note").textContent = workerOffload
    ? `Endpoint default is ${workerOffload}. Match CPU_OFFLOAD on your worker.`
    : "Match CPU_OFFLOAD on your worker";
  $("#safety-output").textContent = `+${profile.safetyGiB} GiB`;
  if (manual !== undefined) {
    const resetBtn =
      document.querySelector<HTMLButtonElement>("#gpu-profile-reset");
    if (resetBtn) resetBtn.hidden = !manual;
  }
}

export function bindGPUConfig(context: GPUConfigContext) {
  function syncDialogInputs(profile: Profile) {
    const preset = $<HTMLSelectElement>("#gpu-preset");
    $<HTMLInputElement>("#gpu-capacity").value = String(profile.gpuGiB);
    preset.value = matchingPreset(preset, profile.gpuGiB);
    $<HTMLInputElement>("#gpu-safety").value = String(profile.safetyGiB);
    $("#gpu-safety-output").textContent = `+${profile.safetyGiB} GiB`;
    $<HTMLSelectElement>("#gpu-offload").value = profile.offload;
  }

  function commit(profile: Profile) {
    context.setProfile(profile);
    syncGPUInputs(profile, context.workerOffload(), true);
    if (
      !saveProfile(
        context.endpoint() || $<HTMLInputElement>("#endpoint-id").value.trim(),
        profile,
      )
    ) {
      toast(
        "GPU profile is available for this tab; browser storage is unavailable.",
      );
    }
    context.change();
  }

  function reset() {
    const endpoint =
      context.endpoint() || $<HTMLInputElement>("#endpoint-id").value.trim();
    const cleared = clearProfile(endpoint);
    const restored = context.resetProfile
      ? context.resetProfile()
      : context.profile();
    syncGPUInputs(restored, context.workerOffload(), false);
    syncDialogInputs(restored);
    toast(
      cleared
        ? "Restored endpoint default GPU configuration."
        : "Restored endpoint default for this tab; browser storage could not be updated.",
    );
    context.change();
  }

  document
    .querySelector<HTMLSelectElement>("#gpu-inline-preset")
    ?.addEventListener("change", () => {
      const val = $<HTMLSelectElement>("#gpu-inline-preset").value;
      if (val !== "custom") {
        const gpuGiB = Number(val);
        if (Number.isFinite(gpuGiB) && gpuGiB >= 1 && gpuGiB <= 1024) {
          commit({ ...context.profile(), gpuGiB });
        }
      }
    });

  $("#gpu-inline-capacity").addEventListener("input", () => {
    const field = $<HTMLInputElement>("#gpu-inline-capacity");
    const value = Number(field.value);
    field.setCustomValidity(
      Number.isFinite(value) && value >= 1 && value <= 1024
        ? ""
        : "Enter a capacity between 1 and 1024 GiB.",
    );
    if (field.checkValidity()) commit({ ...context.profile(), gpuGiB: value });
  });

  $("#safety-adder").addEventListener("input", () => {
    const safetyGiB = Number($<HTMLInputElement>("#safety-adder").value);
    if (Number.isInteger(safetyGiB) && safetyGiB >= 0 && safetyGiB <= 10)
      commit({ ...context.profile(), safetyGiB });
  });

  $("#gpu-inline-offload").addEventListener("change", () => {
    const profile = {
      ...context.profile(),
      offload: $<HTMLSelectElement>("#gpu-inline-offload").value,
    };
    if (validProfile(profile)) commit(profile);
  });

  $("#profile-open").addEventListener("click", () => {
    const profile = context.profile();
    syncGPUInputs(profile, context.workerOffload());
    syncDialogInputs(profile);
    $<HTMLDialogElement>("#profile-dialog").showModal();
  });

  $("#gpu-preset").addEventListener("change", () => {
    const value = $<HTMLSelectElement>("#gpu-preset").value;
    if (value !== "custom") $<HTMLInputElement>("#gpu-capacity").value = value;
  });

  $("#gpu-capacity").addEventListener("input", () => {
    const raw = $<HTMLInputElement>("#gpu-capacity").value.trim();
    const value = raw === "" ? Number.NaN : Number(raw);
    const preset = $<HTMLSelectElement>("#gpu-preset");
    preset.value = Number.isFinite(value)
      ? matchingPreset(preset, value)
      : "custom";
  });

  $("#gpu-safety").addEventListener("input", () => {
    $("#gpu-safety-output").textContent =
      `+${$<HTMLInputElement>("#gpu-safety").value} GiB`;
  });

  $("#profile-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const profile = {
      gpuGiB: Number($<HTMLInputElement>("#gpu-capacity").value),
      safetyGiB: Number($<HTMLInputElement>("#gpu-safety").value),
      offload: $<HTMLSelectElement>("#gpu-offload").value,
    };
    if (!validProfile(profile)) {
      toast(
        "Enter valid GPU capacity and a whole-GiB safety addition from 0 to 10.",
        true,
      );
      return;
    }
    commit(profile);
    $<HTMLDialogElement>("#profile-dialog").close();
  });

  document
    .querySelector<HTMLButtonElement>("#gpu-profile-reset")
    ?.addEventListener("click", () => {
      reset();
    });

  document
    .querySelector<HTMLButtonElement>("#gpu-dialog-reset")
    ?.addEventListener("click", () => {
      reset();
      $<HTMLDialogElement>("#profile-dialog").close();
    });
}
