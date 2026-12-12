import { describe, expect, it } from "vitest";
import {
  PRESET_CATEGORIES,
  PROMPT_PRESETS,
  filterPresets,
  firstPlaceholderRange,
} from "../../src/data/prompt-presets";

describe("prompt-presets data and helpers", () => {
  it("contains all 24 curated Qwen-Image 2.1 presets with valid unique metadata", () => {
    expect(PROMPT_PRESETS).toHaveLength(24);

    const ids = new Set<string>();
    const validCategories = new Set(
      PRESET_CATEGORIES.filter((c) => c.id !== "all").map((c) => c.id),
    );

    for (const preset of PROMPT_PRESETS) {
      expect(preset.id.trim().length).toBeGreaterThan(0);
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);

      expect(preset.title.trim().length).toBeGreaterThan(0);
      expect(preset.description.trim().length).toBeGreaterThan(0);
      expect(preset.prompt.trim().length).toBeGreaterThan(20);
      expect(validCategories.has(preset.category)).toBe(true);
      expect(typeof preset.needsReference).toBe("boolean");
      expect(preset.tags.length).toBeGreaterThan(0);
    }

    expect(filterPresets(PROMPT_PRESETS, "modification", "")).toHaveLength(8);
    expect(filterPresets(PROMPT_PRESETS, "replacement", "")).toHaveLength(6);
    expect(filterPresets(PROMPT_PRESETS, "inpaint", "")).toHaveLength(6);
    expect(filterPresets(PROMPT_PRESETS, "transparent", "")).toHaveLength(4);
  });

  it("marks all transparent category presets with transparent=true and RGBA wording", () => {
    const transparentPresets = filterPresets(PROMPT_PRESETS, "transparent", "");
    for (const preset of transparentPresets) {
      expect(preset.transparent).toBe(true);
      expect(preset.prompt.toLowerCase()).toContain("alpha channel");
      expect(preset.prompt.toLowerCase()).toContain("transparent");
    }
  });

  it("filters presets by category, text query, tags, and multi-token queries", () => {
    expect(filterPresets(PROMPT_PRESETS, "all", "")).toHaveLength(24);

    const golden = filterPresets(PROMPT_PRESETS, "all", "golden hour");
    expect(golden.map((p) => p.id)).toEqual(["golden-hour-relight"]);

    const multiRefReplacement = filterPresets(
      PROMPT_PRESETS,
      "replacement",
      "multi-ref",
    );
    expect(multiRefReplacement.map((p) => p.id)).toEqual([
      "multi-ref-product-place",
      "multi-ref-outfit-tryon",
    ]);

    const byTag = filterPresets(PROMPT_PRESETS, "all", "ecommerce");
    expect(byTag.map((p) => p.id)).toEqual([
      "product-in-scene",
      "transparent-product-packshot",
    ]);

    expect(filterPresets(PROMPT_PRESETS, "all", "nonexistent-xyz")).toEqual([]);
  });

  it("finds the first [placeholder] range or returns null", () => {
    const text = "Replace the [old object] at [location] in image 1.";
    const range = firstPlaceholderRange(text);
    expect(range).not.toBeNull();
    expect(text.slice(range!.start, range!.end)).toBe("[old object]");

    expect(
      firstPlaceholderRange("Restore image 1 by removing all scratches."),
    ).toBeNull();
  });
});
