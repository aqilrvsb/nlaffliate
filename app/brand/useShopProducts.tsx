"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import type { ProductOpt } from "@/lib/adsCreate";
import { useT, useText } from "@/lib/lang";
import { getJson } from "./gmvCreate";

type Page = { products: ProductOpt[]; page: number; total_page: number; total: number | null };

/**
 * The shop's products for GMV Max pickers (Cipta Kempen, Batch Cipta): the first load (up to 300, best sellers
 * first) plus every further page on "Muat lagi", plus a search over ALL of the shop's products on TikTok
 * (name, or an exact SPU ID) while the person types — so a product past the first 300 can still be found.
 * Products found or loaded later are kept (a picked product never disappears from the list).
 */
export function useShopProducts(
  adv: string, storeId: string,
  first: { products?: ProductOpt[]; products_total_page?: number; products_total?: number | null } | null,
  q: string,
) {
  const [extra, setExtra] = useState<ProductOpt[]>([]);
  const [pages, setPages] = useState(0);
  const [totalPage, setTotalPage] = useState(1);
  const [total, setTotal] = useState<number | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreErr, setMoreErr] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [found, setFound] = useState<string[] | null>(null);
  const key = useRef("");

  // A new shop (or a fresh first load) starts afresh.
  useEffect(() => {
    key.current = `${adv}|${storeId}|${Date.now()}`;
    setExtra([]); setMoreErr(""); setFound(null); setSearchBusy(false); setMoreBusy(false);
    const tp = Math.max(1, Number(first?.products_total_page ?? 1) || 1);
    setTotalPage(tp);
    setPages(Math.min(3, tp));
    setTotal(first?.products_total ?? (first?.products ? first.products.length : null));
  }, [adv, storeId, first]);

  const url = (page: number, keyword: string) =>
    `/api/brand/ads/gmv/create?part=products&advertiser_id=${encodeURIComponent(adv)}&store_id=${encodeURIComponent(storeId)}&type=PRODUCT&page=${page}${keyword ? `&keyword=${encodeURIComponent(keyword)}` : ""}`;

  const add = (list: ProductOpt[]) => setExtra((xs) => {
    const have = new Set(xs.map((p) => p.spu));
    return [...xs, ...list.filter((p) => !have.has(p.spu))];
  });

  const canMore = pages < totalPage;
  const loadMore = useCallback(async () => {
    if (!adv || !storeId || moreBusy || pages >= totalPage) return;
    const k = key.current;
    setMoreBusy(true); setMoreErr("");
    try {
      const d = await getJson<Page>(url(pages + 1, ""));
      if (key.current !== k) return;
      add(d.products);
      setPages(d.page);
      setTotalPage(d.total_page);
      if (d.total != null) setTotal(d.total);
    } catch (e: any) {
      if (key.current === k) setMoreErr(String(e?.message || "error"));
    } finally {
      if (key.current === k) setMoreBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adv, storeId, moreBusy, pages, totalPage]);

  // Search the whole shop (only needed while some pages are still unloaded); debounced, last query wins.
  const s = q.trim();
  useEffect(() => {
    setFound(null);
    if (!adv || !storeId || !first || s.length < 2 || pages >= totalPage) { setSearchBusy(false); return; }
    const k = key.current;
    let gone = false;
    setSearchBusy(true);
    const tm = setTimeout(() => {
      getJson<Page>(url(1, s))
        .then((d) => { if (!gone && key.current === k) { add(d.products); setFound(d.products.map((p) => p.spu)); } })
        .catch(() => { /* the loaded list is still filtered locally */ })
        .finally(() => { if (!gone && key.current === k) setSearchBusy(false); });
    }, 450);
    return () => { gone = true; clearTimeout(tm); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adv, storeId, first, s, pages >= totalPage]);

  const products = useMemo(() => {
    const base = first?.products ?? [];
    const have = new Set(base.map((p) => p.spu));
    return [...base, ...extra.filter((p) => !have.has(p.spu))];
  }, [first, extra]);

  /** Local filter (title / SPU) + whatever the shop search returned for the same query. */
  const match = useCallback((p: ProductOpt) => {
    const x = s.toLowerCase();
    return !x || p.title.toLowerCase().includes(x) || p.spu.includes(x) || (found?.includes(p.spu) ?? false);
  }, [s, found]);

  return { products, match, canMore, loadMore, moreBusy, moreErr, searchBusy, loaded: products.length, total };
}

/** Under a product list: how many of the shop's products are loaded, "Muat lagi", and the shop-search state. */
export function ShopProductsMore({ shop }: { shop: ReturnType<typeof useShopProducts> }) {
  const t = useT();
  const tx = useText();
  if (!shop.canMore && !shop.searchBusy && !shop.moreErr) {
    return shop.total != null && shop.total > 0
      ? <p className="text-[11px] text-muted-fg">{t("Semua {n} produk dimuatkan.", { n: shop.loaded })}</p>
      : null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-fg" aria-live="polite">
      {shop.searchBusy && <span className="inline-flex items-center gap-1"><Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />{t("Mencari dalam semua produk kedai…")}</span>}
      {shop.canMore && (
        <>
          <span>{shop.total != null ? t("{a} daripada {b} produk dimuatkan.", { a: shop.loaded, b: shop.total }) : t("{n} produk dimuatkan.", { n: shop.loaded })}</span>
          <button type="button" className="btn-ghost !px-2 !py-1 text-xs" disabled={shop.moreBusy} onClick={() => void shop.loadMore()}>
            {shop.moreBusy ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> : <ChevronDown className="h-3 w-3" aria-hidden="true" />}{t("Muat lagi")}
          </button>
        </>
      )}
      {shop.moreErr && <span className="text-red-700" role="alert">{tx(shop.moreErr)}</span>}
    </div>
  );
}
