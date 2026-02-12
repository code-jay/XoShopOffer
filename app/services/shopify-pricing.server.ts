import type { PricingUpdate, UpdateResult, VariantMatch } from "~/types/pricing";

// GraphQL query to find a variant by SKU
const VARIANT_BY_SKU_QUERY = `
  query variantBySku($query: String!) {
    productVariants(first: 5, query: $query) {
      edges {
        node {
          id
          sku
          price
          compareAtPrice
          product {
            id
          }
        }
      }
    }
  }
`;

// GraphQL mutation to bulk update variants on a product
const BULK_UPDATE_MUTATION = `
  mutation productVariantsBulkUpdate(
    $productId: ID!,
    $variants: [ProductVariantsBulkInput!]!
  ) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants {
        id
        price
        compareAtPrice
      }
      userErrors {
        field
        message
      }
    }
  }
`;

interface AdminApi {
  graphql: (query: string, options?: { variables?: Record<string, unknown> }) => Promise<Response>;
}

export async function findVariantBySku(
  admin: AdminApi,
  sku: string
): Promise<VariantMatch | null> {
  const response = await admin.graphql(VARIANT_BY_SKU_QUERY, {
    variables: { query: `sku:${sku}` },
  });
  const json: any = await response.json();
  const edges = json.data?.productVariants?.edges ?? [];

  if (edges.length === 0) return null;

  // Exact match check — Shopify search is prefix-based
  const exactMatch = edges.find((e: any) => e.node.sku === sku);
  if (!exactMatch) return null;

  const node = exactMatch.node;
  return {
    variantId: node.id,
    productId: node.product.id,
    sku: node.sku,
    price: node.price,
    compareAtPrice: node.compareAtPrice,
  };
}

export async function getVariantCurrentPrice(
  admin: AdminApi,
  variantId: string
): Promise<{ price: string; compareAtPrice: string | null } | null> {
  const query = `
    query getVariant($id: ID!) {
      productVariant(id: $id) {
        price
        compareAtPrice
      }
    }
  `;
  const response = await admin.graphql(query, {
    variables: { id: variantId },
  });
  const json: any = await response.json();
  const variant = json.data?.productVariant;
  if (!variant) return null;

  return {
    price: variant.price,
    compareAtPrice: variant.compareAtPrice,
  };
}

/**
 * Process a batch of pricing updates (up to 100 items).
 * Resolves SKUs to variant IDs, groups by product, and calls bulk update.
 */
export async function applyBatch(
  admin: AdminApi,
  updates: PricingUpdate[]
): Promise<UpdateResult[]> {
  const results: UpdateResult[] = [];

  // Step 1: Resolve all SKUs to variant IDs
  const resolved: Array<{
    update: PricingUpdate;
    match: VariantMatch;
  }> = [];

  for (const update of updates) {
    try {
      const match = await findVariantBySku(admin, update.sku);
      if (!match) {
        results.push({
          sku: update.sku,
          success: false,
          error: "SKU not found in Shopify",
        });
        continue;
      }
      resolved.push({ update, match });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        sku: update.sku,
        success: false,
        error: `Lookup failed: ${message}`,
      });
    }
  }

  // Step 2: Group by productId
  const byProduct = new Map<
    string,
    Array<{ update: PricingUpdate; match: VariantMatch }>
  >();
  for (const item of resolved) {
    const pid = item.match.productId;
    if (!byProduct.has(pid)) byProduct.set(pid, []);
    byProduct.get(pid)!.push(item);
  }

  // Step 3: Execute one mutation per product
  for (const [productId, items] of byProduct) {
    const variantInputs = items.map(({ update, match }) => {
      const input: Record<string, string> = { id: match.variantId };

      // Use CAD as primary if available, otherwise US
      if (update.priceCAD !== undefined) {
        input.price = String(update.priceCAD);
      } else if (update.priceUS !== undefined) {
        input.price = String(update.priceUS);
      }

      if (update.compareAtPriceCAD !== undefined) {
        input.compareAtPrice = String(update.compareAtPriceCAD);
      } else if (update.compareAtPriceUS !== undefined) {
        input.compareAtPrice = String(update.compareAtPriceUS);
      }

      return input;
    });

    try {
      const response = await admin.graphql(BULK_UPDATE_MUTATION, {
        variables: { productId, variants: variantInputs },
      });
      const json: any = await response.json();
      const userErrors =
        json.data?.productVariantsBulkUpdate?.userErrors ?? [];

      if (userErrors.length > 0) {
        const errorMsg = userErrors
          .map((e: any) => e.message)
          .join("; ");
        for (const item of items) {
          results.push({
            sku: item.update.sku,
            success: false,
            variantId: item.match.variantId,
            error: errorMsg,
          });
        }
      } else {
        for (const item of items) {
          results.push({
            sku: item.update.sku,
            success: true,
            variantId: item.match.variantId,
          });
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      for (const item of items) {
        results.push({
          sku: item.update.sku,
          success: false,
          variantId: item.match.variantId,
          error: message,
        });
      }
    }
  }

  return results;
}

/**
 * Rollback prices from backup records.
 * Used when an offer expires or is cancelled.
 */
export async function rollbackPrices(
  admin: AdminApi,
  backups: Array<{
    variantId: string;
    sku: string;
    originalPrice: string;
    originalCompareAt: string | null;
  }>
): Promise<UpdateResult[]> {
  const results: UpdateResult[] = [];

  // We need productIds to call bulk update, so look up each variant
  const resolved: Array<{
    backup: (typeof backups)[0];
    productId: string;
  }> = [];

  for (const backup of backups) {
    try {
      const query = `
        query getVariantProduct($id: ID!) {
          productVariant(id: $id) {
            product { id }
          }
        }
      `;
      const response = await admin.graphql(query, {
        variables: { id: backup.variantId },
      });
      const json: any = await response.json();
      const productId = json.data?.productVariant?.product?.id;
      if (!productId) {
        results.push({
          sku: backup.sku,
          success: false,
          variantId: backup.variantId,
          error: "Variant not found for rollback",
        });
        continue;
      }
      resolved.push({ backup, productId });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({
        sku: backup.sku,
        success: false,
        variantId: backup.variantId,
        error: `Rollback lookup failed: ${message}`,
      });
    }
  }

  // Group by productId
  const byProduct = new Map<string, typeof resolved>();
  for (const item of resolved) {
    if (!byProduct.has(item.productId)) byProduct.set(item.productId, []);
    byProduct.get(item.productId)!.push(item);
  }

  for (const [productId, items] of byProduct) {
    const variantInputs = items.map(({ backup }) => {
      const input: Record<string, string | null> = {
        id: backup.variantId,
        price: backup.originalPrice,
        compareAtPrice: backup.originalCompareAt,
      };
      return input;
    });

    try {
      const response = await admin.graphql(BULK_UPDATE_MUTATION, {
        variables: { productId, variants: variantInputs },
      });
      const json: any = await response.json();
      const userErrors =
        json.data?.productVariantsBulkUpdate?.userErrors ?? [];

      if (userErrors.length > 0) {
        const errorMsg = userErrors
          .map((e: any) => e.message)
          .join("; ");
        for (const item of items) {
          results.push({
            sku: item.backup.sku,
            success: false,
            variantId: item.backup.variantId,
            error: errorMsg,
          });
        }
      } else {
        for (const item of items) {
          results.push({
            sku: item.backup.sku,
            success: true,
            variantId: item.backup.variantId,
          });
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      for (const item of items) {
        results.push({
          sku: item.backup.sku,
          success: false,
          variantId: item.backup.variantId,
          error: message,
        });
      }
    }
  }

  return results;
}
