import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { HeartHandshake, ArrowRight } from 'lucide-react';
import { Product } from '../types/product';
import { productService } from '../services/productService';
import { ProductCard } from '../components/product/ProductCard';
import { ProductGridSkeleton } from '../components/common/LoadingSkeleton';

function filterCouplesProducts(list: Product[]): Product[] {
  return list.filter(
    (p) =>
      p.gender === 'couples' ||
      p.gender === 'unisex' ||
      p.category.toLowerCase().includes('couple') ||
      p.name.toLowerCase().includes('couple')
  );
}

export const Collections: React.FC = () => {
  const [refreshTick, setRefreshTick] = useState(0);
  const [products, setProducts] = useState<Product[]>(() => {
    const cached = productService.getCachedProducts();
    return cached ? filterCouplesProducts(cached) : [];
  });
  const [isLoading, setIsLoading] = useState<boolean>(
    () => productService.getCachedProducts() === null
  );

  useEffect(() => {
    return productService.subscribe(() => {
      setRefreshTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const cached = productService.getCachedProducts();

    if (cached !== null) {
      setProducts(filterCouplesProducts(cached));
      setIsLoading(false);
      return () => {
        cancelled = true;
      };
    }

    setIsLoading(true);

    productService
      .getProducts()
      .then((list) => {
        if (!cancelled) {
          setProducts(filterCouplesProducts(list));
          setIsLoading(false);
        }
      })
      .catch((err) => {
        console.error('Failed to load couples collection products:', err);
        if (!cancelled) {
          setIsLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  // Skeleton loading state
  if (isLoading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 md:py-12 min-h-[70vh]">
        <ProductGridSkeleton count={8} />
      </div>
    );
  }

  // If no products have been added yet, display an elegant Coming Soon state
  if (products.length === 0) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center px-4 sm:px-6 lg:px-8 py-12 md:py-20 relative overflow-hidden">
        {/* Subtle decorative background glow */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-80 sm:w-96 h-80 sm:h-96 bg-amber-100/50 rounded-full blur-3xl pointer-events-none -z-10" />

        <div className="max-w-xl mx-auto text-center relative z-10">
          {/* Icon Badge */}
          <div className="w-16 h-16 sm:w-20 sm:h-20 mx-auto mb-6 rounded-2xl bg-gradient-to-br from-amber-50 to-amber-100/70 border border-amber-200/80 shadow-sm flex items-center justify-center text-amber-600 transition-transform duration-300 hover:scale-105">
            <HeartHandshake className="w-8 h-8 sm:w-10 sm:h-10 text-amber-600" />
          </div>

          {/* Heading */}
          <h1 className="font-serif text-3xl sm:text-4xl md:text-5xl font-bold text-nexora-charcoal tracking-tight leading-tight">
            Couples Collection
          </h1>

          {/* Subheading / Status */}
          <p className="mt-2 text-lg sm:text-xl font-serif text-amber-600 font-semibold tracking-wide">
            Coming Soon
          </p>

          {/* Decorative Divider */}
          <div className="w-16 h-0.5 bg-gradient-to-r from-transparent via-amber-400 to-transparent mx-auto my-4" />

          {/* Description Copy */}
          <p className="text-sm sm:text-base text-nexora-muted font-light leading-relaxed max-w-md mx-auto">
            We are handpicking matching ethnic sets, coordinated festive wear, and special celebration ensembles for couples. Stay tuned for the grand unveil!
          </p>

          {/* Action CTAs */}
          <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3 sm:gap-4 w-full max-w-xs sm:max-w-none mx-auto">
            <Link
              to="/women"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 sm:py-3 rounded-xl bg-nexora-primary text-white text-xs sm:text-sm font-semibold tracking-wider uppercase hover:bg-neutral-800 active:scale-[0.98] transition-all duration-200 shadow-sm hover:shadow-md"
            >
              Explore Women's Wear
              <ArrowRight className="w-4 h-4" />
            </Link>

            <Link
              to="/men"
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 sm:py-3 rounded-xl bg-nexora-primary text-white text-xs sm:text-sm font-semibold tracking-wider uppercase hover:bg-neutral-800 active:scale-[0.98] transition-all duration-200 shadow-sm hover:shadow-md"
            >
              Explore Men's Wear
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // When products are added by admin, display them in a clean modern grid
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 md:py-12 min-h-[70vh]">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6">
        {products.map((p) => (
          <ProductCard
            key={p.id}
            product={p}
          />
        ))}
      </div>
    </div>
  );
};
