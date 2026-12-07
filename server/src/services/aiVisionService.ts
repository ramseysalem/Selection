/**
 * Photo → structured clothing features with GPT-4o vision.
 *
 * This is the ONLY place an LLM is used: feature extraction at upload time. All outfit matching,
 * scoring, ranking and selection is deterministic math in services/recommendation/.
 *
 * - Model from OPENAI_VISION_MODEL (default gpt-4o).
 * - Structured Outputs (json_schema, strict) with enums that match the DB, so invalid values can't be produced.
 *   The old free-text mapping layer is kept as a fallback for models/responses without structured output.
 * - Images are downscaled (max 1024px JPEG) before upload to cut tokens and latency.
 * - Errors are thrown as VisionError with a `retryable` flag so the queue worker can back off on 429/5xx.
 */
import OpenAI from 'openai';
import sharp from 'sharp';
import { ClothingCategory, ClothingSubcategory, Occasion, Season, WardrobeItem } from '../models/WardrobeItemPG';

export const PATTERNS = ['solid', 'striped', 'plaid', 'graphic', 'floral', 'other'] as const;
export const LAYERING_ROLES = ['base', 'mid', 'outer'] as const;
export const MATERIAL_PROPERTIES = [
  'breathable', 'warm', 'waterproof', 'water_resistant', 'windproof', 'insulated', 'durable', 'stretchy', 'lightweight',
] as const;
const FORMALITY_LABELS = ['athletic', 'casual', 'business', 'formal'] as const;

export interface ClothingAnalysis {
  category: ClothingCategory;
  subcategory?: ClothingSubcategory;
  color_primary: string;
  color_secondary?: string;
  color_palette: string[];
  material?: string;
  formality: (typeof FORMALITY_LABELS)[number];
  formality_score: number;          // 1-10
  season: Season[];
  occasion: Occasion[];
  warmth: number;                    // 1-5
  pattern: (typeof PATTERNS)[number];
  layering_role: (typeof LAYERING_ROLES)[number];
  material_properties: string[];
  description: string;
  confidence: number;
}

export class VisionError extends Error {
  constructor(
    message: string,
    public readonly retryable: boolean,
    public readonly status?: number,
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'VisionError';
  }
}

const HEX = /^#?([0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/;

/** Strict JSON schema for Structured Outputs. Every property required; nullable via union types. */
export const CLOTHING_SCHEMA = {
  name: 'clothing_analysis',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: [
      'category', 'subcategory', 'color_primary', 'color_secondary', 'color_palette', 'material',
      'formality', 'formality_score', 'season', 'occasion', 'warmth', 'pattern', 'layering_role',
      'material_properties', 'description', 'confidence',
    ],
    properties: {
      category: { type: 'string', enum: Object.values(ClothingCategory) },
      subcategory: { type: 'string', enum: Object.values(ClothingSubcategory) },
      color_primary: { type: 'string', description: 'Dominant garment color as #RRGGBB' },
      color_secondary: { type: ['string', 'null'], description: 'Second color as #RRGGBB, or null' },
      color_palette: { type: 'array', items: { type: 'string' }, description: 'Up to 4 visible colors as #RRGGBB, dominant first' },
      material: { type: 'string' },
      formality: { type: 'string', enum: [...FORMALITY_LABELS] },
      formality_score: { type: 'integer', description: '1-10: athletic 1-2, casual 3-4, smart casual 5-6, business 7-8, formal 9-10' },
      season: { type: 'array', items: { type: 'string', enum: Object.values(Season) } },
      occasion: { type: 'array', items: { type: 'string', enum: Object.values(Occasion) } },
      warmth: { type: 'integer', description: '1-5: 1 tank/shorts/sandals, 2 tee/shirt/light pants, 3 sweater/jeans/light jacket, 4 heavy knit/wool coat, 5 parka/down' },
      pattern: { type: 'string', enum: [...PATTERNS] },
      layering_role: { type: 'string', enum: [...LAYERING_ROLES] },
      material_properties: { type: 'array', items: { type: 'string', enum: [...MATERIAL_PROPERTIES] } },
      description: { type: 'string' },
      confidence: { type: 'number', description: '0-1' },
    },
  },
} as const;

