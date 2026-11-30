'use client';

import { Book } from '@bookmarket/types';
import { CartConditionMismatchError, useCartStore } from '@/stores/cart.store';
import { toast } from '@/stores/toast.store';
import { normalizeApiError } from './error-normalizer';

/**
 * Shared add-to-cart handler that enforces New vs Old (used) cart separation
 * and gives the buyer a helpful toast (including a quick View Cart link or error details).
 */
export async function addBookToCartWithFeedback(
  isAuthenticated: boolean,
  book: Book,
  quantity: number = 1,
  options?: { replaceCart?: boolean; silentSuccess?: boolean }
): Promise<boolean> {
  try {
    await useCartStore.getState().addItem(isAuthenticated, book, quantity, options);
    if (!options?.silentSuccess) {
      toast.success(`"${book.title}" added to cart.`, {
        title: 'Added to Cart',
        action: { label: 'View Cart', href: '/cart' },
      });
    }
    return true;
  } catch (err) {
    const isMixedError =
      err instanceof CartConditionMismatchError ||
      (err as { code?: string })?.code === 'CART_MIXED_CONDITION_NOT_ALLOWED' ||
      (err instanceof Error &&
        (err.message.includes('either New books or Old') ||
          err.message.includes('either Old (used) books or New')));

    if (isMixedError) {
      toast.warning(
        'You can buy either New books or Old (used) books at a time — not both together. Checkout or clear your cart first.',
        {
          title: 'Cannot Mix New & Old Books',
          action: { label: 'Open Cart', href: '/cart' },
        }
      );
      return false;
    }

    const normalized = normalizeApiError(err);
    toast.error(normalized.message, {
      title: normalized.title || 'Could Not Add Book',
    });
    return false;
  }
}
