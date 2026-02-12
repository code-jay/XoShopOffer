import Papa from "papaparse";
import type {
  PricingFormat,
  PricingLocation,
  PricingUpdate,
} from "~/types/pricing";

// Per-location markup and discount percentages (as decimals, e.g. 0.30 for 30%)
export interface MarkupDiscountConfig {
  markupCAD: number;
  discountCAD: number;
  markupUS: number;
  discountUS: number;
}

// Expected columns per format + location combination
const EXPECTED_COLUMNS: Record<
  PricingFormat,
  Record<PricingLocation, string[]>
> = {
  baseprice: {
    cadonly: ["Model", "Base Price CAD"],
    usonly: ["Model", "Base Price US"],
    bothcadus: ["Model", "Base Price CAD", "Base Price US"],
  },
  actualprice: {
    cadonly: ["Model", "PriceCAD", "CompareAtPriceCAD"],
    usonly: ["Model", "PriceUS", "CompareAtPriceUS"],
    bothcadus: [
      "Model",
      "PriceUS",
      "CompareAtPriceUS",
      "PriceCAD",
      "CompareAtPriceCAD",
    ],
  },
};

export function parseCsv(
  csvText: string,
  pricingFormat: PricingFormat,
  pricingLocation: PricingLocation,
  config: MarkupDiscountConfig
): { updates: PricingUpdate[]; errors: string[] } {
  const { data } = Papa.parse(csvText, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
  });

  // Validate columns
  const expected = EXPECTED_COLUMNS[pricingFormat][pricingLocation];
  const headers =
    data.length > 0 ? Object.keys(data[0] as object) : [];
  const missing = expected.filter((c) => !headers.includes(c));
  if (missing.length > 0) {
    return {
      updates: [],
      errors: [`Missing required columns: ${missing.join(", ")}`],
    };
  }

  const updates: PricingUpdate[] = [];
  const rowErrors: string[] = [];

  for (let i = 0; i < data.length; i++) {
    const row = data[i] as Record<string, string>;
    const sku = row["Model"]?.trim();
    if (!sku) {
      rowErrors.push(`Row ${i + 2}: missing Model`);
      continue;
    }

    try {
      if (pricingFormat === "baseprice") {
        updates.push(
          calculateBasePrice(row, pricingLocation, config, sku)
        );
      } else {
        updates.push(parseActualPrice(row, pricingLocation, sku));
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      rowErrors.push(`Row ${i + 2} (${sku}): ${message}`);
    }
  }

  return { updates, errors: rowErrors };
}

function calculateBasePrice(
  row: Record<string, string>,
  location: PricingLocation,
  config: MarkupDiscountConfig,
  sku: string
): PricingUpdate {
  const update: PricingUpdate = { sku };

  if (location === "cadonly" || location === "bothcadus") {
    const base = parseFloat(row["Base Price CAD"]);
    if (isNaN(base)) throw new Error("Invalid Base Price CAD");
    update.compareAtPriceCAD = round2(base * (1 + config.markupCAD));
    update.priceCAD = round2(base * (1 + config.markupCAD) * (1 - config.discountCAD));
  }

  if (location === "usonly" || location === "bothcadus") {
    const base = parseFloat(row["Base Price US"]);
    if (isNaN(base)) throw new Error("Invalid Base Price US");
    update.compareAtPriceUS = round2(base * (1 + config.markupUS));
    update.priceUS = round2(base * (1 + config.markupUS) * (1 - config.discountUS));
  }

  return update;
}

function parseActualPrice(
  row: Record<string, string>,
  location: PricingLocation,
  sku: string
): PricingUpdate {
  const update: PricingUpdate = { sku };

  if (location === "cadonly" || location === "bothcadus") {
    update.priceCAD = parseRequiredFloat(row["PriceCAD"], "PriceCAD");
    update.compareAtPriceCAD = parseRequiredFloat(
      row["CompareAtPriceCAD"],
      "CompareAtPriceCAD"
    );
  }

  if (location === "usonly" || location === "bothcadus") {
    update.priceUS = parseRequiredFloat(row["PriceUS"], "PriceUS");
    update.compareAtPriceUS = parseRequiredFloat(
      row["CompareAtPriceUS"],
      "CompareAtPriceUS"
    );
  }

  return update;
}

function parseRequiredFloat(val: string, name: string): number {
  const n = parseFloat(val);
  if (isNaN(n)) throw new Error(`Invalid ${name}`);
  return round2(n);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