const PROMPT = `You are an expert fashion stylist and textile specialist. Analyze the single clothing item in this photo and fill every field of the schema precisely.

CATEGORY / SUBCATEGORY
- Upper body → tops (tee_shirts, button_ups, polo_shirts, tank_tops, sweatshirts, blouses)
- Lower body → bottoms (jeans, pants, shorts, skirts, leggings, dress_pants). Pants/trousers/jeans are NEVER tops.
- Layers → outerwear (coats, jackets, blazers, hoodies, sweaters, cardigans)
- footwear (sneakers, dress_shoes, boots, sandals, heels, flats); accessories (belts, hats, bags, jewelry, scarves, watches)

COLORS: report the actual fabric color as #RRGGBB (e.g. navy #1F2A44, charcoal #36454F, camel #C19A6B, olive #556B2F,
burgundy #800020, white #FFFFFF, black #111111). color_palette lists up to 4 visible colors, dominant first.

FORMALITY (formality_score 1-10): athletic 1-2 (performance fabric, gym wear), casual 3-4 (tees, hoodies, jeans),
smart casual 5-6 (polos, chinos, knitwear), business 7-8 (dress shirts, trousers, blazers), formal 9-10 (suits, evening wear).

WARMTH (1-5): 1 tank/shorts/sandals/linen; 2 tee, shirt, light trousers, sneakers; 3 sweater, hoodie, jeans, light jacket, blazer;
4 heavy knit, wool coat, boots; 5 parka, down/puffer, shearling.

PATTERN: solid, striped, plaid (incl. checks/tartan/houndstooth), graphic (logos/prints/text), floral, other.
LAYERING_ROLE: base (worn against skin: shirts, tees, bottoms, shoes, accessories), mid (sweaters, cardigans, hoodies, vests),
outer (coats, jackets, blazers, rain shells).
MATERIAL_PROPERTIES: only what is visibly plausible (e.g. waterproof for rain shells, insulated for puffers).
SEASON and OCCASION: all that genuinely apply. CONFIDENCE: your certainty 0-1.`;

class AIVisionService {
  private client: OpenAI | null = null;

  get model(): string {
    return process.env.OPENAI_VISION_MODEL || 'gpt-4o';
  }

  get available(): boolean {
    return !!process.env.OPENAI_API_KEY;
  }

  private openai(): OpenAI {
    if (!this.client) this.client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY || '', maxRetries: 0, timeout: 60_000 });
    return this.client;
  }

  /** Downscale to ≤1024px JPEG: fewer image tokens, faster responses. Falls back to the original on decode errors. */
  async prepareImage(buffer: Buffer, mimeType: string): Promise<{ buffer: Buffer; mimeType: string }> {
    try {
      const out = await sharp(buffer)
        .rotate()
        .resize(1024, 1024, { fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
      return { buffer: out, mimeType: 'image/jpeg' };
    } catch {
      return { buffer, mimeType };
    }
  }

  /** Throws VisionError on failure — callers decide whether to retry, fall back, or mark the item failed. */
  async analyzeClothingImage(imageBuffer: Buffer, mimeType: string): Promise<ClothingAnalysis> {
    if (!this.available) throw new VisionError('OpenAI API key not configured', false);

    const img = await this.prepareImage(imageBuffer, mimeType);
    const dataUrl = `data:${img.mimeType};base64,${img.buffer.toString('base64')}`;
    const started = Date.now();

    let content: string | null | undefined;
    try {
      const response = await this.openai().chat.completions.create({
        model: this.model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: PROMPT },
              { type: 'image_url', image_url: { url: dataUrl, detail: 'auto' } },
            ],
          },
        ],
        response_format: { type: 'json_schema', json_schema: CLOTHING_SCHEMA as any },
        max_tokens: 600,
        temperature: 0,
      });
      content = response.choices[0]?.message?.content;
    } catch (err) {
      throw toVisionError(err);
    }

    if (!content) throw new VisionError('Empty response from vision model', true);
    let raw: unknown;
    try {
      raw = JSON.parse(content);
    } catch {
      const m = content.match(/\{[\s\S]*\}/);
      if (!m) throw new VisionError('Vision model returned non-JSON output', true);
      raw = JSON.parse(m[0]);
    }
    const analysis = normalizeAnalysis(raw);
    console.log(`[vision] analyzed in ${Date.now() - started}ms: ${analysis.category}/${analysis.subcategory ?? '-'} f=${analysis.formality_score} w=${analysis.warmth}`);
    return analysis;
  }
}

