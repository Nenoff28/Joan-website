/** One rule for "this product needs work", used by the admin dashboard counts and by the products list filter. */
type QualityFields = { sku?: string | null; price?: string | null; features: readonly unknown[] };

export function productQualityIssues(product: QualityFields) {
  return [!product.sku ? "Липсва код" : null, !product.price ? "Липсва цена" : null, product.features.length === 0 ? "Липсват характеристики" : null].filter((item): item is string => Boolean(item));
}
