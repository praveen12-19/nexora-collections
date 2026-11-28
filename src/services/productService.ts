import { supabase, isSupabaseConfigured } from './supabase';
import { Product, ProductFilterOptions } from '../types/product';
import { INITIAL_PRODUCTS } from '../data/initialProducts';

const LOCAL_STORAGE_PRODUCTS_KEY = 'nexora_catalog_v2';
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

type CacheListener = () => void;

const queryCache = new Map<string, CacheEntry<Product[]>>();
const inFlightQueries = new Map<string, Promise<Product[]>>();
const productByIdCache = new Map<string, CacheEntry<Product>>();
const inFlightById = new Map<string, Promise<Product | null>>();
const cacheListeners = new Set<CacheListener>();

function isFresh(timestamp: number): boolean {
  return Date.now() - timestamp < CACHE_TTL_MS;
}

function normalizeProduct(item: any): Product {
  return {
    ...item,
    id: String(item.id),
    price: Number(item.price ?? 0),
    original_price: item.original_price != null ? Number(item.original_price) : null,
    images: Array.isArray(item.images) ? item.images : JSON.parse(item.images || '[]'),
  };
}

function buildQueryCacheKey(options: ProductFilterOptions = {}, isAdmin = false): string {
  const scope = isAdmin ? 'admin' : 'public';
  const category = options.category && options.category !== 'All' ? options.category.trim().toLowerCase() : 'all';
  const gender = options.gender && options.gender !== 'all' ? options.gender : 'all';
  const search = options.search?.trim().toLowerCase() || '';
  const minPrice = options.minPrice !== undefined ? String(options.minPrice) : '';
  const maxPrice = options.maxPrice !== undefined ? String(options.maxPrice) : '';
  const featured = options.featured ? '1' : '0';
  const trending = options.trending ? '1' : '0';
  const sortBy = options.sortBy || 'newest';

  return `${scope}|cat=${category}|gen=${gender}|q=${search}|min=${minPrice}|max=${maxPrice}|feat=${featured}|trend=${trending}|sort=${sortBy}`;
}

function getFullCatalogCacheKey(isAdmin: boolean): string {
  return buildQueryCacheKey({}, isAdmin);
}

function filterAndSortProducts(
  source: Product[],
  options: ProductFilterOptions = {},
  isAdmin = false
): Product[] {
  let list = isAdmin ? [...source] : source.filter((p) => p.active);

  if (options.category && options.category !== 'All') {
    const targetCategory = options.category.toLowerCase();
    list = list.filter((p) => p.category.toLowerCase() === targetCategory);
  }

  if (options.gender && options.gender !== 'all') {
    list = list.filter((p) => p.gender === options.gender);
  }

  if (options.featured) {
    list = list.filter((p) => p.featured);
  }

  if (options.trending) {
    list = list.filter((p) => p.trending);
  }

  if (options.minPrice !== undefined) {
    list = list.filter((p) => p.price >= options.minPrice!);
  }

  if (options.maxPrice !== undefined) {
    list = list.filter((p) => p.price <= options.maxPrice!);
  }

  if (options.search && options.search.trim()) {
    const term = options.search.toLowerCase().trim();
    list = list.filter(
      (p) =>
        p.name.toLowerCase().includes(term) ||
        (p.description && p.description.toLowerCase().includes(term))
    );
  }

  if (options.sortBy === 'price-asc') {
    list.sort((a, b) => a.price - b.price);
  } else if (options.sortBy === 'price-desc') {
    list.sort((a, b) => b.price - a.price);
  } else {
    list.sort(
      (a, b) =>
        new Date(b.created_at || '').getTime() - new Date(a.created_at || '').getTime()
    );
  }

  return list;
}

function cacheProducts(cacheKey: string, products: Product[]): void {
  const now = Date.now();
  queryCache.set(cacheKey, { data: products, timestamp: now });

  for (const product of products) {
    if (product.active) {
      productByIdCache.set(String(product.id), { data: product, timestamp: now });
    }
  }
}

function notifyCacheListeners(): void {
  cacheListeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error('Product cache listener error:', err);
    }
  });
}

// Helper to determine next sequential integer ID starting from 1
function getNextSequentialId(products: Product[]): string {
  let maxId = 0;
  for (const p of products) {
    const num = parseInt(String(p.id), 10);
    if (!isNaN(num) && num > maxId) {
      maxId = num;
    }
  }
  return String(maxId + 1);
}