/** Classify OpenAI SDK errors: 429 / 5xx / network ⇒ retryable; 4xx auth/validation ⇒ not. */
export function toVisionError(err: unknown): VisionError {
  if (err instanceof VisionError) return err;
  const e = err as { status?: number; message?: string; headers?: Record<string, string> };
  const status = e?.status;
  const retryAfterHeader = e?.headers?.['retry-after'];
  const retryAfterMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 : undefined;
  if (status === 429) {
    const quota = /quota|billing/i.test(e.message || '');
    return new VisionError(e.message || 'OpenAI rate limited', !quota, 429, retryAfterMs);
  }
  if (status && status >= 500) return new VisionError(e.message || 'OpenAI server error', true, status);
  if (status && status >= 400) return new VisionError(e.message || 'OpenAI request rejected', false, status);
  return new VisionError(e?.message || 'Vision request failed', true);
}

// ── Fallback mapping layer (kept from v1): tolerate free-text values from non-strict responses ──────────

const SUBCATEGORY_ALIASES: Record<string, ClothingSubcategory> = {
  't-shirt': ClothingSubcategory.TEE_SHIRTS, 'tee shirt': ClothingSubcategory.TEE_SHIRTS, tee: ClothingSubcategory.TEE_SHIRTS,
  'button-up shirt': ClothingSubcategory.BUTTON_UPS, 'button up shirt': ClothingSubcategory.BUTTON_UPS, 'dress shirt': ClothingSubcategory.BUTTON_UPS,
  'polo shirt': ClothingSubcategory.POLO_SHIRTS, 'tank top': ClothingSubcategory.TANK_TOPS, hoodie: ClothingSubcategory.HOODIES,
  sweater: ClothingSubcategory.SWEATERS, cardigan: ClothingSubcategory.CARDIGANS, blazer: ClothingSubcategory.BLAZERS,
  coat: ClothingSubcategory.COATS, jacket: ClothingSubcategory.JACKETS, 'dress pants': ClothingSubcategory.DRESS_PANTS,
  trousers: ClothingSubcategory.PANTS, 'swim shorts': ClothingSubcategory.SHORTS, 'athletic shorts': ClothingSubcategory.SHORTS,
  'dress shoes': ClothingSubcategory.DRESS_SHOES,
};
const OCCASION_ALIASES: Record<string, Occasion> = { work: Occasion.BUSINESS, sports: Occasion.ATHLETIC, gym: Occasion.ATHLETIC };
const FORMALITY_DEFAULT_SCORE: Record<string, number> = { athletic: 1, casual: 3, business: 7, formal: 9 };
const COLOR_NAMES: Record<string, string> = {
  black: '#111111', white: '#FFFFFF', red: '#C0392B', blue: '#2E5EAA', navy: '#1F2A44', green: '#2E8B57', yellow: '#F1C40F',
  purple: '#6A0DAD', pink: '#F4A7B9', brown: '#6F4E37', gray: '#808080', grey: '#808080', beige: '#E8DCC4', khaki: '#C3B091',
};

export function normalizeHex(c: unknown): string | null {
  if (typeof c !== 'string') return null;
  const t = c.trim();
  if (HEX.test(t)) {
    const h = t.replace('#', '');
    return '#' + (h.length === 3 ? h.split('').map(x => x + x).join('') : h).toUpperCase();
  }
  return COLOR_NAMES[t.toLowerCase()] ?? null;
}

const clampInt = (x: unknown, lo: number, hi: number, dflt: number) => {
  const n = Math.round(Number(x));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};

