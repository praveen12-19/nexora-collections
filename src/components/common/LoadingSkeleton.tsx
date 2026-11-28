import React from 'react';

export const ProductCardSkeleton: React.FC = () => {
  return (
    <div className="bg-white rounded-lg overflow-hidden border border-nexora-border/60 animate-pulse flex flex-col justify-between">
      <div className="aspect-[3/4] bg-nexora-beige/70" />
      <div className="p-3 md:p-4 space-y-2.5">
        <div className="h-2.5 w-1/3 bg-nexora-beige rounded" />
        <div className="space-y-1.5">
          <div className="h-3.5 w-4/5 bg-nexora-beige rounded" />
          <div className="h-3.5 w-3/5 bg-nexora-beige rounded" />
        </div>
        <div className="h-4 w-1/3 bg-nexora-beige rounded pt-1" />
        <div className="pt-2 border-t border-nexora-border/40">
          <div className="h-8 w-full bg-nexora-beige rounded-md" />
        </div>
      </div>
    </div>
  );
};

export const ProductGridSkeleton: React.FC<{ count?: number }> = ({ count = 8 }) => {
  return (
    <div
      className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 md:gap-6"
      aria-busy="true"
      aria-label="Loading products"
    >
      {Array.from({ length: count }).map((_, i) => (
        <ProductCardSkeleton key={i} />
      ))}
    </div>
  );
};

export const ProductDetailsSkeleton: React.FC = () => {
  return (
    <div
      className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 md:py-12 space-y-12 animate-pulse"
      aria-busy="true"
      aria-label="Loading product details"
    >
      <div className="h-4 w-32 bg-nexora-beige rounded" />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-8 lg:gap-14 items-start">
        <div className="aspect-[3/4] max-h-[600px] w-full bg-nexora-beige/70 rounded-xl border border-nexora-border/60" />
        <div className="space-y-6">
          <div className="h-4 w-28 bg-nexora-beige rounded" />
          <div className="space-y-2">
            <div className="h-8 w-4/5 bg-nexora-beige rounded" />
            <div className="h-8 w-3/5 bg-nexora-beige rounded" />
          </div>
          <div className="h-20 w-full bg-nexora-beige/70 rounded-xl" />
          <div className="space-y-2">
            <div className="h-3 w-24 bg-nexora-beige rounded" />
            <div className="h-4 w-full bg-nexora-beige rounded" />
            <div className="h-4 w-5/6 bg-nexora-beige rounded" />
            <div className="h-4 w-2/3 bg-nexora-beige rounded" />
          </div>
          <div className="h-12 w-full bg-nexora-beige rounded-xl" />
        </div>
      </div>
    </div>
  );
};
