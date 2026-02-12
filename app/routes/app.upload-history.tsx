import { json, type LoaderFunctionArgs } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  DataTable,
  Badge,
  Text,
  EmptyState,
} from "@shopify/polaris";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const uploads = await prisma.uploadHistory.findMany({
    where: { shop: session.shop },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      offer: { select: { name: true } },
      batchJob: {
        select: {
          status: true,
          currentBatch: true,
          totalBatches: true,
        },
      },
    },
  });
  return json({ uploads });
};

function getStatusBadge(status: string) {
  switch (status) {
    case "processing":
      return <Badge tone="attention">Processing</Badge>;
    case "completed":
      return <Badge tone="success">Completed</Badge>;
    case "failed":
      return <Badge tone="critical">Failed</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

function formatPricingType(type: string) {
  return type === "standard" ? "Standard" : "Custom";
}

function formatPricingFormat(format: string) {
  return format === "baseprice" ? "Base Price" : "Actual Price";
}

function formatLocation(loc: string) {
  switch (loc) {
    case "bothcadus":
      return "Both";
    case "cadonly":
      return "CAD";
    case "usonly":
      return "US";
    default:
      return loc;
  }
}

export default function UploadHistory() {
  const { uploads } = useLoaderData<typeof loader>();

  const rows = uploads.map((u: any) => [
    new Date(u.createdAt).toLocaleString(),
    u.fileName,
    formatPricingType(u.pricingType),
    formatPricingFormat(u.pricingFormat),
    formatLocation(u.pricingLocation),
    u.offer?.name || "-",
    getStatusBadge(u.status),
    `${u.rowsProcessed}/${u.rowsTotal}`,
    String(u.rowsFailed),
  ]);

  return (
    <Page title="Upload History" backAction={{ url: "/app" }}>
      <Layout>
        <Layout.Section>
          <Card>
            {uploads.length === 0 ? (
              <EmptyState
                heading="No uploads yet"
                image=""
              >
                <p>Upload a pricing CSV to get started.</p>
              </EmptyState>
            ) : (
              <DataTable
                columnContentTypes={[
                  "text",
                  "text",
                  "text",
                  "text",
                  "text",
                  "text",
                  "text",
                  "text",
                  "numeric",
                ]}
                headings={[
                  "Date",
                  "File",
                  "Type",
                  "Format",
                  "Location",
                  "Offer",
                  "Status",
                  "Processed",
                  "Failed",
                ]}
                rows={rows}
              />
            )}
          </Card>
        </Layout.Section>
      </Layout>
    </Page>
  );
}
