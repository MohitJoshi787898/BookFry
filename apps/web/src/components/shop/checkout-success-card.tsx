'use client';

import React from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { Order } from '@bookmarket/types';
import { CheckCircle2, Receipt } from 'lucide-react';
import { P2PContactCard } from '@/components/orders/p2p-contact-card';

interface CheckoutSuccessCardProps {
  order: Order;
  shippingAddress?: {
    street: string;
    city: string;
    state: string;
    zipCode: string;
    country: string;
  } | null;
}

export function CheckoutSuccessCard({ order, shippingAddress }: CheckoutSuccessCardProps) {
  const isP2P = order.orderType === 'p2p_used';
  const subOrders = order.subOrders || [];

  return (
    <div className="max-w-2xl mx-auto border border-border/80 bg-card rounded-3xl p-6 sm:p-10 space-y-6 shadow-lg font-sans">
      <div className="text-center space-y-3">
        <div className="relative w-24 h-24 mx-auto">
          <Image
            src="/assets/bookfry/bookfry-fox-reading.webp"
            alt="BookFry Fox Celebrating"
            fill
            sizes="96px"
            className="object-contain drop-shadow-md"
            priority
          />
        </div>

        <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-success/15 text-success text-xs font-black uppercase tracking-wider">
          <CheckCircle2 className="h-4 w-4" />
          <span>{isP2P ? 'Direct Old-Book Order Confirmed' : 'Payment Confirmed & Order Placed'}</span>
        </div>

        <h1 className="font-serif text-2xl sm:text-3xl font-black text-foreground">
          {isP2P ? 'Connect with your seller(s)!' : 'Thank you for your order!'}
        </h1>

        <p className="text-sm text-muted-foreground">
          Order <span className="font-mono font-extrabold text-secondary">{order.orderNumber}</span>{' '}
          {isP2P
            ? 'is recorded and your bill is ready. No online payment was charged — settle directly with each seller.'
            : 'has been placed successfully. Peer escrow payment is secured.'}
        </p>
      </div>

      {isP2P && (
        <div className="space-y-3">
          {subOrders.length > 0
            ? subOrders.map((sub) =>
                sub.sellerContact ? (
                  <P2PContactCard
                    key={sub.id}
                    roleLabel="Seller"
                    contact={sub.sellerContact}
                    orderNumber={order.orderNumber}
                    items={sub.items}
                    subtotal={sub.total}
                    status={sub.status}
                  />
                ) : null
              )
            : order.sellerContacts?.map((sc) => (
                <P2PContactCard
                  key={sc.userId}
                  roleLabel="Seller"
                  contact={sc}
                  orderNumber={order.orderNumber}
                  items={order.items.filter((it) => it.sellerId === sc.userId)}
                />
              ))}
        </div>
      )}

      {shippingAddress && (
        <div className="border-t border-border/80 pt-4 text-left space-y-1.5">
          <h3 className="font-black text-foreground text-xs uppercase tracking-wider">
            {isP2P ? 'Buyer Location / Reference Address' : 'Shipping Details'}
          </h3>
          <p className="text-xs text-muted-foreground leading-relaxed font-medium">
            {shippingAddress.street}, {shippingAddress.city}, {shippingAddress.state}{' '}
            {shippingAddress.zipCode}, {shippingAddress.country}
          </p>
        </div>
      )}

      <div className="border-t border-border/80 pt-4 flex justify-between text-sm font-bold text-foreground">
        <span>{isP2P ? 'Direct Deal Total (0% GST)' : 'Total Paid'}</span>
        <span className="font-mono font-black text-lg text-secondary">
          ₹{order.total.toFixed(2)}
        </span>
      </div>

      <div className="pt-2 flex flex-col sm:flex-row gap-3">
        <Link
          href={`/invoice/${order.id}`}
          className="w-full sm:w-1/3 py-3 border border-border/80 text-foreground rounded-2xl hover:bg-muted font-bold text-xs uppercase tracking-wider transition-colors text-center flex items-center justify-center gap-1.5"
        >
          <Receipt className="h-4 w-4 text-secondary" />
          <span>View Bill</span>
        </Link>
        <Link
          href={`/account/orders/${order.id}`}
          className="w-full sm:w-1/3 py-3 border border-border/80 text-foreground rounded-2xl hover:bg-muted font-bold text-xs uppercase tracking-wider transition-colors text-center"
        >
          Order Details
        </Link>
        <Link
          href="/books"
          className="w-full sm:w-1/3 py-3 bg-secondary hover:bg-secondary/90 text-secondary-foreground rounded-2xl font-black text-xs uppercase tracking-wider shadow-md transition-all text-center"
        >
          Browse More
        </Link>
      </div>
    </div>
  );
}
