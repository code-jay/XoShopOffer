import cron from "node-cron";
import prisma from "~/db.server";
import { processNextBatch } from "./batch-processor.server";
import { activateOffer, expireOffer } from "./offer.server";

let cronStarted = false;

/**
 * Start the cron job. Safe to call multiple times — only starts once.
 * Runs every 1 minute to:
 * 1. Process pending/active batch jobs (100 items per tick per job)
 * 2. Activate scheduled offers whose startDate has passed
 * 3. Expire active offers whose endDate has passed
 */
export function startCron() {
  if (cronStarted) return;
  cronStarted = true;

  console.log("[Cron] Starting pricing cron job (every 1 minute)");

  cron.schedule("* * * * *", async () => {
    try {
      await processBatchJobs();
      await processOfferActivations();
      await processOfferExpirations();
    } catch (error) {
      console.error("[Cron] Error in cron tick:", error);
    }
  });
}

/**
 * Process pending/in-progress batch jobs.
 * For each job, process the next batch of 100 items.
 * Note: We need an admin API context. For cron jobs, we get the session
 * from the database and create an authenticated admin client.
 */
async function processBatchJobs() {
  const jobs = await prisma.batchJob.findMany({
    where: {
      status: { in: ["pending", "processing"] },
    },
    orderBy: { createdAt: "asc" },
    take: 5, // Process up to 5 jobs per tick
  });

  for (const job of jobs) {
    try {
      // Get the shop's session to create an admin API client
      const session = await prisma.session.findFirst({
        where: { shop: job.shop, isOnline: false },
        orderBy: { id: "desc" },
      });

      if (!session?.accessToken) {
        console.error(
          `[Cron] No session found for shop ${job.shop}, skipping batch job ${job.id}`
        );
        continue;
      }

      // Create a simple admin API client using the access token
      const admin = createAdminApi(job.shop, session.accessToken);
      await processNextBatch(job.id, admin);

      console.log(
        `[Cron] Processed batch ${job.currentBatch + 1}/${job.totalBatches} for job ${job.id}`
      );
    } catch (error) {
      console.error(`[Cron] Error processing batch job ${job.id}:`, error);
    }
  }
}

/**
 * Activate offers whose start date has passed.
 */
async function processOfferActivations() {
  const now = new Date();
  const offers = await prisma.offer.findMany({
    where: {
      status: "scheduled",
      startDate: { lte: now },
    },
  });

  for (const offer of offers) {
    try {
      const session = await prisma.session.findFirst({
        where: { shop: offer.shop, isOnline: false },
        orderBy: { id: "desc" },
      });

      if (!session?.accessToken) {
        console.error(
          `[Cron] No session for shop ${offer.shop}, skipping offer activation ${offer.id}`
        );
        continue;
      }

      const admin = createAdminApi(offer.shop, session.accessToken);
      await activateOffer(offer.id, admin);
      console.log(`[Cron] Activated offer ${offer.id} (${offer.name})`);
    } catch (error) {
      console.error(`[Cron] Error activating offer ${offer.id}:`, error);
    }
  }
}

/**
 * Expire offers whose end date has passed.
 */
async function processOfferExpirations() {
  const now = new Date();
  const offers = await prisma.offer.findMany({
    where: {
      status: "active",
      endDate: { lte: now },
    },
  });

  for (const offer of offers) {
    try {
      const session = await prisma.session.findFirst({
        where: { shop: offer.shop, isOnline: false },
        orderBy: { id: "desc" },
      });

      if (!session?.accessToken) {
        console.error(
          `[Cron] No session for shop ${offer.shop}, skipping offer expiry ${offer.id}`
        );
        continue;
      }

      const admin = createAdminApi(offer.shop, session.accessToken);
      await expireOffer(offer.id, admin);
      console.log(`[Cron] Expired offer ${offer.id} (${offer.name})`);
    } catch (error) {
      console.error(`[Cron] Error expiring offer ${offer.id}:`, error);
    }
  }
}

/**
 * Create a simple admin API client for making GraphQL requests
 * outside of a Remix request context (i.e., from cron jobs).
 */
function createAdminApi(shop: string, accessToken: string) {
  return {
    graphql: async (
      query: string,
      options?: { variables?: Record<string, unknown> }
    ) => {
      const response = await fetch(
        `https://${shop}/admin/api/2025-01/graphql.json`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": accessToken,
          },
          body: JSON.stringify({
            query,
            variables: options?.variables || {},
          }),
        }
      );
      return response;
    },
  };
}