// Helper to get local stored products (used as local cache / fallback)
function getStoredProducts(): Product[] {
  try {
    // Clear legacy initial cache if present
    localStorage.removeItem('nexora_local_products');

    const data = localStorage.getItem(LOCAL_STORAGE_PRODUCTS_KEY);
    if (data) {
      const products: Product[] = JSON.parse(data);
      // Auto-migrate any legacy non-numeric UUIDs into sequential IDs starting from 1
      let hasLegacyId = false;
      for (const p of products) {
        if (!/^\d+$/.test(String(p.id))) {
          hasLegacyId = true;
          break;
        }
      }

      if (hasLegacyId && products.length > 0) {
        // Sort chronologically ascending to preserve order
        const sorted = [...products].sort(
          (a, b) => new Date(a.created_at || '').getTime() - new Date(b.created_at || '').getTime()
        );
        sorted.forEach((p, index) => {
          p.id = String(index + 1);
        });
        saveStoredProducts(sorted);
        return sorted;
      }

      return products;
    }
  } catch (err) {
    console.error('Failed to read local products:', err);
  }
  // Initialize with initial curated products (empty by default)
  localStorage.setItem(LOCAL_STORAGE_PRODUCTS_KEY, JSON.stringify(INITIAL_PRODUCTS));
  return INITIAL_PRODUCTS;
}

function saveStoredProducts(products: Product[]): void {
  try {
    localStorage.setItem(LOCAL_STORAGE_PRODUCTS_KEY, JSON.stringify(products));
  } catch (err) {
    console.error('Failed to save local products:', err);
  }
}

