import { z } from "zod";

/**
 * Shapes of the api.long.xyz read endpoints the dashboard uses. Only the fields we consume are typed; everything
 * else passes through untouched so a new field on their side never breaks parsing. Numbers arrive as strings
 * (sometimes in scientific notation), so they are normalized to `number | null` here.
 */

const numLike = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((v): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  });

const bigStr = z.string().regex(/^\d+$/, "expected an unsigned integer string");

const SocialLinkSchema = z.object({ label: z.string(), url: z.string() }).loose();

const BaseTokenSchema = z
  .object({
    token_address: z.string(),
    token_name: z.string().nullish(),
    token_symbol: z.string().nullish(),
    token_decimals: z.number().int().nullish(),
    token_image_public_url: z.string().nullish(),
    token_creator_address: z.string().nullish(),
    token_fee_receiver_address: z.string().nullish(),
    token_uri_data: z
      .object({ social_links: z.array(SocialLinkSchema).nullish() })
      .loose()
      .nullish(),
  })
  .loose();

const MarketDataSchema = z
  .object({
    pool_liquidity: numLike,
    pool_market_cap: numLike,
    /** USD per whole token. */
    pool_price: numLike,
    /** Fractional 24h change (0.05 == +5%). */
    pool_price_change_24h: numLike,
    pool_volume_usd_24h: numLike,
  })
  .loose();

const PoolSchema = z
  .object({
    pool_id: z.string().nullish(),
    pool_address: z.string().nullish(),
    pool_type: z.string().nullish(),
    /** Raw numeraire units per whole token. */
    pool_current_price: numLike,
    /** Raw numeraire units for the full supply. */
    pool_current_fdv: numLike,
    /** USD scaled by 1e18. */
    pool_current_fdv_usd: numLike,
    pool_current_market_cap: numLike,
    pool_current_fees_accrued: z.string().nullish(),
    /** USD scaled by 1e18. */
    pool_volume_24h_usd: numLike,
    pool_market_data: MarketDataSchema.nullish(),
    base_token: BaseTokenSchema.nullish(),
  })
  .loose();

export const LongAssetSchema = z
  .object({
    asset_address: z.string(),
    asset_numeraire_address: z.string().nullish(),
    asset_creation_timestamp: z.string().nullish(),
    /** "auction" before graduation, "graduation" after. */
    asset_current_pool: z.string().nullish(),
    asset_status: z.string().nullish(),
    auction_pool: PoolSchema.nullish(),
    graduation_pool: PoolSchema.nullish(),
  })
  .loose();

export type LongAsset = z.infer<typeof LongAssetSchema>;
export type LongPool = z.infer<typeof PoolSchema>;

/** The pool that is currently trading for the asset. */
export function activePool(asset: LongAsset): LongPool | null {
  const graduated = asset.asset_current_pool === "graduation";
  return (
    (graduated ? asset.graduation_pool : asset.auction_pool) ?? asset.auction_pool ?? asset.graduation_pool ?? null
  );
}

export const BuilderFeesSchema = z
  .object({
    available: z.boolean(),
    claimed_fees0: bigStr.default("0"),
    claimed_fees1: bigStr.default("0"),
    unclaimed_fees0: bigStr.default("0"),
    unclaimed_fees1: bigStr.default("0"),
    /** USD scaled by 1e18; null when long.xyz has no price for the pair. */
    claimed_usd_scaled: bigStr.nullish().transform((v) => v ?? null),
    unclaimed_usd_scaled: bigStr.nullish().transform((v) => v ?? null),
  })
  .loose();

export type BuilderFees = z.infer<typeof BuilderFeesSchema>;
