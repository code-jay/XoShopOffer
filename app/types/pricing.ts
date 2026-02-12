// Price Type: Standard (permanent) or Custom (scheduled offer with rollback)
export type PriceType = "standard" | "custom";

// Pricing Format: Actual Price (direct from CSV) or Base Price (calculated)
export type PricingFormat = "actualprice" | "baseprice";

// Pricing Location: Both Canada & US, Canada Only, or US Only
export type PricingLocation = "bothcadus" | "cadonly" | "usonly";

// CSV row interfaces for Base Price format
export interface BasePriceRowCAD {
  Model: string;
  "Base Price CAD": string;
}

export interface BasePriceRowUS {
  Model: string;
  "Base Price US": string;
}

export interface BasePriceRowBoth {
  Model: string;
  "Base Price CAD": string;
  "Base Price US": string;
}

// CSV row interfaces for Actual Price format
export interface ActualPriceRowCAD {
  Model: string;
  PriceCAD: string;
  CompareAtPriceCAD: string;
}

export interface ActualPriceRowUS {
  Model: string;
  PriceUS: string;
  CompareAtPriceUS: string;
}

export interface ActualPriceRowBoth {
  Model: string;
  PriceUS: string;
  CompareAtPriceUS: string;
  PriceCAD: string;
  CompareAtPriceCAD: string;
}

export type CsvRow =
  | BasePriceRowCAD
  | BasePriceRowUS
  | BasePriceRowBoth
  | ActualPriceRowCAD
  | ActualPriceRowUS
  | ActualPriceRowBoth;

// Internal normalized representation after parsing
export interface PricingUpdate {
  sku: string;
  priceCAD?: number;
  compareAtPriceCAD?: number;
  priceUS?: number;
  compareAtPriceUS?: number;
}

// Result tracking per SKU
export interface UpdateResult {
  sku: string;
  success: boolean;
  error?: string;
  variantId?: string;
}

// Variant match from Shopify
export interface VariantMatch {
  variantId: string;
  productId: string;
  sku: string;
  price: string;
  compareAtPrice: string | null;
}

// Batch progress response
export interface BatchProgress {
  status: string;
  totalRows: number;
  processedRows: number;
  failedRows: number;
  currentBatch: number;
  totalBatches: number;
  errorLog: string | null;
}
