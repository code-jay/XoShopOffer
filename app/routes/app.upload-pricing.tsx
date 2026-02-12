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
  Select,
  DropZone,
  Banner,
  DataTable,
  Button,
  Text,
  ProgressBar,
  InlineStack,
  TextField,
  Box,
} from "@shopify/polaris";
import { useState, useCallback, useEffect, useMemo } from "react";
import Papa from "papaparse";
import { authenticate } from "~/shopify.server";
import prisma from "~/db.server";
import { parseCsv } from "~/services/csv-parser.server";
import { createBatchJob } from "~/services/batch-processor.server";
import { createOffer } from "~/services/offer.server";
import type { PriceType, PricingFormat, PricingLocation } from "~/types/pricing";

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

  const csvText = formData.get("csvText") as string;
  const priceType = formData.get("priceType") as PriceType;
  const pricingFormat = formData.get("pricingFormat") as PricingFormat;
  const pricingLocation = formData.get("pricingLocation") as PricingLocation;
  const fileName = (formData.get("fileName") as string) || "upload.csv";

  // Custom offer fields
  const offerName = formData.get("offerName") as string;
  const startDate = formData.get("startDate") as string;
  const endDate = formData.get("endDate") as string;

  if (!csvText || !priceType || !pricingFormat || !pricingLocation) {
    return json({ error: "Missing required fields", batchJobId: null, parseErrors: null, success: false, totalRows: 0 });
  }

  if (priceType === "custom") {
    if (!offerName || !startDate || !endDate) {
      return json({
        error: "Offer name, start date, and end date are required for Custom pricing",
        batchJobId: null, parseErrors: null, success: false, totalRows: 0,
      });
    }
    if (new Date(endDate) <= new Date(startDate)) {
      return json({
        error: "End date must be after start date",
        batchJobId: null, parseErrors: null, success: false, totalRows: 0,
      });
    }
  }

  // Get per-location markup and discount from the form for base price format
  let markupPctCAD = 0;
  let discountPctCAD = 0;
  let markupPctUS = 0;
  let discountPctUS = 0;

  if (pricingFormat === "baseprice") {
    const mCAD = parseFloat(formData.get("markupCAD") as string);
    const dCAD = parseFloat(formData.get("discountCAD") as string);
    const mUS = parseFloat(formData.get("markupUS") as string);
    const dUS = parseFloat(formData.get("discountUS") as string);

    if (pricingLocation === "cadonly" || pricingLocation === "bothcadus") {
      if (isNaN(mCAD) || mCAD < 0) {
        return json({ error: "CAD Markup percentage is required", batchJobId: null, parseErrors: null, success: false, totalRows: 0 });
      }
      if (isNaN(dCAD) || dCAD < 0) {
        return json({ error: "CAD Discount percentage is required", batchJobId: null, parseErrors: null, success: false, totalRows: 0 });
      }
      markupPctCAD = mCAD / 100;
      discountPctCAD = dCAD / 100;
    }

    if (pricingLocation === "usonly" || pricingLocation === "bothcadus") {
      if (isNaN(mUS) || mUS < 0) {
        return json({ error: "US Markup percentage is required", batchJobId: null, parseErrors: null, success: false, totalRows: 0 });
      }
      if (isNaN(dUS) || dUS < 0) {
        return json({ error: "US Discount percentage is required", batchJobId: null, parseErrors: null, success: false, totalRows: 0 });
      }
      markupPctUS = mUS / 100;
      discountPctUS = dUS / 100;
    }
  }

  // Parse CSV
  const { updates, errors: parseErrors } = parseCsv(
    csvText,
    pricingFormat,
    pricingLocation,
    { markupCAD: markupPctCAD, discountCAD: discountPctCAD, markupUS: markupPctUS, discountUS: discountPctUS }
  );

  if (updates.length === 0) {
    return json({
      error: "No valid rows found in CSV",
      parseErrors,
      batchJobId: null,
      success: false,
      totalRows: 0,
    });
  }

  let offerId: number | null = null;

  // Create offer if custom pricing
  if (priceType === "custom") {
    offerId = await createOffer(
      session.shop,
      offerName,
      pricingFormat,
      pricingLocation,
      new Date(startDate),
      new Date(endDate)
    );

    // If start date is now or in the past, mark as active immediately
    if (new Date(startDate) <= new Date()) {
      await prisma.offer.update({
        where: { id: offerId },
        data: { status: "active" },
      });
    }
  }

  // Create upload history
  const history = await prisma.uploadHistory.create({
    data: {
      shop: session.shop,
      fileName,
      pricingType: priceType,
      pricingFormat,
      pricingLocation,
      offerId,
      status: "processing",
      rowsTotal: updates.length,
    },
  });

  // Create batch job
  const batchJobId = await createBatchJob(
    history.id,
    session.shop,
    priceType,
    offerId,
    updates
  );

  return json({
    success: true,
    batchJobId,
    totalRows: updates.length,
    parseErrors: parseErrors.length > 0 ? parseErrors : null,
    error: null,
  });
};

