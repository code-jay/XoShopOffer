import prisma from "~/db.server";
import {
  findVariantBySku,
  getVariantCurrentPrice,
  rollbackPrices,
} from "./shopify-pricing.server";
import { createBatchJob } from "./batch-processor.server";
import type { PricingUpdate } from "~/types/pricing";

interface AdminApi {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
}

/**
 * Create a new offer with status "scheduled".
 */
export async function createOffer(
  shop: string,
  name: string,
  pricingFormat: string,
  pricingLocation: string,
  startDate: Date,
  endDate: Date
): Promise<number> {
  const offer = await prisma.offer.create({
    data: {
      shop,
      name,
      pricingFormat,
      pricingLocation,
      startDate,
      endDate,
      status: "scheduled",
    },
  });

  return offer.id;
}

/**
 * Activate a scheduled offer:
 * 1. Backup current variant prices
 * 2. Apply offer prices via batch job
 * 3. Set offer status to "active"
 */
export async function activateOffer(
  offerId: number,
  admin: AdminApi
): Promise<void> {
  const offer = await prisma.offer.findUnique({
    where: { id: offerId },
    include: { uploads: { include: { batchJob: true } } },
  });

  if (!offer || offer.status !== "scheduled") return;

  // Get the batch job's CSV data to know which SKUs and prices to apply
  const upload = offer.uploads[0];
  if (!upload?.batchJob) return;

  const updates: PricingUpdate[] = JSON.parse(upload.batchJob.csvData);

  // Backup current prices for each SKU
  for (const update of updates) {
    const match = await findVariantBySku(admin, update.sku);
    if (!match) continue;

    const currentPrice = await getVariantCurrentPrice(admin, match.variantId);
    if (!currentPrice) continue;

    await prisma.offerPriceBackup.upsert({
      where: {
        offerId_variantId: {
          offerId: offer.id,
          variantId: match.variantId,
        },
      },
      update: {
        originalPrice: currentPrice.price,
        originalCompareAt: currentPrice.compareAtPrice,
      },
      create: {
        offerId: offer.id,
        variantId: match.variantId,
        sku: update.sku,
        originalPrice: currentPrice.price,
        originalCompareAt: currentPrice.compareAtPrice,
      },
    });
  }

  // Reset the batch job so it can be processed by cron
  await prisma.batchJob.update({
    where: { id: upload.batchJob.id },
    data: {
      status: "pending",
      currentBatch: 0,
      processedRows: 0,
      failedRows: 0,
      errorLog: "[]",
    },
  });

  // Mark offer as active
  await prisma.offer.update({
    where: { id: offerId },
    data: { status: "active" },
  });
}

/**
 * Expire an active offer:
 * 1. Restore original prices from backups
 * 2. Set offer status to "expired"
 */
export async function expireOffer(
  offerId: number,
  admin: AdminApi
): Promise<void> {
  const offer = await prisma.offer.findUnique({
    where: { id: offerId },
    include: { backups: true },
  });

  if (!offer || offer.status !== "active") return;

  if (offer.backups.length > 0) {
    await rollbackPrices(
      admin,
      offer.backups.map((b) => ({
        variantId: b.variantId,
        sku: b.sku,
        originalPrice: b.originalPrice,
        originalCompareAt: b.originalCompareAt,
      }))
    );
  }

  await prisma.offer.update({
    where: { id: offerId },
    data: { status: "expired" },
  });
}

/**
 * Cancel an offer (manual):
 * If active, roll back prices first. If scheduled, just cancel.
 */
export async function cancelOffer(
  offerId: number,
  admin: AdminApi
): Promise<void> {
  const offer = await prisma.offer.findUnique({
    where: { id: offerId },
    include: { backups: true },
  });

  if (!offer) return;

  // If active, roll back prices
  if (offer.status === "active" && offer.backups.length > 0) {
    await rollbackPrices(
      admin,
      offer.backups.map((b) => ({
        variantId: b.variantId,
        sku: b.sku,
        originalPrice: b.originalPrice,
        originalCompareAt: b.originalCompareAt,
      }))
    );
  }

  // Cancel any pending batch jobs
  const uploads = await prisma.uploadHistory.findMany({
    where: { offerId: offer.id },
    include: { batchJob: true },
  });

  for (const upload of uploads) {
    if (
      upload.batchJob &&
      (upload.batchJob.status === "pending" ||
        upload.batchJob.status === "processing")
    ) {
      await prisma.batchJob.update({
        where: { id: upload.batchJob.id },
        data: { status: "failed" },
      });
    }
  }

  await prisma.offer.update({
    where: { id: offerId },
    data: { status: "cancelled" },
  });
}
