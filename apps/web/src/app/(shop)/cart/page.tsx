'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthStore } from '@/stores/auth.store';
import { useAuthModalStore } from '@/stores/auth-modal.store';
import { useCartStore } from '@/stores/cart.store';
import { apiClient } from '@/lib/api-client';
import { User, Address, Book, Order, UsedBookRequest, CartItem } from '@bookmarket/types';
import { Navbar } from '@/components/shared/navbar';
import { Package, Truck, MessageCircle, AlertTriangle, Store } from 'lucide-react';
import { toast } from '@/stores/toast.store';
import { normalizeApiError } from '@/lib/error-normalizer';

import { CartHeroHeader } from '@/components/cart/cart-hero-header';
import { CartItemCard } from '@/components/cart/cart-item-card';
import { CartFreeShippingBar } from '@/components/cart/cart-free-shipping-bar';
import { CartCouponSection } from '@/components/cart/cart-coupon-section';
import { CartOrderSummary } from '@/components/cart/cart-order-summary';
import { CartMobileStickyBar } from '@/components/cart/cart-mobile-sticky-bar';
import { CartAddressModal } from '@/components/cart/cart-address-modal';
import { CartEmptyState } from '@/components/cart/cart-empty-state';
import { CartSkeleton } from '@/components/cart/cart-skeleton';
import { CartP2PContactBox } from '@/components/cart/cart-p2p-contact-box';
import { CartOrderSuccessModal } from '@/components/cart/cart-order-success-modal';

const loadRazorpayScript = () =>
  new Promise<boolean>((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });

export default function CartPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { isAuthenticated, user } = useAuthStore();
  const { items, isLoading: isCartLoading, updateQuantity, removeItem, fetchCart } = useCartStore();

  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [isAddressModalOpen, setIsAddressModalOpen] = useState(false);
  const [isCheckoutModalOpen, setIsCheckoutModalOpen] = useState(false);
  const [placedOrder, setPlacedOrder] = useState<Order | null>(null);

  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  const [couponError, setCouponError] = useState<string | null>(null);
  const [validatedDiscountAmount, setValidatedDiscountAmount] = useState(0);
  const [buyerPhone, setBuyerPhone] = useState('');
  const [buyerNote, setBuyerNote] = useState('');

  const { data: profile } = useQuery<User>({
    queryKey: ['user-profile'],
    queryFn: () => apiClient('/users/profile'),
    enabled: isAuthenticated,
  });

  const { data: recommendedData = { books: [] } } = useQuery<{ books: Book[] }>({
    queryKey: ['cart-recommendations'],
    queryFn: () => apiClient('/books?limit=8'),
  });

  useEffect(() => {
    fetchCart(isAuthenticated);
  }, [isAuthenticated, fetchCart]);

  useEffect(() => {
    if (profile?.addresses) {
      const def = profile.addresses.find((a) => a.isDefault);
      if (def?._id) setSelectedAddressId(def._id);
      else if (profile.addresses[0]?._id) setSelectedAddressId(profile.addresses[0]._id);
    }
    if (profile?.phone && !buyerPhone) {
      setBuyerPhone(profile.phone);
    } else if (user?.phone && !buyerPhone) {
      setBuyerPhone(user.phone);
    }
  }, [profile, user, buyerPhone]);

  const addToCartMutation = useMutation({
    mutationFn: (book: Book) => useCartStore.getState().addItem(isAuthenticated, book, 1),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['cart'] });
      fetchCart(isAuthenticated);
    },
  });

  const addAddressMutation = useMutation({
    mutationFn: (data: Omit<Address, '_id' | 'isDefault'> & { isDefault?: boolean }) =>
      apiClient<User>('/users/addresses', { method: 'POST', body: JSON.stringify(data) }),
    onSuccess: (updatedUser) => {
      queryClient.invalidateQueries({ queryKey: ['user-profile'] });
      const newAddr = updatedUser.addresses?.[updatedUser.addresses.length - 1];
      if (newAddr?._id) setSelectedAddressId(newAddr._id);
    },
  });

  const deleteAddressMutation = useMutation({
    mutationFn: (id: string) => apiClient(`/users/addresses/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['user-profile'] }),
  });

  const setAddressDefaultMutation = useMutation({
    mutationFn: (id: string) => apiClient(`/users/addresses/${id}/default`, { method: 'PATCH' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['user-profile'] }),
  });

  const newItems = items.filter(
    (i) => (i.listingDetail?.condition || i.bookDetail?.condition) === 'new'
  );
  const usedItems = items.filter(
    (i) => (i.listingDetail?.condition || i.bookDetail?.condition) !== 'new'
  );
  const isMixedBlocked = newItems.length > 0 && usedItems.length > 0;
  const isUsedOnly = usedItems.length > 0 && newItems.length === 0;

  const groupedUsedSellers = useMemo(() => {
    const groups = new Map<string, { sellerId: string; sellerName: string; city?: string; items: CartItem[] }>();
    for (const item of usedItems) {
      const sId = item.listingDetail?.sellerId || 'seller';
      const sName = item.listingDetail?.sellerName || 'Verified Student Seller';
      const city = item.listingDetail?.sellerCity;
      if (!groups.has(sId)) {
        groups.set(sId, { sellerId: sId, sellerName: sName, city, items: [] });
      }
      groups.get(sId)!.items.push(item);
    }
    return Array.from(groups.values());
  }, [usedItems]);

  const newSellerIds = Array.from(
    new Set(newItems.map((i) => i.listingDetail?.sellerId || 'seller'))
  );

  const checkoutMutation = useMutation({
    mutationFn: async (address: Address) => {
      const res = await apiClient<{
        order?: Order | null;
        usedOrder?: Order | null;
        usedRequests: UsedBookRequest[];
        newOrder: Order | null;
        requiresPayment: boolean;
      }>('/orders/checkout-mixed', {
        method: 'POST',
        body: JSON.stringify({
          shippingAddress: {
            street: address.street,
            city: address.city,
            state: address.state,
            zipCode: address.zipCode,
            country: address.country,
          },
          couponCode: isUsedOnly ? undefined : appliedCoupon || undefined,
          buyerContact: isUsedOnly
            ? {
                phone: buyerPhone.trim() || undefined,
                whatsappPhone: buyerPhone.trim() || undefined,
                note: buyerNote.trim() || undefined,
              }
            : undefined,
        }),
      });

      // Old / Used books: NO payment gateway opens — order & bill are created immediately
      if (!res.requiresPayment) {
        return { order: res.usedOrder || res.order || null };
      }

      if (res.requiresPayment && res.newOrder) {
        const order = res.newOrder;
        const paymentIntent = await apiClient<{
          id: string;
          clientSecret: string;
          keyId?: string;
          amount?: number;
          currency?: string;
        }>('/payments/create-intent', { method: 'POST', body: JSON.stringify({ orderId: order.id }) });

        if (paymentIntent?.keyId) {
          const isLoaded = await loadRazorpayScript();
          if (!isLoaded) throw new Error('Razorpay SDK failed to load.');

          return new Promise<{ order: Order }>((resolve, reject) => {
            const options = {
              key: paymentIntent.keyId,
              amount: paymentIntent.amount,
              currency: 'INR',
              name: "BookFry • India's Book Marketplace",
              description: `Payment for New Book Order #${order.orderNumber}`,
              image: '/logo.jpeg',
              order_id: paymentIntent.id,
              handler: async (response: {
                razorpay_order_id: string;
                razorpay_payment_id: string;
                razorpay_signature: string;
              }) => {
                try {
                  await apiClient('/payments/verify', {
                    method: 'POST',
                    body: JSON.stringify({ orderId: order.id, ...response }),
                  });
                  resolve({ order });
                } catch (e) {
                  reject(e);
                }
              },
              prefill: { name: user?.name || '', email: user?.email || '' },
              notes: { orderId: order.id, orderNumber: order.orderNumber },
              theme: { color: '#F26522' },
              modal: { ondismiss: () => reject(new Error('Payment cancelled by user.')) },
            };
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const rzp = new (window as any).Razorpay(options);
            rzp.open();
          });
        }

        await apiClient('/payments/verify', {
          method: 'POST',
          body: JSON.stringify({
            orderId: order.id,
            razorpay_payment_id: `pay_mock_${Math.random().toString(36).substring(2, 10)}`,
          }),
        });
        return { order };
      }

      return { order: null };
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ['cart'] });
      useCartStore.getState().clearCart();
      useCartStore.getState().fetchCart(true);
      if (data.order) {
        setPlacedOrder(data.order);
      }
      setIsCheckoutModalOpen(true);
    },
    onError: (err: unknown) => {
      const normalized = normalizeApiError(err);
      toast.error(normalized.message, { title: normalized.title || 'Checkout Failed' });
    },
  });

  const subtotal = items.reduce((acc, i) => acc + i.quantity * i.priceSnapshot, 0);
  const couponDiscountAmount = !isUsedOnly && appliedCoupon ? validatedDiscountAmount : 0;
  const shippingFee = isUsedOnly ? 0 : subtotal > 499 || subtotal === 0 ? 0 : 49;
  const estimatedTax = isUsedOnly ? 0 : Math.max(0, subtotal - couponDiscountAmount) * 0.08;
  const savings = isUsedOnly ? 0 : couponDiscountAmount + subtotal * 0.15;
  const total = Math.max(0, subtotal - couponDiscountAmount + shippingFee + estimatedTax);
  const activeAddress = profile?.addresses?.find((a) => a._id === selectedAddressId);

  const handleResolveMixed = async (keep: 'new' | 'used') => {
    const toRemove = keep === 'new' ? usedItems : newItems;
    for (const item of toRemove) {
      await removeItem(isAuthenticated, item.listingId || item.bookId || '');
    }
    toast.info(`Kept only ${keep === 'new' ? 'New' : 'Old (used)'} books in your cart.`);
  };

  const handleApplyCoupon = async (code: string) => {
    const cleanCode = code.trim().toUpperCase();
    if (!cleanCode || isUsedOnly) return;
    setCouponError(null);
    try {
      const res = await apiClient<{ valid: boolean; coupon: { code: string; discountAmount: number } }>(
        '/coupons/validate',
        { method: 'POST', body: JSON.stringify({ code: cleanCode, subtotal }) }
      );
      if (res?.valid && res.coupon) {
        setAppliedCoupon(res.coupon.code);
        setValidatedDiscountAmount(res.coupon.discountAmount);
        toast.success(`Coupon "${res.coupon.code}" applied! You saved ₹${res.coupon.discountAmount}.`, {
          title: 'Coupon Applied',
        });
      }
    } catch {
      setCouponError('Invalid coupon code.');
      setAppliedCoupon(null);
      setValidatedDiscountAmount(0);
    }
  };

  const handleProceedCheckout = () => {
    if (isMixedBlocked) {
      toast.warning('Please keep either New books or Old books in your cart before checkout.');
      return;
    }
    if (!isAuthenticated) {
      useAuthModalStore.getState().openModal('login', '/cart');
      return;
    }
    if (!activeAddress) {
      setIsAddressModalOpen(true);
      return;
    }
    checkoutMutation.mutate(activeAddress);
  };

  const handleShareCart = () => {
    const summary = items.map((i) => `${i.listingDetail?.catalog?.title || i.bookDetail?.title || 'Book'} x ${i.quantity}`).join('\n');
    if (navigator.clipboard) {
      navigator.clipboard.writeText(`My BookFry Cart:\n${summary}`);
      toast.success('Your cart items have been copied to your clipboard.', { title: 'Cart Shared' });
    }
  };

  return (
    <div className="flex flex-col min-h-screen bg-background text-foreground font-sans">
      <Navbar />

      <main className="flex-grow w-full px-4 sm:px-6 lg:px-8 xl:px-12 2xl:px-16 py-6 pb-28 lg:pb-8">
        <CartHeroHeader itemCount={items.length} onShareCart={handleShareCart} />

        {isCartLoading && items.length === 0 ? (
          <CartSkeleton />
        ) : items.length === 0 ? (
          <CartEmptyState
            recommendedBooks={recommendedData.books}
            onAddToCart={(b) => addToCartMutation.mutate(b)}
            isAdding={addToCartMutation.isPending}
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-8 space-y-4">
              {isMixedBlocked && (
                <div className="p-4 rounded-2xl bg-warning/10 border border-warning/30 space-y-3 text-xs">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-warning shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-extrabold text-foreground">
                        New Books &amp; Old Books Cannot Be Purchased Together
                      </p>
                      <p className="text-muted-foreground">
                        New books use online checkout while old books are direct buyer–seller deals. Choose which set to keep:
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => handleResolveMixed('new')}
                      className="px-3.5 py-2 rounded-xl bg-primary text-primary-foreground font-bold cursor-pointer"
                    >
                      Keep New Books Only ({newItems.length})
                    </button>
                    <button
                      onClick={() => handleResolveMixed('used')}
                      className="px-3.5 py-2 rounded-xl bg-secondary text-secondary-foreground font-bold cursor-pointer"
                    >
                      Keep Old Books Only ({usedItems.length})
                    </button>
                  </div>
                </div>
              )}

              {!isUsedOnly && <CartFreeShippingBar subtotal={subtotal} />}

              {!isUsedOnly && (
                <CartCouponSection
                  appliedCoupon={appliedCoupon}
                  couponError={couponError}
                  onApplyCoupon={handleApplyCoupon}
                  onRemoveCoupon={() => {
                    setAppliedCoupon(null);
                    setValidatedDiscountAmount(0);
                  }}
                />
              )}

              {!isUsedOnly && newSellerIds.length > 1 && (
                <div className="p-4 rounded-2xl bg-primary/10 border border-primary/20 flex items-start gap-3 text-xs">
                  <Package className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                  <p className="text-muted-foreground">
                    Your cart contains new books from <strong>{newSellerIds.length} different sellers</strong>. They will ship in separate parcels with individual tracking.
                  </p>
                </div>
              )}

              {newItems.length > 0 && (
                <div className="space-y-3">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5 font-mono px-1">
                    <Truck className="h-3.5 w-3.5 text-primary" /> New Books — Online Gateway Checkout ({newItems.length})
                  </h3>
                  {newItems.map((item) => (
                    <CartItemCard
                      key={item.listingId || item.bookId}
                      item={item}
                      isLoading={isCartLoading}
                      onQtyChange={(key, cur, chg) => updateQuantity(isAuthenticated, key, cur + chg)}
                      onRemove={(key) => removeItem(isAuthenticated, key)}
                    />
                  ))}
                </div>
              )}

              {usedItems.length > 0 && (
                <div className="space-y-4">
                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-muted-foreground flex items-center gap-1.5 font-mono px-1">
                    <MessageCircle className="h-3.5 w-3.5 text-secondary" /> Old Books — Direct Buyer–Seller Deals ({usedItems.length})
                  </h3>

                  {isUsedOnly && (
                    <CartP2PContactBox
                      phone={buyerPhone}
                      note={buyerNote}
                      sellerCount={groupedUsedSellers.length}
                      onPhoneChange={setBuyerPhone}
                      onNoteChange={setBuyerNote}
                    />
                  )}

                  {groupedUsedSellers.length > 1 && (
                    <div className="p-3.5 rounded-2xl bg-secondary/10 border border-secondary/25 text-xs text-foreground">
                      <strong>{groupedUsedSellers.length} Different Sellers Selected:</strong> BookFry will create 1 order &amp; bill containing separate sub-deals so you can contact each seller directly via WhatsApp or Email.
                    </div>
                  )}

                  {groupedUsedSellers.map((group) => (
                    <div key={group.sellerId} className="space-y-2.5">
                      <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-muted/50 border border-border/70 text-xs">
                        <span className="font-bold text-foreground flex items-center gap-1.5">
                          <Store className="h-3.5 w-3.5 text-secondary" />
                          <span>Seller: {group.sellerName}</span>
                          {group.city && <span className="text-muted-foreground">({group.city})</span>}
                        </span>
                        <span className="font-mono font-bold text-secondary">
                          Subtotal: ₹{group.items.reduce((s, it) => s + it.priceSnapshot * it.quantity, 0).toFixed(0)}
                        </span>
                      </div>
                      {group.items.map((item) => (
                        <CartItemCard
                          key={item.listingId || item.bookId}
                          item={item}
                          isLoading={isCartLoading}
                          onQtyChange={(key, cur, chg) => updateQuantity(isAuthenticated, key, cur + chg)}
                          onRemove={(key) => removeItem(isAuthenticated, key)}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="lg:col-span-4">
              <CartOrderSummary
                itemCount={items.length}
                subtotal={subtotal}
                appliedCoupon={isUsedOnly ? null : appliedCoupon}
                couponDiscountAmount={couponDiscountAmount}
                shippingFee={shippingFee}
                estimatedTax={estimatedTax}
                savings={savings}
                total={total}
                activeAddress={activeAddress}
                isCheckingOut={checkoutMutation.isPending}
                isUsedOnly={isUsedOnly}
                isMixedBlocked={isMixedBlocked}
                sellerCount={groupedUsedSellers.length || newSellerIds.length || 1}
                onProceedCheckout={handleProceedCheckout}
                onChangeAddressClick={() => setIsAddressModalOpen(true)}
              />
            </div>
          </div>
        )}
      </main>

      {items.length > 0 && (
        <CartMobileStickyBar
          itemCount={items.length}
          subtotal={subtotal}
          appliedCoupon={isUsedOnly ? null : appliedCoupon}
          couponDiscountAmount={couponDiscountAmount}
          shippingFee={shippingFee}
          estimatedTax={estimatedTax}
          savings={savings}
          total={total}
          isCheckingOut={checkoutMutation.isPending}
          isUsedOnly={isUsedOnly}
          isMixedBlocked={isMixedBlocked}
          onProceedCheckout={handleProceedCheckout}
        />
      )}

      <CartAddressModal
        isOpen={isAddressModalOpen}
        addresses={profile?.addresses || []}
        selectedAddressId={selectedAddressId}
        onSelectAddress={setSelectedAddressId}
        onClose={() => setIsAddressModalOpen(false)}
        onSaveNewAddress={async (data) => {
          await addAddressMutation.mutateAsync(data);
        }}
        onSetDefault={(id) => setAddressDefaultMutation.mutate(id)}
        onDeleteAddress={(id) => deleteAddressMutation.mutate(id)}
        isSaving={addAddressMutation.isPending}
      />

      <CartOrderSuccessModal
        isOpen={isCheckoutModalOpen}
        order={placedOrder}
        onClose={() => {
          setIsCheckoutModalOpen(false);
          router.push(placedOrder ? `/account/orders/${placedOrder.id}` : '/account/orders');
        }}
        onViewOrders={() => {
          setIsCheckoutModalOpen(false);
          router.push(placedOrder ? `/account/orders/${placedOrder.id}` : '/account/orders');
        }}
      />
    </div>
  );
}