export default function UploadPricing() {
  const { markupPercentage, discountPercentage } =
    useLoaderData<typeof loader>();
  const actionData = useActionData<typeof action>();
  const submit = useSubmit();
  const navigation = useNavigation();
  const isSubmitting = navigation.state === "submitting";

  const [priceType, setPriceType] = useState<PriceType>("standard");
  const [pricingFormat, setPricingFormat] =
    useState<PricingFormat>("actualprice");
  const [pricingLocation, setPricingLocation] =
    useState<PricingLocation>("cadonly");
  const [csvText, setCsvText] = useState("");
  const [fileName, setFileName] = useState("");
  const [previewRows, setPreviewRows] = useState<string[][]>([]);
  const [previewHeaders, setPreviewHeaders] = useState<string[]>([]);

  // Base price markup/discount (per upload, per location)
  const [markupCAD, setMarkupCAD] = useState(String(markupPercentage));
  const [discountCAD, setDiscountCAD] = useState(String(discountPercentage));
  const [markupUS, setMarkupUS] = useState(String(markupPercentage));
  const [discountUS, setDiscountUS] = useState(String(discountPercentage));

  // Custom offer fields
  const [offerName, setOfferName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");

  // Batch progress polling
  const [batchProgress, setBatchProgress] = useState<{
    status: string;
    processedRows: number;
    failedRows: number;
    totalRows: number;
    currentBatch: number;
    totalBatches: number;
    errorLog: string | null;
  } | null>(null);
  const [pollingJobId, setPollingJobId] = useState<number | null>(null);

  // Start polling when we get a batchJobId from the action
  useEffect(() => {
    if (actionData?.batchJobId && !pollingJobId) {
      setPollingJobId(actionData.batchJobId);
    }
  }, [actionData?.batchJobId]);

  useEffect(() => {
    if (!pollingJobId) return;

    const interval = setInterval(async () => {
      try {
        const response = await fetch(
          `/app/batch-progress?batchJobId=${pollingJobId}`
        );
        const data = await response.json();
        setBatchProgress(data);

        if (
          data.status === "completed" ||
          data.status === "failed"
        ) {
          clearInterval(interval);
        }
      } catch {
        // Silently continue polling
      }
    }, 3000);

    return () => clearInterval(interval);
  }, [pollingJobId]);

  const handleDropZoneDrop = useCallback(
    (_files: File[], acceptedFiles: File[]) => {
      const file = acceptedFiles[0];
      if (!file) return;
      setFileName(file.name);
      const reader = new FileReader();
      reader.onload = (e) => {
        const text = e.target?.result as string;
        setCsvText(text);
        const { data } = Papa.parse(text, { header: false, preview: 6 });
        if (data.length > 0) {
          setPreviewHeaders(data[0] as string[]);
          setPreviewRows((data as string[][]).slice(1, 6));
        }
      };
      reader.readAsText(file);
    },
    []
  );

  const handleSubmit = useCallback(() => {
    // Reset previous results
    setBatchProgress(null);
    setPollingJobId(null);

    const formData = new FormData();
    formData.append("csvText", csvText);
    formData.append("priceType", priceType);
    formData.append("pricingFormat", pricingFormat);
    formData.append("pricingLocation", pricingLocation);
    formData.append("fileName", fileName);

    if (pricingFormat === "baseprice") {
      formData.append("markupCAD", markupCAD);
      formData.append("discountCAD", discountCAD);
      formData.append("markupUS", markupUS);
      formData.append("discountUS", discountUS);
    }

    if (priceType === "custom") {
      formData.append("offerName", offerName);
      formData.append("startDate", startDate);
      formData.append("endDate", endDate);
    }

    submit(formData, { method: "post" });
  }, [
    csvText,
    priceType,
    pricingFormat,
    pricingLocation,
    fileName,
    markupCAD,
    discountCAD,
    markupUS,
    discountUS,
    offerName,
    startDate,
    endDate,
    submit,
  ]);

  const progressPercent = batchProgress
    ? Math.round(
        ((batchProgress.processedRows + batchProgress.failedRows) /
          batchProgress.totalRows) *
          100
      )
    : 0;

  // Sample CSV content based on selected format + location
  const sampleCsvData: Record<string, Record<string, string>> = {
    actualprice: {
      cadonly: "Model,PriceCAD,CompareAtPriceCAD\nSKU-001,105.00,120.00\nSKU-002,160.00,180.00\nSKU-003,210.00,250.00",
      usonly: "Model,PriceUS,CompareAtPriceUS\nSKU-001,80.00,90.00\nSKU-002,115.00,130.00\nSKU-003,155.00,175.00",
      bothcadus: "Model,PriceUS,CompareAtPriceUS,PriceCAD,CompareAtPriceCAD\nSKU-001,80.00,90.00,105.00,120.00\nSKU-002,115.00,130.00,160.00,180.00\nSKU-003,155.00,175.00,210.00,250.00",
    },
    baseprice: {
      cadonly: "Model,Base Price CAD\nSKU-001,100.00\nSKU-002,150.50\nSKU-003,200.00",
      usonly: "Model,Base Price US\nSKU-001,75.00\nSKU-002,110.25\nSKU-003,148.00",
      bothcadus: "Model,Base Price CAD,Base Price US\nSKU-001,100.00,75.00\nSKU-002,150.50,110.25\nSKU-003,200.00,148.00",
    },
  };

  const sampleCsvContent = useMemo(
    () => sampleCsvData[pricingFormat]?.[pricingLocation] ?? "",
    [pricingFormat, pricingLocation]
  );

  const sampleFileName = useMemo(
    () => `sample-${pricingFormat}-${pricingLocation}.csv`,
    [pricingFormat, pricingLocation]
  );

  const handleDownloadSample = useCallback(() => {
    const blob = new Blob([sampleCsvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = sampleFileName;
    a.click();
    URL.revokeObjectURL(url);
  }, [sampleCsvContent, sampleFileName]);

  return (
    <Page title="Upload Pricing CSV" backAction={{ url: "/app" }}>
      <Layout>
        {/* Configuration */}
        <Layout.Section>
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                Configuration
              </Text>
              <InlineStack gap="400" wrap>
                <Box minWidth="200px">
                  <Select
                    label="Price Type"
                    options={[
                      { label: "Standard", value: "standard" },
                      { label: "Custom", value: "custom" },
                    ]}
                    value={priceType}
                    onChange={(v) => setPriceType(v as PriceType)}
                    helpText={
                      priceType === "standard"
                        ? "Permanent price update"
                        : "Scheduled offer with auto-rollback"
                    }
                  />
                </Box>
                <Box minWidth="200px">
                  <Select
                    label="Pricing Format"
                    options={[
                      { label: "Actual Price", value: "actualprice" },
                      { label: "Base Price", value: "baseprice" },
                    ]}
                    value={pricingFormat}
                    onChange={(v) => setPricingFormat(v as PricingFormat)}
                    helpText={
                      pricingFormat === "actualprice"
                        ? "Prices directly from CSV"
                        : "Calculated using markup & discount"
                    }
                  />
                </Box>
                <Box minWidth="200px">
                  <Select
                    label="Pricing Location"
                    options={[
                      { label: "Both Canada & US", value: "bothcadus" },
                      { label: "Canada Only", value: "cadonly" },
                      { label: "US Only", value: "usonly" },
                    ]}
                    value={pricingLocation}
                    onChange={(v) => setPricingLocation(v as PricingLocation)}
                  />
                </Box>
              </InlineStack>

              {pricingFormat === "baseprice" && (
                <BlockStack gap="400">
                  <Text as="p" variant="bodySm" tone="subdued">
                    Final Price = Base x (1 + Markup%) x (1 - Discount%).
                    Compare-at Price = Base x (1 + Markup%).
                  </Text>

                  {/* CAD fields — shown for cadonly and bothcadus */}
                  {(pricingLocation === "cadonly" || pricingLocation === "bothcadus") && (
                    <BlockStack gap="200">
                      <Text as="h3" variant="headingSm">
                        {pricingLocation === "bothcadus" ? "Canada (CAD)" : "Markup & Discount"}
                      </Text>
                      <InlineStack gap="400">
                        <Box minWidth="200px">
                          <TextField
                            label="Markup %"
                            type="number"
                            value={markupCAD}
                            onChange={setMarkupCAD}
                            autoComplete="off"
                            suffix="%"
                          />
                        </Box>
                        <Box minWidth="200px">
                          <TextField
                            label="Discount %"
                            type="number"
                            value={discountCAD}
                            onChange={setDiscountCAD}
                            autoComplete="off"
                            suffix="%"
                          />
                        </Box>
                      </InlineStack>
                    </BlockStack>
                  )}

                  {/* US fields — shown for usonly and bothcadus */}
                  {(pricingLocation === "usonly" || pricingLocation === "bothcadus") && (
                    <BlockStack gap="200">
                      <Text as="h3" variant="headingSm">
                        {pricingLocation === "bothcadus" ? "United States (USD)" : "Markup & Discount"}
                      </Text>
                      <InlineStack gap="400">
                        <Box minWidth="200px">
                          <TextField
                            label="Markup %"
                            type="number"
                            value={markupUS}
                            onChange={setMarkupUS}
                            autoComplete="off"
                            suffix="%"
                          />
                        </Box>
                        <Box minWidth="200px">
                          <TextField
                            label="Discount %"
                            type="number"
                            value={discountUS}
                            onChange={setDiscountUS}
                            autoComplete="off"
                            suffix="%"
                          />
                        </Box>
                      </InlineStack>
                    </BlockStack>
                  )}
                </BlockStack>
              )}
            </BlockStack>
          </Card>
        </Layout.Section>

        {/* Custom Offer Fields */}
        {priceType === "custom" && (
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">
                  Offer Details
                </Text>
                <TextField
                  label="Offer Name"
                  value={offerName}
                  onChange={setOfferName}
                  autoComplete="off"
                  placeholder="e.g. Summer Sale 2026"
                />
                <InlineStack gap="400">
                  <Box minWidth="200px">
                    <TextField
                      label="Start Date"
                      type="datetime-local"
                      value={startDate}
                      onChange={setStartDate}
                      autoComplete="off"
                    />
                  </Box>
                  <Box minWidth="200px">
                    <TextField
                      label="End Date"
                      type="datetime-local"
                      value={endDate}
                      onChange={setEndDate}
                      autoComplete="off"
                    />
                  </Box>
                </InlineStack>
              </BlockStack>
            </Card>
          </Layout.Section>
        )}

        {/* File Upload */}
        <Layout.Section>
          <Card>
            <BlockStack gap="400">
              <Text as="h2" variant="headingMd">
                Upload CSV
              </Text>
              <InlineStack align="start" gap="200">
                <Button onClick={handleDownloadSample} variant="plain">
                  Download sample CSV ({pricingFormat === "actualprice" ? "Actual Price" : "Base Price"} — {pricingLocation === "bothcadus" ? "Both CAD & US" : pricingLocation === "cadonly" ? "Canada Only" : "US Only"})
                </Button>
              </InlineStack>
              <DropZone
                onDrop={handleDropZoneDrop}
                accept=".csv"
                type="file"
                variableHeight
              >
                <DropZone.FileUpload actionHint="Accepts .csv files" />
              </DropZone>
              {fileName && (
                <Text as="p" variant="bodySm">
                  File: {fileName}
                </Text>
              )}
            </BlockStack>
          </Card>
        </Layout.Section>

        {/* Preview */}
        {previewHeaders.length > 0 && (
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">
                  Preview (first 5 rows)
                </Text>
                <DataTable
                  columnContentTypes={previewHeaders.map(
                    () => "text" as const
                  )}
                  headings={previewHeaders}
                  rows={previewRows}
                />
                <Button
                  variant="primary"
                  onClick={handleSubmit}
                  loading={isSubmitting}
                  disabled={!csvText}
                >
                  Apply Pricing Updates
                </Button>
              </BlockStack>
            </Card>
          </Layout.Section>
        )}

        {/* Error from action */}
        {actionData?.error && (
          <Layout.Section>
            <Banner tone="critical">{actionData.error}</Banner>
          </Layout.Section>
        )}

        {/* Parse warnings */}
        {actionData?.parseErrors && (
          <Layout.Section>
            <Banner tone="warning">
              <BlockStack gap="100">
                <Text as="p" fontWeight="semibold">
                  Parse warnings:
                </Text>
                {actionData.parseErrors.map((err: string, i: number) => (
                  <Text key={i} as="p">
                    {err}
                  </Text>
                ))}
              </BlockStack>
            </Banner>
          </Layout.Section>
        )}

        {/* Batch Progress */}
        {batchProgress && (
          <Layout.Section>
            <Card>
              <BlockStack gap="400">
                <Text as="h2" variant="headingMd">
                  Processing Progress
                </Text>
                <ProgressBar progress={progressPercent} size="small" />
                <Text as="p">
                  Batch {batchProgress.currentBatch}/
                  {batchProgress.totalBatches} — {batchProgress.processedRows}/
                  {batchProgress.totalRows} items processed
                  {batchProgress.failedRows > 0 &&
                    ` (${batchProgress.failedRows} failed)`}
                </Text>
                {batchProgress.status === "completed" && (
                  <Banner tone="success">
                    Upload complete! {batchProgress.processedRows} items updated
                    successfully.
                    {batchProgress.failedRows > 0 &&
                      ` ${batchProgress.failedRows} items failed.`}
                  </Banner>
                )}
                {batchProgress.status === "failed" && (
                  <Banner tone="critical">Upload failed.</Banner>
                )}
                {batchProgress.status === "completed" &&
                  batchProgress.errorLog && (
                    <BlockStack gap="100">
                      <Text as="p" fontWeight="semibold">
                        Errors:
                      </Text>
                      {JSON.parse(batchProgress.errorLog).map(
                        (
                          err: { sku: string; error: string },
                          i: number
                        ) => (
                          <Text key={i} as="p" tone="critical">
                            {err.sku}: {err.error}
                          </Text>
                        )
                      )}
                    </BlockStack>
                  )}
              </BlockStack>
            </Card>
          </Layout.Section>
        )}
        <Layout.Section>
          <Box paddingBlockEnd="800" />
        </Layout.Section>
      </Layout>
    </Page>
  );
}
