export type PromptPresetCategory =
  | "modification"
  | "replacement"
  | "inpaint"
  | "transparent";

export type PresetCategory = "all" | PromptPresetCategory;

export interface PromptPreset {
  id: string;
  title: string;
  category: PromptPresetCategory;
  description: string;
  prompt: string;
  needsReference: boolean;
  transparent?: boolean;
  tags: readonly string[];
}

export interface PresetCategoryMeta {
  id: PresetCategory;
  label: string;
}

export const PRESET_CATEGORIES: readonly PresetCategoryMeta[] = [
  { id: "all", label: "All" },
  { id: "modification", label: "Modification" },
  { id: "replacement", label: "Object Replacement" },
  { id: "inpaint", label: "Inpaint" },
  { id: "transparent", label: "Transparent" },
];

export const PROMPT_PRESETS: readonly PromptPreset[] = [
  {
    id: "golden-hour-relight",
    title: "Golden Hour Relighting",
    category: "modification",
    description: "Relights the scene with warm sunset backlighting and natural shadows.",
    prompt:
      "Modify the lighting on [subject] in image 1 to dramatic golden hour sunset backlighting. Add warm amber rim light along the edges and cast soft, elongated shadows consistent with a low sun. Keep the subject's pose, facial features, clothing, camera angle, and background composition completely unchanged.",
    needsReference: true,
    tags: ["lighting", "relight", "golden-hour", "atmosphere"],
  },
  {
    id: "weather-atmosphere",
    title: "Weather & Atmosphere Shift",
    category: "modification",
    description: "Transforms the weather and sky while preserving the scene structure.",
    prompt:
      "Change the weather and atmosphere in image 1 to [weather condition, e.g. a moody rainy evening with wet reflective pavement and light mist]. Adjust ambient lighting and surface reflections to match the new weather naturally. Preserve all buildings, subjects, proportions, and camera perspective exactly as they are.",
    needsReference: true,
    tags: ["weather", "rain", "atmosphere", "time-of-day"],
  },
  {
    id: "background-swap",
    title: "Seamless Background Replacement",
    category: "modification",
    description: "Replaces the background while keeping the foreground subject intact.",
    prompt:
      "Replace the background of image 1 with [new background, e.g. a softly lit modern architectural studio with warm concrete walls]. Match the ambient light wrap and floor shadows around [subject] so they sit naturally in the new environment. Keep [subject]'s face, hair, clothing, pose, and exact framing completely unchanged.",
    needsReference: true,
    tags: ["background", "backdrop", "composite", "studio"],
  },
  {
    id: "material-color-change",
    title: "Material & Color Change",
    category: "modification",
    description: "Changes an object's surface material or color while preserving reflections.",
    prompt:
      "Change the material and color of [target object] in image 1 from [current appearance] to [new material and color, e.g. matte brushed emerald green anodized aluminum]. Preserve the original shape, surface reflections, specular highlights, shadows, and all surrounding elements completely unchanged.",
    needsReference: true,
    tags: ["material", "color", "texture", "recolor"],
  },
  {
    id: "clothing-style-edit",
    title: "Clothing & Outfit Edit",
    category: "modification",
    description: "Modifies a subject's garment fabric, color, or style without altering identity.",
    prompt:
      "Change the [current garment, e.g. cotton jacket] worn by the person in image 1 into [new garment, e.g. a tailored deep burgundy leather jacket]. Preserve natural fabric folds, seams, body posture, facial features, hair, lighting, and the entire background unchanged.",
    needsReference: true,
    tags: ["clothing", "fashion", "outfit", "portrait"],
  },
  {
    id: "in-image-text-replace",
    title: "In-Image Text Replacement",
    category: "modification",
    description: "Replaces text on a sign, label, or poster while matching font and perspective.",
    prompt:
      'Replace the text on [sign/label/surface] in image 1 from "[old text]" to "[new text]". Match the original font style, weight, color, perspective, surface texture, and lighting so the new text looks naturally printed in place. Keep everything else in the image completely identical.',
    needsReference: true,
    tags: ["text", "typography", "sign", "label"],
  },
  {
    id: "artistic-style-transfer",
    title: "Artistic Style Transfer",
    category: "modification",
    description: "Restyles the image into a chosen artistic medium while keeping layout intact.",
    prompt:
      "Transform image 1 into [artistic style, e.g. a hand-painted Studio Ghibli watercolor illustration with soft ink outlines and warm gouache textures]. Preserve the exact composition, subject poses, key facial expressions, and spatial layout of the original image.",
    needsReference: true,
    tags: ["style", "illustration", "painting", "transfer"],
  },
  {
    id: "multi-ref-lighting-transfer",
    title: "Multi-Ref Lighting Transfer",
    category: "modification",
    description: "Transfers the lighting mood from a second reference image onto the first.",
    prompt:
      "Transfer the lighting direction, color temperature, and shadow mood from image 2 onto [subject] in image 1. Re-render surface reflections and cast shadows on [subject] to match the light source in image 2. Preserve the exact geometry, textures, identity, and framing of image 1.",
    needsReference: true,
    tags: ["multi-ref", "lighting", "relight", "color-grade"],
  },
  {
    id: "object-swap",
    title: "Clean Object Replacement",
    category: "replacement",
    description: "Swaps one specific object for another while matching perspective and shadows.",
    prompt:
      "Replace the [old object] at [location in scene] in image 1 with [new object]. Match the exact camera perspective, scale, directional lighting, and contact shadows on the surface beneath it. Keep all other objects, textures, and the background completely unchanged.",
    needsReference: true,
    tags: ["replace", "swap", "object", "perspective"],
  },
  {
    id: "product-in-scene",
    title: "Product Swap in Scene",
    category: "replacement",
    description: "Replaces a product in a lifestyle photo while preserving scene reflections.",
    prompt:
      'Replace the [old product] in image 1 with [new product description, e.g. a frosted glass serum bottle with a gold dropper and minimalist white label reading "LUMINA"]. Match the table reflections, ambient studio lighting, and depth of field. Keep the surrounding props and background completely identical.',
    needsReference: true,
    tags: ["product", "ecommerce", "swap", "packaging"],
  },
  {
    id: "multi-ref-product-place",
    title: "Multi-Ref Product Placement",
    category: "replacement",
    description: "Places a product from image 1 onto a target surface in image 2.",
    prompt:
      "Place the [product] from image 1 onto [target surface, e.g. the marble countertop] in image 2, replacing any existing item in that spot. Match the directional lighting, reflections, and soft contact shadows of image 2. Preserve the exact shape, material, logo, and label typography of the product from image 1.",
    needsReference: true,
    tags: ["multi-ref", "product", "placement", "composite"],
  },
  {
    id: "multi-ref-outfit-tryon",
    title: "Multi-Ref Virtual Try-On",
    category: "replacement",
    description: "Replaces a person's clothing in image 1 with the garment from image 2.",
    prompt:
      "Dress the person in image 1 in the [garment, e.g. jacket/dress] from image 2, replacing their original [old garment]. Accurately transfer the fabric texture, pattern, color, and drape from image 2 while preserving the person's exact face, hair, body pose, lighting, and background from image 1.",
    needsReference: true,
    tags: ["multi-ref", "try-on", "fashion", "outfit"],
  },
  {
    id: "prop-hand-swap",
    title: "Held Prop Replacement",
    category: "replacement",
    description: "Swaps an object held in a person's hand with natural finger grip.",
    prompt:
      "Replace the [old object] held in the person's hand in image 1 with [new object, e.g. a ceramic espresso cup]. Adjust the fingers naturally around the new object's shape while keeping the hand anatomy realistic. Preserve the person's face, clothing, lighting, and background completely unchanged.",
    needsReference: true,
    tags: ["prop", "hand", "swap", "portrait"],
  },
  {
    id: "furniture-room-swap",
    title: "Furniture Replacement",
    category: "replacement",
    description: "Replaces a piece of furniture in an interior photo with matched room lighting.",
    prompt:
      "Replace the [old furniture, e.g. beige fabric sofa] in image 1 with [new furniture, e.g. a mid-century cognac leather sofa with tapered walnut legs]. Match the room's floor perspective, window lighting, and cast shadows. Keep the walls, rug, decor, and camera angle completely unchanged.",
    needsReference: true,
    tags: ["interior", "furniture", "decor", "room"],
  },
  {
    id: "object-removal",
    title: "Seamless Object Removal",
    category: "inpaint",
    description: "Removes an unwanted object and fills the space with matching background texture.",
    prompt:
      "Remove the [unwanted object] from image 1. Fill the vacated area seamlessly with the surrounding [surface/background, e.g. natural wood table grain and soft shadows], matching the exact texture, lighting, and perspective. Keep all other elements in the image completely unchanged.",
    needsReference: true,
    tags: ["remove", "erase", "inpaint", "cleanup"],
  },
  {
    id: "natural-object-add",
    title: "Add Object to Scene",
    category: "inpaint",
    description: "Inserts a new object naturally into an existing scene with matched shadows.",
    prompt:
      "Add [new object, e.g. a small potted monstera plant in a terracotta pot] onto [exact location, e.g. the sunlit windowsill on the left] in image 1. Render realistic contact shadows, ambient occlusion, and lighting matching the rest of the scene. Keep everything else in image 1 completely unchanged.",
    needsReference: true,
    tags: ["add", "insert", "inpaint", "object"],
  },
  {
    id: "photo-restoration",
    title: "Old Photo Restoration",
    category: "inpaint",
    description: "Repairs scratches, creases, dust, and faded regions in a damaged photo.",
    prompt:
      "Restore image 1 by removing all scratches, dust spots, paper creases, stains, and tears. Reconstruct missing or damaged details naturally while sharpening faded textures and balancing tonal contrast. Preserve the original subjects' facial likeness, clothing, period authenticity, and composition.",
    needsReference: true,
    tags: ["restore", "repair", "vintage", "denoise"],
  },
  {
    id: "regional-detail-fix",
    title: "Local Region Refinement",
    category: "inpaint",
    description: "Fixes distortion or refines fine detail in one specific area of an image.",
    prompt:
      "Refine and repair the [target region, e.g. hands / eyes / logo / fabric edge] in image 1 so that it looks crisp, anatomically accurate, and naturally integrated with the surrounding textures and lighting. Keep the rest of the image completely identical.",
    needsReference: true,
    tags: ["refine", "fix", "detail", "inpaint"],
  },
  {
    id: "distraction-cleanup",
    title: "Background Clutter Cleanup",
    category: "inpaint",
    description: "Clears passersby, cables, or clutter from the background cleanly.",
    prompt:
      "Remove all distracting background elements—specifically [distractions, e.g. the passersby, trash cans, and overhead power lines]—from image 1. Reconstruct the covered background seamlessly with matching architecture, foliage, and natural depth-of-field blur. Keep the main subject completely unchanged.",
    needsReference: true,
    tags: ["cleanup", "crowd", "clutter", "remove"],
  },
  {
    id: "surface-blemish-repair",
    title: "Surface & Texture Repair",
    category: "inpaint",
    description: "Removes glare, stains, or surface defects while keeping natural grain.",
    prompt:
      "Remove the [defect, e.g. harsh glare, water stain, or scuff marks] on [target surface] in image 1. Reconstruct the underlying surface with natural texture, consistent micro-grain, and smooth lighting falloff. Leave all other areas of the image completely unchanged.",
    needsReference: true,
    tags: ["repair", "retouch", "glare", "surface"],
  },
  {
    id: "transparent-sticker",
    title: "3D Sticker Asset (RGBA)",
    category: "transparent",
    description: "Generates a clean die-cut 3D sticker with native transparent background.",
    prompt:
      "This is an RGBA image with transparency. A cute 3D stylized [subject, e.g. red panda wearing aviator goggles], smooth matte clay texture, crisp die-cut sticker outline, studio softbox lighting, centered with clean distinct borders. The image has an alpha channel and the background is transparent. Do not include floor shadows or a backdrop.",
    needsReference: false,
    transparent: true,
    tags: ["transparent", "rgba", "sticker", "3d"],
  },
  {
    id: "transparent-icon-asset",
    title: "Game & UI Asset (RGBA)",
    category: "transparent",
    description: "Creates an isolated isometric icon or game prop on a transparent canvas.",
    prompt:
      "This is an RGBA image with transparency. A detailed [asset, e.g. glowing crystal potion bottle filled with swirling violet stardust], clean digital illustration style, crisp silhouette edges, centered composition. The image has an alpha channel and the background is transparent. No background elements or cast floor shadows.",
    needsReference: false,
    transparent: true,
    tags: ["transparent", "rgba", "game-asset", "icon"],
  },
  {
    id: "transparent-subject-extract",
    title: "Foreground Cutout Extraction",
    category: "transparent",
    description: "Extracts the main subject from a photo onto a clean transparent alpha layer.",
    prompt:
      "Extract [subject] from image 1 as a standalone transparent RGBA layer. Isolate the subject completely with clean, sharp edges—preserving fine details like hair strands, thin stems, or translucent edges without halo artifacts. The image has an alpha channel and the background is completely transparent.",
    needsReference: true,
    transparent: true,
    tags: ["transparent", "cutout", "extract", "alpha"],
  },
  {
    id: "transparent-product-packshot",
    title: "Isolated Product Packshot (RGBA)",
    category: "transparent",
    description: "Generates a studio-lit e-commerce product cutout with native transparency.",
    prompt:
      "This is an RGBA image with transparency. A high-resolution commercial studio packshot of [product, e.g. a sleek matte black wireless headphone set], crisp specular highlights, clean silhouette, front three-quarter angle. The image has an alpha channel and the background is transparent. Do not include any backdrop or ground shadow.",
    needsReference: false,
    transparent: true,
    tags: ["transparent", "product", "packshot", "ecommerce"],
  },
];

export function filterPresets(
  presets: readonly PromptPreset[],
  category: PresetCategory,
  query: string,
): PromptPreset[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  return presets.filter((preset) => {
    if (category !== "all" && preset.category !== category) return false;
    if (tokens.length === 0) return true;
    const haystack = [
      preset.title,
      preset.description,
      preset.prompt,
      preset.category,
      ...preset.tags,
    ]
      .join(" ")
      .toLowerCase();
    return tokens.every((token) => haystack.includes(token));
  });
}

export function firstPlaceholderRange(
  text: string,
): { start: number; end: number } | null {
  const match = /\[[^\[\]\n]+\]/.exec(text);
  if (!match) return null;
  return { start: match.index, end: match.index + match[0].length };
}
