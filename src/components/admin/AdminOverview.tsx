import React, { useEffect, useState } from 'react';
import { 
  ShoppingBag, 
  Eye, 
  ExternalLink, 
  Users, 
  TrendingUp, 
  PlusCircle, 
  ArrowRight,
  MousePointerClick,
  Clock,
  RotateCcw,
  Send,
  X
} from 'lucide-react';
import { Product } from '../../types/product';
import { AnalyticsSummary } from '../../types/analytics';
import { productService } from '../../services/productService';
import { analyticsService } from '../../services/analyticsService';

interface AdminOverviewProps {
  onNavigateToProducts: () => void;
  onOpenAddProduct: () => void;
  onNotify?: (msg: string, type?: 'success' | 'error') => void;
}

export const AdminOverview: React.FC<AdminOverviewProps> = ({
  onNavigateToProducts,
  onOpenAddProduct,
  onNotify,
}) => {
  const [products, setProducts] = useState<Product[]>(
    () => productService.getCachedProducts({}, true) ?? []
  );
  const [summary, setSummary] = useState<AnalyticsSummary | null>(
    () => analyticsService.getCachedSummary('today')
  );
  const [isLoading, setIsLoading] = useState<boolean>(
    () =>
      productService.getCachedProducts({}, true) === null ||
      analyticsService.getCachedSummary('today') === null
  );
  const [showClearConfirm, setShowClearConfirm] = useState(false);
  const [isSendingReport, setIsSendingReport] = useState(false);

  const loadData = async (silent = false, forceRefresh = false) => {
    if (!silent) {
      const hasCachedProducts = productService.getCachedProducts({}, true) !== null;
      const hasCachedSummary = analyticsService.getCachedSummary('today') !== null;
      if (!hasCachedProducts || !hasCachedSummary) {
        setIsLoading(true);
      }
    }

    try {
      const [prodList, analyticsSummary] = await Promise.all([
        productService.getProducts({}, true, forceRefresh),
        analyticsService.getSummary('today', forceRefresh), // Strictly today's 24-hr metrics (EOD reset)
      ]);
      setProducts(prodList);
      setSummary(analyticsSummary);
    } catch (err) {
      console.error('Failed to load admin overview data:', err);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClearTodayCounts = () => {
    setShowClearConfirm(true);
  };

  const confirmClearTodayCounts = () => {
    analyticsService.clearTodayCounts();
    setSummary({
      totalVisits: 0,
      uniqueVisitors: 0,
      totalProductViews: 0,
      totalProductClicks: 0,
      totalAffiliateClicks: 0,
      clickThroughRate: 0,
    });
    setShowClearConfirm(false);
    onNotify?.("Today's activity counts have been reset to 0.", 'success');
  };

  const handleSendDailyReportNow = async () => {
    if (isSendingReport) return;
    setIsSendingReport(true);
    try {
      const result = await analyticsService.sendDailyReportNow();
      onNotify?.(
        result.message || 'Daily report processed.',
        'success'
      );
    } catch (err: any) {
      onNotify?.(
        err?.message || 'Failed to send daily report to Telegram.',
        'error'
      );
    } finally {
      setIsSendingReport(false);
    }
  };

  useEffect(() => {
    if (!showClearConfirm) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowClearConfirm(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [showClearConfirm]);

  useEffect(() => {
    let cancelled = false;
    let midnightTimer: number | undefined;

    const cachedProducts = productService.getCachedProducts({}, true);
    const cachedSummary = analyticsService.getCachedSummary('today');
    if (cachedProducts !== null && cachedSummary !== null) {
      setProducts(cachedProducts);
      setSummary(cachedSummary);
      setIsLoading(false);
    } else {
      loadData(false, false);
    }

    // Automatically roll over Today's Activity counters at local midnight without deleting history
    const scheduleMidnightRefresh = () => {
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        2
      );
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
      midnightTimer = window.setTimeout(() => {
        if (!cancelled) {
          loadData(false, true);
          scheduleMidnightRefresh();
        }
      }, delay);
    };
    scheduleMidnightRefresh();

    const unsubProducts = productService.subscribe(() => {
      if (!cancelled) loadData(true, false);
    });

    // Silently refresh counts in background when tab regains focus or when an affiliate click is logged
    const handleSilentRefresh = () => {
      if (!cancelled) loadData(true, true);
    };
    window.addEventListener('focus', handleSilentRefresh);
    window.addEventListener('nexora_affiliate_click_updated', handleSilentRefresh);
    return () => {
      cancelled = true;
      if (midnightTimer !== undefined) window.clearTimeout(midnightTimer);
      unsubProducts();
      window.removeEventListener('focus', handleSilentRefresh);
      window.removeEventListener('nexora_affiliate_click_updated', handleSilentRefresh);
    };
  }, []);

  return (
    <div className="space-y-6">
      {/* Top Banner */}
      <div className="bg-white p-4 sm:p-6 rounded-2xl border border-nexora-border/70 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="font-serif text-xl sm:text-2xl font-bold text-nexora-charcoal">
            Nexora Admin Hub
          </h2>
          <p className="text-xs text-nexora-muted mt-1 leading-relaxed">
            Real-time management for catalog discovery, Meesho affiliate links, and traffic analytics.
          </p>
        </div>
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 sm:gap-3 w-full sm:w-auto">
          <button
            type="button"
            onClick={onOpenAddProduct}
            className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2.5 bg-nexora-primary hover:bg-black text-white text-xs font-bold uppercase tracking-wider rounded-lg shadow-sm transition-all cursor-pointer touch-manipulation"
          >
            <PlusCircle className="w-4 h-4 shrink-0" />
            <span>Add Product</span>
          </button>
          <button
            type="button"
            onClick={onNavigateToProducts}
            className="flex-1 sm:flex-initial flex items-center justify-center gap-2 px-3.5 sm:px-4 py-2.5 bg-nexora-warmWhite hover:bg-nexora-beige text-nexora-charcoal text-xs font-bold uppercase tracking-wider rounded-lg border border-nexora-border transition-all cursor-pointer touch-manipulation"
          >
            <ShoppingBag className="w-4 h-4 shrink-0" />
            <span>Manage Catalog</span>
          </button>
        </div>
      </div>

      {/* Today's Live Metrics */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-1.5 text-xs font-bold text-nexora-charcoal">
            <Clock className="w-3.5 h-3.5 text-amber-600" />
            <span>Today&apos;s Activity</span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleSendDailyReportNow}
              disabled={isSendingReport}
              className="flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-sky-700 hover:text-sky-800 bg-sky-50 hover:bg-sky-100 border border-sky-200 rounded-lg shadow-2xs transition-all cursor-pointer disabled:opacity-60"
              title="Send today's live IST analytics report to Telegram now"
            >
              <Send className={`w-3 h-3 ${isSendingReport ? 'animate-pulse' : ''}`} />
              <span>{isSendingReport ? 'Sending...' : 'Send Daily Report Now'}</span>
            </button>
            <button
              type="button"
              onClick={handleClearTodayCounts}
              className="flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-nexora-muted hover:text-red-600 bg-white hover:bg-red-50 border border-nexora-border/80 hover:border-red-200 rounded-lg shadow-2xs transition-all cursor-pointer"
              title="Clear today's visit, view, and link click counts to 0"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Clear Count</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 md:gap-4">
          {/* 1. Today's Total Visits */}
          <div className="bg-white p-4 rounded-xl border border-nexora-border/70 shadow-sm relative overflow-hidden">
            <div className="flex items-center justify-between text-nexora-muted mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Today's Visits</span>
              <TrendingUp className="w-4 h-4 text-blue-600" />
            </div>
            <div className="text-2xl font-bold text-nexora-charcoal">
              {isLoading && summary === null ? (
                <span className="inline-block h-7 w-10 bg-nexora-beige/80 rounded animate-pulse align-middle" />
              ) : (
                summary?.totalVisits ?? 0
              )}
            </div>
            <div className="text-[10px] text-nexora-muted mt-1">
              Sessions today
            </div>
          </div>

          {/* 2. Today's Unique Visitors */}
          <div className="bg-white p-4 rounded-xl border border-nexora-border/70 shadow-sm relative overflow-hidden">
            <div className="flex items-center justify-between text-nexora-muted mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Unique Visitors</span>
              <Users className="w-4 h-4 text-indigo-600" />
            </div>
            <div className="text-2xl font-bold text-nexora-charcoal">
              {isLoading && summary === null ? (
                <span className="inline-block h-7 w-10 bg-nexora-beige/80 rounded animate-pulse align-middle" />
              ) : (
                summary?.uniqueVisitors ?? 0
              )}
            </div>
            <div className="text-[10px] text-nexora-muted mt-1">
              Devices today
            </div>
          </div>

          {/* 3. Today's Product Views */}
          <div className="bg-white p-4 rounded-xl border border-nexora-border/70 shadow-sm relative overflow-hidden">
            <div className="flex items-center justify-between text-nexora-muted mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Product Views</span>
              <Eye className="w-4 h-4 text-amber-600" />
            </div>
            <div className="text-2xl font-bold text-nexora-charcoal">
              {isLoading && summary === null ? (
                <span className="inline-block h-7 w-10 bg-nexora-beige/80 rounded animate-pulse align-middle" />
              ) : (
                summary?.totalProductViews ?? 0
              )}
            </div>
            <div className="text-[10px] text-nexora-muted mt-1">
              Detail hits today
            </div>
          </div>

          {/* 4. Today's Link Clicks (Affiliate Outbound) */}
          <div className="bg-white p-4 rounded-xl border border-pink-200/90 shadow-sm relative overflow-hidden bg-gradient-to-br from-white to-pink-50/40">
            <div className="flex items-center justify-between text-pink-700 mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider">Today's Link Clicks</span>
              <MousePointerClick className="w-4 h-4 text-pink-600" />
            </div>
            <div className="text-2xl font-bold text-pink-700">
              {isLoading && summary === null ? (
                <span className="inline-block h-7 w-10 bg-pink-100 rounded animate-pulse align-middle" />
              ) : (
                summary?.totalAffiliateClicks ?? 0
              )}
            </div>
            <div className="text-[10px] text-pink-600 mt-1">
              Affiliate clicks today
            </div>
          </div>
        </div>
      </div>

      {/* Recent Catalog Preview Table */}
      <div className="bg-white rounded-2xl border border-nexora-border/70 shadow-sm overflow-hidden">
        <div className="p-5 border-b border-nexora-border flex items-center justify-between">
          <div>
            <h3 className="font-serif text-lg font-bold text-nexora-charcoal">
              Recent Products In Catalog
            </h3>
            <p className="text-xs text-nexora-muted">
              Recently added fashion pieces.
            </p>
          </div>
          <button
            onClick={onNavigateToProducts}
            className="text-xs font-semibold uppercase tracking-wider text-nexora-primary hover:text-black flex items-center gap-1"
          >
            <span>Manage All Products</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="overflow-x-auto no-scrollbar">
          <table className="w-full text-left text-xs">
            <thead className="bg-nexora-warmWhite text-nexora-muted uppercase tracking-wider text-[10px] border-b border-nexora-border">
              <tr>
                <th className="py-3 px-4">Product</th>
                <th className="py-3 px-4">Category</th>
                <th className="py-3 px-4">Meesho Link</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-nexora-border/50">
              {isLoading && products.length === 0 && (
                Array.from({ length: 4 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-3">
                        <div className="w-10 h-12 bg-nexora-beige rounded shrink-0" />
                        <div className="h-3.5 w-32 bg-nexora-beige rounded" />
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="h-3.5 w-20 bg-nexora-beige rounded" />
                    </td>
                    <td className="py-3 px-4">
                      <div className="h-3.5 w-24 bg-nexora-beige rounded" />
                    </td>
                  </tr>
                ))
              )}
              {products.slice(0, 5).map((p) => (
                <tr key={p.id} className="hover:bg-nexora-warmWhite/50">
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-3">
                      <img
                        src={p.images[0] || 'https://images.unsplash.com/photo-1490481651871-ab68de25d43d?w=200'}
                        alt={p.name}
                        loading="lazy"
                        decoding="async"
                        className="w-10 h-12 object-cover rounded border border-nexora-border"
                      />
                      <div>
                        <span className="font-medium text-nexora-charcoal block line-clamp-1">
                          {p.name}
                        </span>
                      </div>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-nexora-charcoal font-medium">
                    {p.category}
                  </td>
                  <td className="py-3 px-4">
                    <a
                      href={p.affiliate_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-pink-600 hover:text-pink-700 flex items-center gap-1 font-semibold"
                      onClick={() => {
                        analyticsService.trackEvent('affiliate_click', p.id).catch(() => {});
                      }}
                    >
                      <span>Affiliate Link</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Clear Today's Counts Confirmation Modal */}
      {showClearConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm animate-fade-in"
          onClick={() => setShowClearConfirm(false)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="clear-counts-title"
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-nexora-border space-y-5 animate-slide-up relative"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-rose-50 border border-rose-200/80 flex items-center justify-center shrink-0 text-rose-600 shadow-2xs">
                  <RotateCcw className="w-5 h-5" />
                </div>
                <div>
                  <h3
                    id="clear-counts-title"
                    className="font-serif text-lg font-bold text-nexora-charcoal leading-tight"
                  >
                    Clear Today&apos;s Counts?
                  </h3>
                  <p className="text-[11px] text-nexora-muted mt-0.5">
                    Start a fresh tracking window from right now
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="p-1.5 rounded-full text-nexora-muted hover:text-black hover:bg-nexora-warmWhite transition-colors cursor-pointer"
                aria-label="Close confirmation"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Description & Current Snapshot */}
            <div className="space-y-3">
              <p className="text-xs text-nexora-muted leading-relaxed">
                This will reset all of today&apos;s displayed activity counters to <strong className="text-nexora-charcoal">0</strong> so you can measure new traffic from this moment onward.
              </p>

              <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-nexora-warmWhite border border-nexora-border/70 text-[11px]">
                <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-white border border-nexora-border/50">
                  <span className="text-nexora-muted">Visits</span>
                  <span className="font-bold text-nexora-charcoal">{summary?.totalVisits ?? 0} &rarr; 0</span>
                </div>
                <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-white border border-nexora-border/50">
                  <span className="text-nexora-muted">Visitors</span>
                  <span className="font-bold text-nexora-charcoal">{summary?.uniqueVisitors ?? 0} &rarr; 0</span>
                </div>
                <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-white border border-nexora-border/50">
                  <span className="text-nexora-muted">Views</span>
                  <span className="font-bold text-nexora-charcoal">{summary?.totalProductViews ?? 0} &rarr; 0</span>
                </div>
                <div className="flex items-center justify-between px-2 py-1 rounded-lg bg-white border border-pink-200/80">
                  <span className="text-pink-700">Link Clicks</span>
                  <span className="font-bold text-pink-700">{summary?.totalAffiliateClicks ?? 0} &rarr; 0</span>
                </div>
              </div>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowClearConfirm(false)}
                className="px-4 py-2 rounded-xl border border-nexora-border bg-white hover:bg-nexora-warmWhite text-xs font-semibold text-nexora-charcoal transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmClearTodayCounts}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 active:scale-[0.98] text-white text-xs font-bold shadow-sm transition-all cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Yes, Clear Counts</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
