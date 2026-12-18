/** Cart state is local, persistent, and intentionally separate from the future OpenCart/Zeron order backend. */
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { MAX_ITEM_QUANTITY } from "@shared/cart";
import { onStorageKeyChange, persistIfChanged, readStorage } from "@/lib/safeStorage";
export type CartLine = { slug: string; quantity: number };
export type SlugMigration = { from: string; to: string };

export function normalizeCartLines(items: CartLine[], migrations: SlugMigration[]) {
  const replacements = new Map(migrations.filter((migration) => migration.from && migration.to && migration.from !== migration.to).map((migration) => [migration.from, migration.to]));
  if (!replacements.size) return items;
  const normalized = new Map<string, number>();
  for (const item of items) {
    const slug = replacements.get(item.slug) ?? item.slug;
    normalized.set(slug, Math.min((normalized.get(slug) ?? 0) + item.quantity, MAX_ITEM_QUANTITY));
  }
  const next = Array.from(normalized, ([slug, quantity]) => ({ slug, quantity }));
  return next.length === items.length && next.every((item, index) => item.slug === items[index]?.slug && item.quantity === items[index]?.quantity) ? items : next;
}

type CartContextValue = {
  items: CartLine[];
  count: number;
  addItem: (slug: string, quantity?: number) => void;
  setQuantity: (slug: string, quantity: number) => void;
  removeItem: (slug: string) => void;
  normalizeSlugs: (migrations: SlugMigration[]) => void;
  clearCart: () => void;
};

const CART_STORAGE_KEY = "joan-cart";
const CartContext = createContext<CartContextValue | null>(null);

function readCart(): CartLine[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = JSON.parse(readStorage(CART_STORAGE_KEY) ?? "[]");
    if (!Array.isArray(stored)) return [];
    return stored.flatMap((item) => typeof item?.slug === "string" && Number.isFinite(item?.quantity) && item.quantity > 0 ? [{ slug: item.slug, quantity: Math.min(Math.floor(item.quantity), MAX_ITEM_QUANTITY) }] : []);
  } catch {
    return [];
  }
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartLine[]>([]);
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => { setItems(readCart()); setHydrated(true); }, []);
  useEffect(() => { if (hydrated) persistIfChanged(CART_STORAGE_KEY, JSON.stringify(items)); }, [hydrated, items]);
  // Another tab changed the cart: take its version instead of overwriting it with this tab's older copy.
  useEffect(() => onStorageKeyChange(CART_STORAGE_KEY, () => setItems(readCart())), []);

  const addItem = useCallback((slug: string, quantity = 1) => {
    const safeQuantity = Math.max(1, Math.min(Math.floor(quantity) || 1, MAX_ITEM_QUANTITY));
    setItems((current) => {
      const existing = current.find((item) => item.slug === slug);
      return existing ? current.map((item) => item.slug === slug ? { ...item, quantity: Math.min(item.quantity + safeQuantity, MAX_ITEM_QUANTITY) } : item) : [...current, { slug, quantity: safeQuantity }];
    });
  }, []);

  const setQuantity = useCallback((slug: string, quantity: number) => {
    setItems((current) => quantity < 1 ? current.filter((item) => item.slug !== slug) : current.map((item) => item.slug === slug ? { ...item, quantity: Math.min(Math.floor(quantity), MAX_ITEM_QUANTITY) } : item));
  }, []);

  const removeItem = useCallback((slug: string) => setItems((current) => current.filter((item) => item.slug !== slug)), []);
  const normalizeSlugs = useCallback((migrations: SlugMigration[]) => setItems((current) => normalizeCartLines(current, migrations)), []);
  const clearCart = useCallback(() => setItems([]), []);
  const count = useMemo(() => items.reduce((total, item) => total + item.quantity, 0), [items]);
  const value = useMemo(() => ({ items, count, addItem, setQuantity, removeItem, normalizeSlugs, clearCart }), [items, count, addItem, setQuantity, removeItem, normalizeSlugs, clearCart]);

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const context = useContext(CartContext);
  if (!context) throw new Error("useCart must be used within CartProvider");
  return context;
}