export function normalizeAnalysis(a: any): ClothingAnalysis {
  const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase().trim() : '');
  const categories = Object.values(ClothingCategory) as string[];
  const subs = Object.values(ClothingSubcategory) as string[];

  const category = (categories.includes(lower(a?.category)) ? lower(a.category) : ClothingCategory.TOPS) as ClothingCategory;
  const subRaw = lower(a?.subcategory);
  const subcategory = (subs.includes(subRaw) ? subRaw : SUBCATEGORY_ALIASES[subRaw]) as ClothingSubcategory | undefined;

  const color_primary = normalizeHex(a?.color_primary) ?? '#808080';
  const color_secondary = normalizeHex(a?.color_secondary) ?? undefined;
  const palette = Array.isArray(a?.color_palette) ? a.color_palette.map(normalizeHex).filter(Boolean) : [];
  const color_palette = Array.from(new Set([color_primary, ...palette, ...(color_secondary ? [color_secondary] : [])])).slice(0, 4) as string[];

  const formality = (FORMALITY_LABELS as readonly string[]).includes(lower(a?.formality)) ? (lower(a.formality) as ClothingAnalysis['formality']) : 'casual';
  const formality_score = clampInt(a?.formality_score, 1, 10, FORMALITY_DEFAULT_SCORE[formality] ?? 5);

  const seasonsAll = Object.values(Season) as string[];
  const season = (Array.isArray(a?.season) ? a.season.map(lower).filter((s: string) => seasonsAll.includes(s)) : []) as Season[];
  const occAll = Object.values(Occasion) as string[];
  const occasion = (Array.isArray(a?.occasion)
    ? a.occasion.map((o: unknown) => OCCASION_ALIASES[lower(o)] ?? lower(o)).filter((o: string) => occAll.includes(o))
    : []) as Occasion[];

  const pattern = (PATTERNS as readonly string[]).includes(lower(a?.pattern)) ? (lower(a.pattern) as ClothingAnalysis['pattern']) : 'solid';
  const roleDefault: ClothingAnalysis['layering_role'] =
    subcategory && ['coats', 'jackets', 'blazers'].includes(subcategory) ? 'outer'
      : subcategory && ['sweaters', 'cardigans', 'hoodies'].includes(subcategory) ? 'mid' : 'base';
  const layering_role = (LAYERING_ROLES as readonly string[]).includes(lower(a?.layering_role))
    ? (lower(a.layering_role) as ClothingAnalysis['layering_role'])
    : roleDefault;
  const material_properties = Array.isArray(a?.material_properties)
    ? a.material_properties.map(lower).filter((p: string) => (MATERIAL_PROPERTIES as readonly string[]).includes(p))
    : [];

  return {
    category,
    subcategory,
    color_primary,
    color_secondary,
    color_palette,
    material: typeof a?.material === 'string' && a.material.trim() ? a.material.trim().toLowerCase() : undefined,
    formality,
    formality_score,
    season: season.length ? Array.from(new Set(season)) : [Season.ALL_SEASONS],
    occasion: occasion.length ? Array.from(new Set(occasion)) : [Occasion.CASUAL],
    warmth: clampInt(a?.warmth, 1, 5, 2),
    pattern,
    layering_role,
    material_properties,
    description: typeof a?.description === 'string' ? a.description : 'Clothing item',
    confidence: Math.min(1, Math.max(0, Number(a?.confidence) || 0.5)),
  };
}

/**
 * Map an analysis to DB columns. `userCategory` (if the user picked one) wins over the model's guess.
 * Note the model's numeric formality_score is stored (v1 collapsed it to 1/3/7/9).
 */
export function analysisToItemUpdate(a: ClothingAnalysis, userCategory?: string): Partial<WardrobeItem> {
  return {
    category: (userCategory && (Object.values(ClothingCategory) as string[]).includes(userCategory) ? userCategory : a.category) as ClothingCategory,
    subcategory: a.subcategory,
    color_primary: a.color_primary,
    color_secondary: a.color_secondary,
    material: a.material,
    season: a.season,
    occasion: a.occasion,
    ai_analyzed: true,
    ai_confidence: a.confidence,
    ai_style_tags: Array.from(new Set([a.formality, a.pattern, ...a.season, ...a.occasion, ...(a.material ? [a.material] : [])])),
    ai_formality_score: a.formality_score,
    ai_color_palette: a.color_palette,
    ai_material_properties: a.material_properties,
    ai_description: a.description,
    ai_analyzed_at: new Date(),
    warmth: a.warmth,
    pattern: a.pattern,
    layering_role: a.layering_role,
  };
}

export const aiVisionService = new AIVisionService();
