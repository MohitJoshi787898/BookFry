'use client';

import React, { useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import * as z from 'zod';
import { useAuthStore } from '@/stores/auth.store';
import { useCartStore } from '@/stores/cart.store';
import { Navbar } from '@/components/shared/navbar';
import { apiClient } from '@/lib/api-client';
import {
  CreditCard,
  ChevronRight,
  MapPin,
  ShieldCheck,
  ArrowRight,
  BookOpen,
  MessageCircle,
  AlertTriangle,
} from 'lucide-react';
import Link from 'next/link';
import { Order } from '@bookmarket/types';
import { Button } from '@/components/ui/button';
import { toast } from '@/stores/toast.store';
import { normalizeApiError } from '@/lib/error-normalizer';
import { CheckoutSuccessCard } from '@/components/shop/checkout-success-card';

const shippingSchema = z.object({
  street: z.string().min(3, 'Street address is required'),
  city: z.string().min(2, 'City is required'),
  state: z.string().min(2, 'State/Province is required'),
  zipCode: z.string().min(3, 'Zip/Postal code is required'),
  country: z.string().min(2, 'Country is required'),
  phone: z.string().optional(),
  note: z.string().optional(),
});

type ShippingForm = z.infer<typeof shippingSchema>;

const loadRazorpayScript = () =>
  new Promise<boolean>((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });

export default function CheckoutPage() {
  const { user } = useAuthStore();
  const { items, clearCart } = useCartStore();

  const [step, setStep] = useState<'shipping' | 'payment' | 'success'>('shipping');
  const [shippingData, setShippingData] = useState<ShippingForm | null>(null);
  const [createdOrder, setCreatedOrder] = useState<Order | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  const newItems = items.filter((i) => (i.listingDetail?.condition || i.bookDetail?.condition) === 'new');
  const usedItems = items.filter((i) => (i.listingDetail?.condition || i.bookDetail?.condition) !== 'new');
  const isMixedBlocked = newItems.length > 0 && usedItems.length > 0;
  const isUsedOnly = usedItems.length > 0 && newItems.length === 0;

  const subtotal = items.reduce((acc, item) => acc + item.quantity * item.priceSnapshot, 0);
  const estimatedTax = isUsedOnly ? 0 : subtotal * 0.08;
  const shippingFee = isUsedOnly ? 0 : subtotal > 499 || subtotal === 0 ? 0 : 49;
  const total = Math.max(0, subtotal + shippingFee + estimatedTax);

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<ShippingForm>({
    resolver: zodResolver(shippingSchema),
    defaultValues: {
      street: user?.addresses?.[0]?.street || '',
      city: user?.addresses?.[0]?.city || '',
      state: user?.addresses?.[0]?.state || '',
      zipCode: user?.addresses?.[0]?.zipCode || '',
      country: user?.addresses?.[0]?.country || 'India',
      phone: user?.phone || '',
      note: '',
    },
  });

  const placeDirectUsedOrder = async (data: ShippingForm) => {
    setIsLoading(true);
    setCheckoutError(null);
    try {
      const res = await apiClient<{
        order?: Order | null;
        usedOrder?: Order | null;
        requiresPayment: boolean;
      }>('/orders/checkout-mixed', {
        method: 'POST',
        body: JSON.stringify({
          shippingAddress: {
            street: data.street,
            city: data.city,
            state: data.state,
            zipCode: data.zipCode,
            country: data.country,
          },
          buyerContact: {
            phone: data.phone || undefined,
            whatsappPhone: data.phone || undefined,
            note: data.note || undefined,
          },
        }),
      });
      const placed = res.usedOrder || res.order || null;
      if (placed) setCreatedOrder(placed);
      clearCart();
      setStep('success');
      toast.success('Direct order placed! Seller contact details are now unlocked.', {
        title: 'Order Confirmed',
      });
    } catch (err) {
      const normalized = normalizeApiError(err);
      setCheckoutError(normalized.message);
      toast.error(normalized.message, { title: normalized.title || 'Checkout Failed' });
    } finally {
      setIsLoading(false);
    }
  };

  const onShippingSubmit = (data: ShippingForm) => {
    setShippingData(data);
    if (isUsedOnly) {
      void placeDirectUsedOrder(data);
      return;
    }
    setStep('payment');
  };

  const handlePayWithGateway = async () => {
    if (!shippingData || isUsedOnly) return;
    setIsLoading(true);
    setCheckoutError(null);

    try {
      const res = await apiClient<{ newOrder: Order | null; requiresPayment: boolean }>(
        '/orders/checkout-mixed',
        {
          method: 'POST',
          body: JSON.stringify({
            shippingAddress: {
              street: shippingData.street,
              city: shippingData.city,
              state: shippingData.state,
              zipCode: shippingData.zipCode,
              country: shippingData.country,
            },
          }),
        }
      );

      if (!res.requiresPayment || !res.newOrder) {
        clearCart();
        setStep('success');
        setIsLoading(false);
        return;
      }

      const orderRes = res.newOrder;
      setCreatedOrder(orderRes);

      const paymentIntent = await apiClient<{ id: string; keyId?: string; amount?: number }>(
        '/payments/create-intent',
        { method: 'POST', body: JSON.stringify({ orderId: orderRes.id }) }
      );

      if (paymentIntent?.keyId) {
        const isLoaded = await loadRazorpayScript();
        if (!isLoaded) throw new Error('Razorpay SDK failed to load.');

        const options = {
          key: paymentIntent.keyId,
          amount: paymentIntent.amount,
          currency: 'INR',
          name: "BookFry • India's Book Marketplace",
          description: `Payment for Order #${orderRes.orderNumber}`,
          image: '/logo.jpeg',
          order_id: paymentIntent.id,
          handler: async (response: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
            try {
              setIsLoading(true);
              await apiClient('/payments/verify', {
                method: 'POST',
                body: JSON.stringify({ orderId: orderRes.id, ...response }),
              });
              clearCart();
              setStep('success');
              toast.success('Your order has been placed successfully!', { title: 'Payment Successful' });
            } catch (verifyErr) {
              const normalized = normalizeApiError(verifyErr);
              setCheckoutError(normalized.message);
              toast.error(normalized.message, { title: 'Payment Verification Failed' });
            } finally {
              setIsLoading(false);
            }
          },
          prefill: { name: user?.name || '', email: user?.email || '' },
          theme: { color: '#F26522' },
          modal: { ondismiss: () => setIsLoading(false) },
        };
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        new (window as any).Razorpay(options).open();
      } else {
        await apiClient('/payments/verify', {
          method: 'POST',
          body: JSON.stringify({ orderId: orderRes.id, razorpay_payment_id: `pay_mock_${Date.now()}` }),
        });
        clearCart();
        setStep('success');
        setIsLoading(false);
      }
    } catch (err) {
      const normalized = normalizeApiError(err);
      setCheckoutError(normalized.message);
      setIsLoading(false);
      toast.error(normalized.message, { title: normalized.title || 'Checkout Incomplete' });
    }
  };

  if (items.length === 0 && step !== 'success') {
    return (
      <div className="flex flex-col min-h-screen bg-background text-foreground">
        <Navbar />
        <main className="flex-grow max-w-md w-full mx-auto px-4 py-16 text-center space-y-6">
          <h2 className="font-serif text-2xl font-bold">No items to checkout</h2>
          <p className="text-muted-foreground text-sm">Add some books to your cart first.</p>
          <Link href="/books" className="inline-block px-6 py-2.5 bg-primary text-primary-foreground font-semibold rounded-xl">
            Browse Books
          </Link>
        </main>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-screen bg-background text-foreground font-sans">
      <Navbar />
      <main className="flex-grow w-full px-4 sm:px-6 lg:px-8 xl:px-12 2xl:px-16 py-8">
        <div className="flex items-center space-x-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground mb-8 justify-center">
          <span className={step === 'shipping' ? 'text-secondary font-bold' : 'text-foreground'}>
            {isUsedOnly ? 'Contact & Address' : 'Shipping'}
          </span>
          {!isUsedOnly && (
            <>
              <ChevronRight className="h-3 w-3" />
              <span className={step === 'payment' ? 'text-secondary font-bold' : step === 'success' ? 'text-foreground' : ''}>
                Payment Gateway
              </span>
            </>
          )}
          <ChevronRight className="h-3 w-3" />
          <span className={step === 'success' ? 'text-secondary font-bold' : ''}>Confirmation</span>
        </div>

        {step === 'success' && createdOrder ? (
          <CheckoutSuccessCard order={createdOrder} shippingAddress={shippingData} />
        ) : isMixedBlocked ? (
          <div className="max-w-lg mx-auto p-6 rounded-2xl border border-warning/30 bg-warning/10 text-center space-y-4">
            <AlertTriangle className="h-8 w-8 text-warning mx-auto" />
            <h2 className="font-serif text-xl font-bold">Mixed Cart Detected</h2>
            <p className="text-xs text-muted-foreground">
              You can buy either New books or Old (used) books at a time — not both together. Please separate them in your cart.
            </p>
            <Link href="/cart" className="inline-block px-5 py-2.5 rounded-xl bg-secondary text-secondary-foreground font-bold text-xs uppercase">
              Resolve in Cart
            </Link>
          </div>
        ) : (
          <div className="flex flex-col lg:flex-row gap-10">
            <div className="flex-grow">
              {step === 'shipping' ? (
                <form onSubmit={handleSubmit(onShippingSubmit)} className="space-y-6">
                  <div className="border border-border bg-card rounded-2xl p-6 space-y-4">
                    <h2 className="font-serif text-xl font-bold flex items-center gap-2">
                      {isUsedOnly ? <MessageCircle className="h-5 w-5 text-secondary" /> : <MapPin className="h-5 w-5 text-secondary" />}
                      <span>{isUsedOnly ? 'Buyer Contact & Handover Location' : 'Shipping Address'}</span>
                    </h2>

                    {checkoutError && (
                      <div className="p-3 bg-danger/10 border border-danger/25 rounded-xl text-xs text-danger">{checkoutError}</div>
                    )}

                    {isUsedOnly && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-2 border-b border-border/60">
                        <div>
                          <label htmlFor="phone" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">
                            WhatsApp / Phone Number
                          </label>
                          <input id="phone" type="tel" {...register('phone')} placeholder="+91 98XXXXXXXX" className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                        </div>
                        <div>
                          <label htmlFor="note" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">
                            Note for Seller(s)
                          </label>
                          <input id="note" type="text" {...register('note')} placeholder="Preferred meetup time/place" className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                        </div>
                      </div>
                    )}

                    <div className="space-y-3">
                      <div>
                        <label htmlFor="street" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">Street Address</label>
                        <input id="street" type="text" {...register('street')} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                        {errors.street && <p className="text-xs text-danger mt-1">{errors.street.message}</p>}
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="city" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">City</label>
                          <input id="city" type="text" {...register('city')} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                          {errors.city && <p className="text-xs text-danger mt-1">{errors.city.message}</p>}
                        </div>
                        <div>
                          <label htmlFor="state" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">State</label>
                          <input id="state" type="text" {...register('state')} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                          {errors.state && <p className="text-xs text-danger mt-1">{errors.state.message}</p>}
                        </div>
                      </div>
                      <div className="grid grid-cols-2 gap-4">
                        <div>
                          <label htmlFor="zipCode" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">PIN / Zip Code</label>
                          <input id="zipCode" type="text" {...register('zipCode')} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                          {errors.zipCode && <p className="text-xs text-danger mt-1">{errors.zipCode.message}</p>}
                        </div>
                        <div>
                          <label htmlFor="country" className="block text-xs font-semibold text-muted-foreground uppercase mb-1">Country</label>
                          <input id="country" type="text" {...register('country')} className="w-full rounded-xl border border-border px-3 py-2 text-sm bg-background" />
                          {errors.country && <p className="text-xs text-danger mt-1">{errors.country.message}</p>}
                        </div>
                      </div>
                    </div>
                  </div>

                  <Button type="submit" loading={isLoading} variant="primary" fullWidth rightIcon={<ArrowRight className="h-4 w-4" />} className="py-3 text-xs font-bold rounded-xl">
                    {isUsedOnly ? 'Place Direct Order & Share Contacts (No Payment Gateway)' : 'Proceed to Online Payment'}
                  </Button>
                </form>
              ) : (
                <div className="border border-border bg-card rounded-2xl p-6 space-y-5">
                  <h2 className="font-serif text-xl font-bold flex items-center gap-2">
                    <CreditCard className="h-5 w-5 text-secondary" />
                    <span>Razorpay Online Checkout (New Books Only)</span>
                  </h2>
                  <p className="text-xs text-muted-foreground">
                    Click below to open Razorpay Web Checkout (UPI, Cards, Netbanking).
                  </p>
                  {checkoutError && (
                    <div className="p-3 bg-danger/10 border border-danger/25 rounded-xl text-xs text-danger">{checkoutError}</div>
                  )}
                  <div className="flex gap-3">
                    <Button type="button" variant="outline" onClick={() => setStep('shipping')} disabled={isLoading} className="w-1/3">
                      Back
                    </Button>
                    <Button type="button" loading={isLoading} onClick={handlePayWithGateway} variant="primary" leftIcon={<ShieldCheck className="h-4 w-4" />} className="w-2/3">
                      Pay ₹{total.toFixed(2)} via Razorpay
                    </Button>
                  </div>
                </div>
              )}
            </div>

            <div className="w-full lg:w-96 shrink-0">
              <div className="border border-border rounded-2xl bg-card p-6 space-y-5 shadow-sm">
                <h3 className="font-serif text-lg font-bold border-b border-border pb-3 flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-secondary" />
                  <span>{isUsedOnly ? 'Direct Deal Summary' : 'Order Summary'}</span>
                </h3>
                <div className="divide-y divide-border max-h-48 overflow-y-auto">
                  {items.map((item) => (
                    <div key={item.listingId || item.bookId} className="py-2.5 flex justify-between text-xs">
                      <div className="min-w-0 pr-2">
                        <p className="font-semibold truncate">{item.listingDetail?.catalog?.title || item.bookDetail?.title}</p>
                        <p className="text-muted-foreground">Qty: {item.quantity}</p>
                      </div>
                      <span className="font-mono font-bold shrink-0">₹{(item.priceSnapshot * item.quantity).toFixed(2)}</span>
                    </div>
                  ))}
                </div>
                <div className="border-t border-border pt-3 space-y-2 text-xs">
                  <div className="flex justify-between"><span className="text-muted-foreground">Subtotal</span><span className="font-mono font-bold">₹{subtotal.toFixed(2)}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">{isUsedOnly ? 'Handover' : 'Shipping'}</span><span className="font-bold text-success">{isUsedOnly ? 'DIRECT (₹0)' : shippingFee === 0 ? 'FREE' : `₹${shippingFee.toFixed(2)}`}</span></div>
                  <div className="flex justify-between"><span className="text-muted-foreground">GST</span><span className="font-mono font-bold">{isUsedOnly ? '₹0.00 (0% Exempt)' : `₹${estimatedTax.toFixed(2)}`}</span></div>
                  <div className="border-t border-border pt-3 flex justify-between text-sm font-extrabold">
                    <span>{isUsedOnly ? 'Direct Seller Total' : 'Total'}</span>
                    <span className="font-mono text-secondary">₹{total.toFixed(2)}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
