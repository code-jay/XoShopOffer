import { json, type LoaderFunctionArgs } from "@remix-run/node";
import { useLoaderData } from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  BlockStack,
  Text,
  Button,
  InlineStack,
  Badge,
  Box,
} from "@shopify/polaris";
import { TitleBar } from "@shopify/app-bridge-react";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  const [recentUploads, activeOffers, settings] = await Promise.all([
    prisma.uploadHistory.findMany({
      where: { shop },
      orderBy: { createdAt: "desc" },
      take: 5,
    }),
    prisma.offer.count({
      where: { shop, status: { in: ["scheduled", "active"] } },
    }),
    prisma.pricingSettings.findUnique({
      where: { shop },
    }),
  ]);

  return json({ shop, recentUploads, activeOffers, settings });
};

export default function Index() {
  const { recentUploads, activeOffers, settings } =
    useLoaderData<typeof loader>();

  return (
    <Page>
      <TitleBar title="XoShop - Pricing Manager" />
      <BlockStack gap="500">
        <Layout>
          <Layout.Section variant="oneHalf">
            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">
                  Upload Pricing
                </Text>
                <Text as="p" variant="bodyMd">
                  Bulk update product variant prices via CSV upload. Supports
                  standard and custom (offer) pricing.
                </Text>
                <Button url="/app/upload-pricing" variant="primary">
                  Upload CSV
                </Button>
              </BlockStack>
            </Card>
          </Layout.Section>
          <Layout.Section variant="oneHalf">
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between">
                  <Text as="h2" variant="headingMd">
                    Settings
                  </Text>
                </InlineStack>
                <Text as="p" variant="bodyMd">
                  Markup: {settings?.markupPercentage ?? 0}% | Discount:{" "}
                  {settings?.discountPercentage ?? 0}%
                </Text>
                <Button url="/app/settings">Configure</Button>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>

        <Layout>
          <Layout.Section variant="oneHalf">
            <Card>
              <BlockStack gap="300">
                <InlineStack align="space-between">
                  <Text as="h2" variant="headingMd">
                    Active Offers
                  </Text>
                  <Badge tone={activeOffers > 0 ? "success" : undefined}>
                    {String(activeOffers)}
                  </Badge>
                </InlineStack>
                <Text as="p" variant="bodyMd">
                  {activeOffers > 0
                    ? `${activeOffers} offer(s) currently scheduled or active.`
                    : "No active offers."}
                </Text>
                <Button url="/app/offers">View Offers</Button>
              </BlockStack>
            </Card>
          </Layout.Section>
          <Layout.Section variant="oneHalf">
            <Card>
              <BlockStack gap="300">
                <Text as="h2" variant="headingMd">
                  Recent Uploads
                </Text>
                {recentUploads.length === 0 ? (
                  <Text as="p" variant="bodyMd">
                    No uploads yet.
                  </Text>
                ) : (
                  <BlockStack gap="100">
                    {recentUploads.map((u: any) => (
                      <InlineStack key={u.id} align="space-between">
                        <Text as="span" variant="bodySm">
                          {u.fileName}
                        </Text>
                        <Badge
                          tone={
                            u.status === "completed"
                              ? "success"
                              : u.status === "failed"
                              ? "critical"
                              : "attention"
                          }
                        >
                          {u.status}
                        </Badge>
                      </InlineStack>
                    ))}
                  </BlockStack>
                )}
                <Button url="/app/upload-history">View All</Button>
              </BlockStack>
            </Card>
          </Layout.Section>
        </Layout>
      </BlockStack>
    </Page>
  );
}
