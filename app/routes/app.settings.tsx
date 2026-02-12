import {
  json,
  type LoaderFunctionArgs,
  type ActionFunctionArgs,
} from "@remix-run/node";
import {
  useLoaderData,
  useActionData,
  useSubmit,
  useNavigation,
} from "@remix-run/react";
import {
  Page,
  Layout,
  Card,
  BlockStack,
  TextField,
  Button,
  Banner,
  FormLayout,
} from "@shopify/polaris";
import { useState, useCallback } from "react";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const settings = await prisma.pricingSettings.findUnique({
    where: { shop: session.shop },
  });
  return json({
    markupPercentage: settings?.markupPercentage ?? 0,
    discountPercentage: settings?.discountPercentage ?? 0,
  });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const formData = await request.formData();
  const markup = parseFloat(formData.get("markupPercentage") as string);
  const discount = parseFloat(formData.get("discountPercentage") as string);

  if (isNaN(markup) || markup < 0 || markup > 1000) {
    return json(
      { error: "Markup must be between 0 and 1000", success: false },
      { status: 400 }
    );
  }
  if (isNaN(discount) || discount < 0 || discount > 100) {
    return json(
      { error: "Discount must be between 0 and 100", success: false },
      { status: 400 }
    );
  }

  await prisma.pricingSettings.upsert({
    where: { shop: session.shop },
    update: { markupPercentage: markup, discountPercentage: discount },
    create: {
      shop: session.shop,
      markupPercentage: markup,
      discountPercentage: discount,
    },
  });

  return json({ success: true, error: null });
};

export default function Settings() {
  const data = useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const submit = useSubmit();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const [markup, setMarkup] = useState(String(data.markupPercentage));
  const [discount, setDiscount] = useState(String(data.discountPercentage));

  const handleSave = useCallback(() => {
    const formData = new FormData();
    formData.append("markupPercentage", markup);
    formData.append("discountPercentage", discount);
    submit(formData, { method: "post" });
  }, [markup, discount, submit]);

  return (
    <Page title="Pricing Settings" backAction={{ url: "/app" }}>
      <Layout>
        <Layout.AnnotatedSection
          title="Base Price Calculation"
          description="These values are used when Pricing Format is set to 'Base Price'. Final Price = Base × (1 + Markup%) × (1 - Discount%). Compare-at Price = Base × (1 + Markup%)."
        >
          <Card>
            <FormLayout>
              {actionData?.error && (
                <Banner tone="critical">{actionData.error}</Banner>
              )}
              {actionData?.success && (
                <Banner tone="success">Settings saved successfully.</Banner>
              )}
              <TextField
                label="Markup Percentage (%)"
                type="number"
                value={markup}
                onChange={setMarkup}
                autoComplete="off"
                suffix="%"
                helpText="Applied to the base price before discount"
              />
              <TextField
                label="Discount Percentage (%)"
                type="number"
                value={discount}
                onChange={setDiscount}
                autoComplete="off"
                suffix="%"
                helpText="Applied after markup to get the final selling price"
              />
              <Button
                variant="primary"
                onClick={handleSave}
                loading={isSubmitting}
              >
                Save Settings
              </Button>
            </FormLayout>
          </Card>
        </Layout.AnnotatedSection>
      </Layout>
    </Page>
  );
}
