import prisma from "~/db.server";
import type { PricingUpdate, BatchProgress } from "~/types/pricing";
import { applyBatch } from "./shopify-pricing.server";

const BATCH_SIZE = 100;

interface AdminApi {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
}

/**
 * Create a new batch job for processing CSV updates.
 */
export async function createBatchJob(
  uploadHistoryId: number,
  shop: string,
  pricingType: string,
  offerId: number | null,
  updates: PricingUpdate[]
): Promise<number> {
  const totalBatches = Math.ceil(updates.length / BATCH_SIZE);

  const batchJob = await prisma.batchJob.create({
    data: {
      uploadHistoryId,
      shop,
      pricingType,
      offerId,
      status: "pending",
      totalRows: updates.length,
      totalBatches,
      csvData: JSON.stringify(updates),
      errorLog: "[]",
    },
  });

  return batchJob.id;
}

/**
 * Process the next batch of 100 items for a batch job.
 * Called by the cron job.
 */
export async function processNextBatch(
  batchJobId: number,
  admin: AdminApi
): Promise<{ done: boolean }> {
  const job = await prisma.batchJob.findUnique({
    where: { id: batchJobId },
  });

  if (!job || job.status === "completed" || job.status === "failed") {
    return { done: true };
  }

  // Mark as processing
  if (job.status === "pending") {
    await prisma.batchJob.update({
      where: { id: batchJobId },
      data: { status: "processing" },
    });
  }

  const allUpdates: PricingUpdate[] = JSON.parse(job.csvData);
  const start = job.currentBatch * BATCH_SIZE;
  const end = Math.min(start + BATCH_SIZE, allUpdates.length);
  const batchSlice = allUpdates.slice(start, end);

  if (batchSlice.length === 0) {
    await finalizeBatchJob(batchJobId);
    return { done: true };
  }

  // Process this batch
  const results = await applyBatch(admin, batchSlice);

  const successCount = results.filter((r) => r.success).length;
  const failCount = results.filter((r) => !r.success).length;

  // Accumulate errors
  const existingErrors: Array<{ sku: string; error: string }> = JSON.parse(
    job.errorLog || "[]"
  );
  const newErrors = results
    .filter((r) => !r.success)
    .map((r) => ({ sku: r.sku, error: r.error || "Unknown error" }));
  const allErrors = [...existingErrors, ...newErrors];

  const nextBatch = job.currentBatch + 1;
  const isDone = nextBatch >= job.totalBatches;

  await prisma.batchJob.update({
    where: { id: batchJobId },
    data: {
      currentBatch: nextBatch,
      processedRows: job.processedRows + successCount,
      failedRows: job.failedRows + failCount,
      errorLog: JSON.stringify(allErrors),
      status: isDone ? "completed" : "processing",
    },
  });

  if (isDone) {
    await finalizeBatchJob(batchJobId);
  }

  return { done: isDone };
}

/**
 * Finalize a batch job — update the linked UploadHistory record.
 */
async function finalizeBatchJob(batchJobId: number) {
  const job = await prisma.batchJob.findUnique({
    where: { id: batchJobId },
  });
  if (!job) return;

  await prisma.uploadHistory.update({
    where: { id: job.uploadHistoryId },
    data: {
      status: job.failedRows === job.totalRows ? "failed" : "completed",
      rowsProcessed: job.processedRows,
      rowsFailed: job.failedRows,
      errorLog: job.errorLog,
    },
  });
}

/**
 * Get current progress of a batch job (for polling).
 */
export async function getBatchProgress(
  batchJobId: number
): Promise<BatchProgress | null> {
  const job = await prisma.batchJob.findUnique({
    where: { id: batchJobId },
  });

  if (!job) return null;

  return {
    status: job.status,
    totalRows: job.totalRows,
    processedRows: job.processedRows,
    failedRows: job.failedRows,
    currentBatch: job.currentBatch,
    totalBatches: job.totalBatches,
    errorLog: job.errorLog,
  };
}