export const productService = {
  /**
   * Synchronously read cached products for an exact query (or derive from cached full catalog).
   * Returns null when not cached or expired.
   */
  getCachedProducts(options: ProductFilterOptions = {}, isAdmin = false): Product[] | null {
    const cacheKey = buildQueryCacheKey(options, isAdmin);
    const directEntry = queryCache.get(cacheKey);
    if (directEntry && isFresh(directEntry.timestamp)) {
      return directEntry.data;
    }

    // Derive instantaneously if the full catalog for this scope is already cached and fresh
    const fullKey = getFullCatalogCacheKey(isAdmin);
    if (cacheKey !== fullKey) {
      const fullEntry = queryCache.get(fullKey);
      if (fullEntry && isFresh(fullEntry.timestamp)) {
        const derived = filterAndSortProducts(fullEntry.data, options, isAdmin);
        queryCache.set(cacheKey, { data: derived, timestamp: fullEntry.timestamp });
        return derived;
      }
    }

    return null;
  },

  /**
   * Synchronously read a single product from the in-memory cache.
   */
  getCachedProductById(id: string): Product | null {
    const entry = productByIdCache.get(String(id));
    if (entry && isFresh(entry.timestamp)) {
      return entry.data;
    }
    return null;
  },

  /**
   * Invalidate all cached queries and notify mounted storefront subscribers.
   */
  invalidateCache(): void {
    queryCache.clear();
    inFlightQueries.clear();
    productByIdCache.clear();
    inFlightById.clear();
    notifyCacheListeners();
  },

  /**
   * Subscribe to cache invalidations (e.g. when admin adds, updates, or deletes a product).
   */
  subscribe(listener: CacheListener): () => void {
    cacheListeners.add(listener);
    return () => {
      cacheListeners.delete(listener);
    };
  },

  /**
   * Warm the category/admin cache in the background.
   */
  prefetchProducts(options: ProductFilterOptions = {}, isAdmin = false): void {
    if (this.getCachedProducts(options, isAdmin) !== null) {
      return;
    }
    this.getProducts(options, isAdmin).catch(() => {});
  },

  /**
   * Fetch all active products for the public website.
   * If isAdmin=true, also returns inactive products.
   */
  async getProducts(
    options: ProductFilterOptions = {},
    isAdmin = false,
    forceRefresh = false
  ): Promise<Product[]> {
    const cacheKey = buildQueryCacheKey(options, isAdmin);

    if (!forceRefresh) {
      const cached = this.getCachedProducts(options, isAdmin);
      if (cached !== null) {
        return cached;
      }

      const existingRequest = inFlightQueries.get(cacheKey);
      if (existingRequest) {
        return existingRequest;
      }
    }

    const fetchPromise = (async (): Promise<Product[]> => {
      if (isSupabaseConfigured()) {
        try {
          let query = supabase.from('products').select('*');

          if (!isAdmin) {
            query = query.eq('active', true);
          }

          if (options.category && options.category !== 'All') {
            query = query.eq('category', options.category);
          }

          if (options.gender && options.gender !== 'all') {
            query = query.eq('gender', options.gender);
          }

          if (options.featured) {
            query = query.eq('featured', true);
          }

          if (options.trending) {
            query = query.eq('trending', true);
          }

          if (options.minPrice !== undefined) {
            query = query.gte('price', options.minPrice);
          }

          if (options.maxPrice !== undefined) {
            query = query.lte('price', options.maxPrice);
          }

          if (options.search && options.search.trim()) {
            query = query.ilike('name', `%${options.search.trim()}%`);
          }

          if (options.sortBy === 'price-asc') {
            query = query.order('price', { ascending: true });
          } else if (options.sortBy === 'price-desc') {
            query = query.order('price', { ascending: false });
          } else {
            // Default newest
            query = query.order('created_at', { ascending: false });
          }

          const { data, error } = await query;
          if (!error && data) {
            // If Supabase returned items, return them formatted and cache
            if (data.length > 0) {
              const formatted = data.map(normalizeProduct);
              cacheProducts(cacheKey, formatted);
              return formatted;
            }

            // If Supabase returned 0 items, check if local browser storage has items from previous offline adds
            const localItems = getStoredProducts();
            if (localItems.length > 0) {
              // Trigger automatic sync to Supabase in the background
              this.syncLocalProductsToSupabase().catch(console.error);
              const filteredLocal = filterAndSortProducts(localItems, options, isAdmin);
              cacheProducts(cacheKey, filteredLocal);
              return filteredLocal;
            }

            cacheProducts(cacheKey, []);
            return [];
          }
          console.warn('Supabase fetch failed, falling back to local dataset:', error);
        } catch (err) {
          console.warn('Supabase error, using local fallback:', err);
        }
      }

      // Local / Offline fallback
      const list = filterAndSortProducts(getStoredProducts(), options, isAdmin);
      cacheProducts(cacheKey, list);
      return list;
    })();

    inFlightQueries.set(cacheKey, fetchPromise);

    try {
      return await fetchPromise;
    } finally {
      if (inFlightQueries.get(cacheKey) === fetchPromise) {
        inFlightQueries.delete(cacheKey);
      }
    }
  },

  /**
   * Get a single product by ID.
   */
  async getProductById(id: string): Promise<Product | null> {
    const normalizedId = String(id);
    const cached = this.getCachedProductById(normalizedId);
    if (cached) {
      return cached;
    }

    const existingRequest = inFlightById.get(normalizedId);
    if (existingRequest) {
      return existingRequest;
    }

    const fetchPromise = (async (): Promise<Product | null> => {
      if (isSupabaseConfigured()) {
        try {
          const { data, error } = await supabase
            .from('products')
            .select('*')
            .eq('id', normalizedId)
            .single();
          if (!error && data) {
            const product = normalizeProduct(data);
            productByIdCache.set(normalizedId, { data: product, timestamp: Date.now() });
            return product;
          }
        } catch (err) {
          console.warn('Supabase product by id error, falling back:', err);
        }
      }

      const localList = getStoredProducts();
      const found = localList.find((p) => String(p.id) === normalizedId) || null;
      if (found) {
        productByIdCache.set(normalizedId, { data: found, timestamp: Date.now() });
      }
      return found;
    })();

    inFlightById.set(normalizedId, fetchPromise);

    try {
      return await fetchPromise;
    } finally {
      if (inFlightById.get(normalizedId) === fetchPromise) {
        inFlightById.delete(normalizedId);
      }
    }
  },

  /**
   * Get related products based on category and gender.
   */
  async getRelatedProducts(currentProduct: Product, limit = 4): Promise<Product[]> {
    const all = await this.getProducts({
      gender: currentProduct.gender,
    });
    return all
      .filter((p) => String(p.id) !== String(currentProduct.id))
      .slice(0, limit);
  },

  /**
   * Create a new product.
   */
  async createProduct(productData: Omit<Product, 'id' | 'created_at' | 'updated_at'>): Promise<Product> {
    const localList = getStoredProducts();
    const nextId = getNextSequentialId(localList);

    const newProduct: Product = {
      ...productData,
      id: nextId,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase.from('products').insert({
          name: newProduct.name,
          description: newProduct.description,
          price: newProduct.price,
          original_price: newProduct.original_price,
          category: newProduct.category,
          gender: newProduct.gender,
          images: newProduct.images,
          affiliate_url: newProduct.affiliate_url,
          featured: newProduct.featured,
          trending: newProduct.trending,
          active: newProduct.active,
        }).select().single();

        if (error) {
          console.warn('Supabase createProduct failed, saving to local catalog fallback:', error);
        } else if (data) {
          const created = normalizeProduct(data);
          this.invalidateCache();
          return created;
        }
      } catch (err) {
        console.warn('Supabase error creating product, saving to local catalog fallback:', err);
      }
    }

    // Local fallback persistence
    localList.unshift(newProduct);
    saveStoredProducts(localList);
    this.invalidateCache();
    return newProduct;
  },

  /**
   * Update an existing product.
   */
  async updateProduct(id: string, updates: Partial<Product>): Promise<Product> {
    const updatedTimestamp = new Date().toISOString();

    if (isSupabaseConfigured()) {
      try {
        const { data, error } = await supabase
          .from('products')
          .update({
            ...updates,
            updated_at: updatedTimestamp,
          })
          .eq('id', id)
          .select()
          .single();

        if (error) {
          console.warn('Supabase updateProduct failed, updating local catalog fallback:', error);
        } else if (data) {
          const updated = normalizeProduct(data);
          this.invalidateCache();
          return updated;
        }
      } catch (err) {
        console.warn('Supabase error updating product, updating local catalog fallback:', err);
      }
    }

    // Local fallback update
    const localList = getStoredProducts();
    const index = localList.findIndex((p) => String(p.id) === String(id));
    if (index === -1) throw new Error('Product not found');

    localList[index] = {
      ...localList[index],
      ...updates,
      updated_at: updatedTimestamp,
    };
    saveStoredProducts(localList);
    this.invalidateCache();
    return localList[index];
  },

  /**
   * Delete a product.
   */
  async deleteProduct(id: string): Promise<boolean> {
    if (isSupabaseConfigured()) {
      try {
        const { error } = await supabase.from('products').delete().eq('id', id);
        if (error) {
          console.warn('Supabase deleteProduct failed, deleting from local catalog fallback:', error);
        } else {
          this.invalidateCache();
          return true;
        }
      } catch (err) {
        console.warn('Supabase error deleting product, deleting from local catalog fallback:', err);
      }
    }

    // Local fallback
    const localList = getStoredProducts();
    const filtered = localList.filter((p) => String(p.id) !== String(id));
    saveStoredProducts(filtered);
    this.invalidateCache();
    return true;
  },

  /**
   * Automatically migrate and synchronize products from local browser storage to Supabase.
   * This ensures that any products added offline or before database setup are pushed to the cloud,
   * so every visitor (from Instagram, mobile, laptop) can immediately see them.
   */
  async syncLocalProductsToSupabase(): Promise<number> {
    if (!isSupabaseConfigured()) return 0;

    try {
      // 1. Check local products first to avoid unnecessary Supabase round-trips
      const localProducts = getStoredProducts();
      if (!localProducts || localProducts.length === 0) return 0;

      // 2. Get existing product names in Supabase
      const { data: dbProducts, error } = await supabase.from('products').select('name');
      if (error) {
        console.warn('Could not query Supabase for sync:', error);
        return 0;
      }

      const existingNames = new Set((dbProducts || []).map((p) => p.name.trim().toLowerCase()));

      let syncedCount = 0;
      for (const localP of localProducts) {
        // If not already in Supabase by name
        if (!existingNames.has(localP.name.trim().toLowerCase())) {
          const { data: inserted, error: insertErr } = await supabase.from('products').insert({
            name: localP.name,
            description: localP.description || '',
            price: localP.price || 0,
            original_price: localP.original_price || null,
            category: localP.category,
            gender: localP.gender,
            images: localP.images,
            affiliate_url: localP.affiliate_url,
            featured: Boolean(localP.featured),
            trending: Boolean(localP.trending),
            active: localP.active !== false,
          }).select().single();

          if (!insertErr && inserted) {
            existingNames.add(localP.name.trim().toLowerCase());
            syncedCount++;
          } else {
            console.warn('Failed to sync product to Supabase:', insertErr);
          }
        }
      }

      if (syncedCount > 0) {
        console.log(`Successfully synced ${syncedCount} products to Supabase cloud database!`);
        this.invalidateCache();
      }
      return syncedCount;
    } catch (err) {
      console.error('Error during auto-sync to Supabase:', err);
      return 0;
    }
  },
};
