import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { CartItem, Book } from '@bookmarket/types';
import { apiClient } from '@/lib/api-client';
import { useAuthStore } from './auth.store';

export class CartConditionMismatchError extends Error {
  public readonly code = 'CART_MIXED_CONDITION_NOT_ALLOWED';
  public readonly existingType: 'new' | 'used';
  public readonly incomingType: 'new' | 'used';

  constructor(existingType: 'new' | 'used', incomingType: 'new' | 'used') {
    super(
      existingType === 'new'
        ? 'Your cart has New books. You can buy either New books or Old (used) books at a time, not both together.'
        : 'Your cart has Old (used) books. You can buy either Old (used) books or New books at a time, not both together.'
    );
    this.name = 'CartConditionMismatchError';
    this.existingType = existingType;
    this.incomingType = incomingType;
  }
}

const isNewCondition = (cond?: string): boolean => cond === 'new';

const getItemConditionType = (item: CartItem): 'new' | 'used' | null => {
  const cond = item.listingDetail?.condition || item.bookDetail?.condition;
  if (!cond) return null;
  return isNewCondition(cond) ? 'new' : 'used';
};

interface CartState {
  items: CartItem[];
  isLoading: boolean;
  error: string | null;
  fetchCart: (isAuthenticated: boolean) => Promise<void>;
  addItem: (
    isAuthenticated: boolean,
    book: Book,
    quantity?: number,
    options?: { replaceCart?: boolean }
  ) => Promise<void>;
  updateQuantity: (isAuthenticated: boolean, listingId: string, quantity: number) => Promise<void>;
  removeItem: (isAuthenticated: boolean, listingId: string) => Promise<void>;
  clearServerCart: (isAuthenticated: boolean) => Promise<void>;
  syncCart: () => Promise<void>;
  clearCart: () => void;
}

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      items: [],
      isLoading: false,
      error: null,

      fetchCart: async (isAuthenticated) => {
        if (!isAuthenticated) return;
        set({ isLoading: true, error: null });
        try {
          const cart = await apiClient('/cart');
          set({ items: cart.items, isLoading: false });
        } catch (err) {
          const error = err as Error;
          set({ error: error.message || 'Failed to fetch cart', isLoading: false });
        }
      },

      addItem: async (isAuthenticated, book, quantity = 1, options) => {
        set({ isLoading: true, error: null });
        try {
          const currentUserId = useAuthStore.getState().user?.id;
          if (currentUserId && book.sellerId && book.sellerId === currentUserId) {
            throw new Error('You cannot add your own listed book to cart.');
          }

          const currentItems = [...get().items];
          const incomingType: 'new' | 'used' = isNewCondition(book.condition) ? 'new' : 'used';
          const existingType = currentItems.length > 0 ? getItemConditionType(currentItems[0]) : null;

          if (!options?.replaceCart && existingType && existingType !== incomingType) {
            throw new CartConditionMismatchError(existingType, incomingType);
          }

          if (isAuthenticated) {
            const cart = await apiClient('/cart/items', {
              method: 'POST',
              body: JSON.stringify({
                listingId: book.id,
                quantity,
                replaceCart: Boolean(options?.replaceCart),
              }),
            });
            set({ items: cart.items, isLoading: false });
          } else {
            const baseItems = options?.replaceCart ? [] : currentItems;
            const existingIndex = baseItems.findIndex((item) => item.listingId === book.id);

            if (existingIndex > -1) {
              const newQty = baseItems[existingIndex].quantity + quantity;
              if (book.stock < newQty) {
                throw new Error(`Insufficient stock. Only ${book.stock} items left.`);
              }
              baseItems[existingIndex].quantity = newQty;
            } else {
              if (book.stock < quantity) {
                throw new Error(`Insufficient stock. Only ${book.stock} items left.`);
              }
              baseItems.push({
                listingId: book.id,
                quantity,
                priceSnapshot: book.price,
                listingDetail: {
                  id: book.id,
                  condition: book.condition,
                  price: book.price,
                  stock: book.stock,
                  sellerId: book.sellerId,
                  sellerName: book.sellerName,
                  sellerCity: book.sellerCity,
                  sellerState: book.sellerState,
                  catalog: {
                    title: book.title,
                    author: book.author,
                    isbn: book.isbn,
                    images: book.images,
                    slug: book.slug,
                  },
                },
              });
            }
            set({ items: baseItems, isLoading: false });
          }
        } catch (err) {
          const error = err as Error;
          set({ error: error.message || 'Failed to add item', isLoading: false });
          throw error;
        }
      },

      updateQuantity: async (isAuthenticated, listingId, quantity) => {
        set({ isLoading: true, error: null });
        try {
          if (isAuthenticated) {
            const cart = await apiClient(`/cart/items/${listingId}`, {
              method: 'PATCH',
              body: JSON.stringify({ quantity }),
            });
            set({ items: cart.items, isLoading: false });
          } else {
            const currentItems = [...get().items];
            const existingIndex = currentItems.findIndex((item) => item.listingId === listingId);
            if (existingIndex > -1) {
              const stock = currentItems[existingIndex].listingDetail?.stock || 999;
              if (stock < quantity) {
                throw new Error(`Insufficient stock. Only ${stock} items left.`);
              }
              currentItems[existingIndex].quantity = quantity;
            }
            set({ items: currentItems, isLoading: false });
          }
        } catch (err) {
          const error = err as Error;
          set({ error: error.message || 'Failed to update quantity', isLoading: false });
          throw error;
        }
      },

      removeItem: async (isAuthenticated, listingId) => {
        set({ isLoading: true, error: null });
        try {
          if (isAuthenticated) {
            const cart = await apiClient(`/cart/items/${listingId}`, {
              method: 'DELETE',
            });
            set({ items: cart.items, isLoading: false });
          } else {
            const currentItems = get().items.filter((item) => item.listingId !== listingId);
            set({ items: currentItems, isLoading: false });
          }
        } catch (err) {
          const error = err as Error;
          set({ error: error.message || 'Failed to remove item', isLoading: false });
          throw error;
        }
      },

      clearServerCart: async (isAuthenticated) => {
        set({ isLoading: true, error: null });
        try {
          if (isAuthenticated) {
            await apiClient('/cart', { method: 'DELETE' });
          }
          set({ items: [], isLoading: false });
        } catch (err) {
          const error = err as Error;
          set({ error: error.message || 'Failed to clear cart', isLoading: false });
          throw error;
        }
      },

      syncCart: async () => {
        const guestItems = get().items.map((item) => ({
          listingId: item.listingId,
          quantity: item.quantity,
        }));

        if (guestItems.length === 0) return;

        try {
          const cart = await apiClient('/cart/merge', {
            method: 'POST',
            body: JSON.stringify({ items: guestItems }),
          });
          set({ items: cart.items });
        } catch (err) {
          console.error('Failed to merge cart:', err);
        }
      },

      clearCart: () => set({ items: [] }),
    }),
    {
      name: 'bookmarket-cart',
      partialize: (state) => ({
        items: state.items,
      }),
    }
  )
);
