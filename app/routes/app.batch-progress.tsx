import { json, type LoaderFunctionArgs } from "@remix-run/node";
import { authenticate } from "~/shopify.server";
import { getBatchProgress } from "~/services/batch-processor.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);

  const url = new URL(request.url);
  const batchJobId = url.searchParams.get("batchJobId");

  if (!batchJobId) {
    return json({ error: "Missing batchJobId" }, { status: 400 });
  }

  const progress = await getBatchProgress(parseInt(batchJobId, 10));

  if (!progress) {
    return json({ error: "Batch job not found" }, { status: 404 });
  }

  return json(progress);
};
