import {
  json,
  type LoaderFunctionArgs,
  type ActionFunctionArgs,
} from "@remix-run/node";
import {
  useLoaderData,
  useSubmit,
  useNavigation,
} from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  DataTable,
  Badge,
  BlockStack,
  Text,
  Button,
  InlineStack,
  EmptyState,
} from "@shopify/polaris";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";
import { cancelOffer } from "~/services/offer.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const offers = await prisma.offer.findMany({
    where: { shop: session.shop },
    orderBy: { createdAt: "desc" },
    take: 50,
    include: {
      _count: { select: { backups: true } },
    },
  });
  return json({ offers });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const formData = await request.formData();
  const action = formData.get("action") as string;
  const offerId = parseInt(formData.get("offerId") as string, 10);

  if (action === "cancel" && offerId) {
    // Verify offer belongs to this shop
    const offer = await prisma.offer.findFirst({
      where: { id: offerId, shop: session.shop },
    });

    if (offer) {
      await cancelOffer(offerId, admin);
    }
  }

  return json({ success: true });
};

function getStatusBadge(status: string) {
  switch (status) {
    case "scheduled":
      return <Badge tone="info">Scheduled</Badge>;
    case "active":
      return <Badge tone="success">Active</Badge>;
    case "expired":
      return <Badge>Expired</Badge>;
    case "cancelled":
      return <Badge tone="warning">Cancelled</Badge>;
    default:
      return <Badge>{status}</Badge>;
  }
}

export default function Offers() {
  const { offers } = useLoaderData<typeof loader>();
  const submit = useSubmit();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const handleCancel = (offerId: number) => {
    if (!confirm("Are you sure you want to cancel this offer? Prices will be rolled back.")) {
      return;
    }
    const formData = new FormData();
    formData.append("action", "cancel");
    formData.append("offerId", String(offerId));
    submit(formData, { method: "post" });
  };

  const rows = offers.map((offer: any) => [
    offer.name,
    getStatusBadge(offer.status),
    new Date(offer.startDate).toLocaleString(),
    new Date(offer.endDate).toLocaleString(),
    String(offer._count.backups),
    offer.pricingFormat === "baseprice" ? "Base Price" : "Actual Price",
    offer.pricingLocation === "bothcadus"
      ? "Both"
      : offer.pricingLocation === "cadonly"
      ? "CAD"
      : "US",
    offer.status === "scheduled" || offer.status === "active" ? (
      <Button
        variant="plain"
        tone="critical"
        onClick={() => handleCancel(offer.id)}
        loading={isSubmitting}
      >
        Cancel
      </Button>
    ) : (
      ""
    ),
  ]);

  return (
    <Page title="Offers" backAction={{ url: "/app" }}>
      <Layout>
        <Layout.Section>
          <Card>
            {offers.length === 0 ? (
              <EmptyState
                heading="No offers yet"
                image=""
              >
                <p>
                  Create a custom pricing offer from the Upload Pricing page.
                </p>
              </EmptyState>
            ) : (
              <DataTable
                columnContentTypes={[
                  "text",
                  "text",
                  "text",
                  "text",
                  "numeric",
                  "text",
                  "text",
                  "text",
                ]}
                headings={[
                  "Name",
                  "Status",
                  "Start Date",
                  "End Date",
                  "SKUs",
                  "Format",
                  "Location",
                  "Actions",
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
