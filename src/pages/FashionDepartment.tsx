import React, { useState, useEffect } from 'react';
import { Product } from '../types/product';
import { productService } from '../services/productService';
import { ProductCard } from '../components/product/ProductCard';
import { ProductGridSkeleton } from '../components/common/LoadingSkeleton';

interface FashionDepartmentProps {
  gender: 'men' | 'women';
}

export const FashionDepartment: React.FC<FashionDepartmentProps> = ({ gender }) => {
  const [refreshTick, setRefreshTick] = useState(0);
  const [fetchState, setFetchState] = useState<{
    gender: 'men' | 'women';
    products: Product[];
    isLoading: boolean;
  }>(() => {
    const cached = productService.getCachedProducts({ gender });
    return {
      gender,
      products: cached ?? [],
      isLoading: cached === null,
    };
  });

  // Subscribe to cache invalidations (admin add/edit/delete)
  useEffect(() => {
    return productService.subscribe(() => {
      setRefreshTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const cached = productService.getCachedProducts({ gender });

    if (cached !== null) {
      setFetchState({ gender, products: cached, isLoading: false });
      return () => {
        cancelled = true;
      };
    }

    setFetchState({ gender, products: [], isLoading: true });

    productService
      .getProducts({ gender })
      .then((list) => {
        if (!cancelled) {
          setFetchState({ gender, products: list, isLoading: false });
        }
      })
      .catch((err) => {
        console.error(`Failed to load ${gender} products:`, err);
        if (!cancelled) {
          setFetchState({ gender, products: [], isLoading: false });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [gender, refreshTick]);

  // Resolve display state synchronously when gender changes to avoid wrong-category flash
  const isSynced = fetchState.gender === gender;
  const cachedForCurrent = isSynced ? null : productService.getCachedProducts({ gender });
  const products = isSynced ? fetchState.products : (cachedForCurrent ?? []);
  const isLoading = isSynced ? fetchState.isLoading : (cachedForCurrent === null);

  if (isLoading) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 md:py-12 min-h-[70vh]">
        <ProductGridSkeleton count={8} />
      </div>
    );
  }

  // If no products yet, keep the clean empty state
  if (products.length === 0) {
    return <div className="min-h-[70vh]" />;
  }

  // When products are added by admin, display them in a clean modern grid
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 md:py-12 min-h-[70vh]">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4 md:gap-6">
        {products.map((product) => (
          <ProductCard
            key={product.id}
            product={product}
          />
        ))}
      </div>
    </div>
  );
};
