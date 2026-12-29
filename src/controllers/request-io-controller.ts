import {
  MAX_REQUEST_BYTES,
  normalizeInput,
  type Input,
} from "../api/contract";
import { json, LosslessNumber, parseJson } from "../api/json";
import type { GenerationPlan } from "../generation/plan";
import { $, button, download, node, toast } from "../lib/dom";

export interface RequestIOContext {
  refresh: () => Promise<void>;
  getReady: () =>
    | {
        body: string;
        bytes: number;
        input: Input;
        compileVariant: (value: string) => string;
      }
    | undefined;
  submissionPlan: (
    input: Input,
    compileVariant: (value: string) => string,
  ) => GenerationPlan | undefined;
  replaceInput: (input: Input) => Promise<void>;
  dialog: (title: string) => HTMLElement;
}

export function bindRequestIOController(ctx: RequestIOContext) {
  $("#import-request").addEventListener("click", () =>
    $<HTMLInputElement>("#json-upload").click(),
  );

  $<HTMLInputElement>("#json-upload").addEventListener(
    "change",
    async (event) => {
      const fileInput = event.target as HTMLInputElement;
      try {
        const file = fileInput.files?.[0];
        if (!file) return;
        if (file.size > MAX_REQUEST_BYTES)
          throw new Error("Imported JSON exceeds 10 MB.");
        const parsed = parseJson(await file.text());
        await ctx.replaceInput(normalizeInput(parsed.input ?? parsed));
        toast("Request imported.");
      } catch (error) {
        toast(String(error), true);
      } finally {
        fileInput.value = "";
      }
    },
  );

  $("#export-request").addEventListener("click", async () => {
    await ctx.refresh();
    const ready = ctx.getReady();
    if (!ready) {
      toast("Complete a valid request before exporting.", true);
      return;
    }
    const plan = ctx.submissionPlan(ready.input, ready.compileVariant);
    const save = (body: string, filename: string) =>
      download(new Blob([body], { type: "application/json" }), filename);
    if (!plan || plan.requests.length === 1) {
      save(
        plan ? plan.requests[0].prepared.body : ready.body,
        "qwen-request.json",
      );
      return;
    }
    const body = ctx.dialog("Export a planned request");
    if (ready.input.seed === "-1") {
      body.append(
        node(
          "p",
          "notice",
          `Starting seed for this export: ${plan.baseSeed}. Generate will choose a new random starting seed.`,
        ),
      );
    }
    for (const [index, request] of plan.requests.entries()) {
      body.append(
        button(
          `Download request ${index + 1} · ${request.cells.length} images`,
          () => save(request.prepared.body, `qwen-request-${index + 1}.json`),
        ),
      );
    }
  });

  $("#request-preview").addEventListener("click", async () => {
    await ctx.refresh();
    const request = ctx.getReady();
    if (!request) {
      toast("Complete a valid request to preview it.", true);
      return;
    }
    const random = request.input.seed === "-1";
    const plan = ctx.submissionPlan(
      random ? { ...request.input, seed: "0" } : request.input,
      request.compileVariant,
    );
    const body = ctx.dialog("API request preview");
    const notice = node("p", "notice");
    const text = node("pre", "json-preview");
    const render = (index: number) => {
      const planned = plan?.requests[index];
      const input = planned
        ? { ...planned.cells[0].input, num_images: planned.cells.length }
        : request.input;
      const bytes = planned?.bytes ?? request.bytes;
      notice.textContent =
        plan && random
          ? "Example body. Random starting seeds resolve at submission."
          : `Submitted body: ${bytes.toLocaleString()} bytes. Base64 is abbreviated here.`;
      text.textContent = json(
        {
          input: {
            ...input,
            seed: new LosslessNumber(input.seed),
            images: input.images.map(
              (value, i) =>
                `[image${i + 1}: ${value.length.toLocaleString()} base64 characters]`,
            ),
          },
        },
        true,
      );
    };
    if (plan) {
      const label = node(
        "label",
        "field",
        `${plan.cells.length} images across ${plan.requests.length} requests`,
      );
      const select = node("select");
      plan.requests.forEach(({ cells }, index) => {
        const option = node(
          "option",
          "",
          `Request ${index + 1} · ${cells.length} image${cells.length === 1 ? "" : "s"}`,
        );
        option.value = String(index);
        select.append(option);
      });
      select.addEventListener("change", () => render(Number(select.value)));
      label.append(select);
      body.append(label);
    }
    render(0);
    body.append(notice, text);
  });
}
