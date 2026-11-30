'use client';

import React from 'react';
import Link from 'next/link';
import { Order } from '@bookmarket/types';
import { Dialog } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { P2PContactCard } from '@/components/orders/p2p-contact-card';
import { Check, Receipt, ArrowRight } from 'lucide-react';

interface CartOrderSuccessModalProps {
  isOpen: boolean;
  order: Order | null;
  onClose: () => void;
  onViewOrders: () => void;
}

export function CartOrderSuccessModal({
  isOpen,
  order,
  onClose,
  onViewOrders,
}: CartOrderSuccessModalProps) {
  const isP2P = order?.orderType === 'p2p_used';
  const subOrders = order?.subOrders || [];

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      title={isP2P ? 'Direct Old-Book Order Confirmed!' : 'Order Placed Successfully!'}
      size={isP2P ? 'lg' : 'sm'}
    >
      <div className="space-y-5 font-sans py-1">
        <div className="flex flex-col items-center text-center space-y-3">
          <div className="h-16 w-16 bg-success/15 border border-success/30 rounded-3xl flex items-center justify-center text-success">
            <Check className="h-8 w-8" />
          </div>
          {order && (
            <p className="text-xs font-extrabold text-primary uppercase tracking-wider bg-primary/10 border border-primary/20 px-3.5 py-1.5 rounded-2xl inline-block font-mono">
              Order #{order.orderNumber}
            </p>
          )}
          <p className="text-xs sm:text-sm text-muted-foreground leading-relaxed max-w-md">
            {isP2P
              ? 'No online payment was taken. Connect directly with each seller below via WhatsApp, Email, or Phone to finalize handover & payment.'
              : 'Your order is verified & confirmed! Track delivery status and peer escrow details in your dashboard.'}
          </p>
        </div>

        {isP2P && order && (
          <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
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

        <div className="flex flex-col sm:flex-row gap-2.5">
          {order && (
            <Link
              href={`/invoice/${order.id}`}
              className="flex-1 py-3 px-4 rounded-2xl border border-border bg-card hover:bg-muted text-foreground font-extrabold text-xs uppercase tracking-wider flex items-center justify-center gap-1.5 transition-colors"
            >
              <Receipt className="h-4 w-4 text-secondary" />
              <span>View Bill / Invoice</span>
            </Link>
          )}
          <Button
            variant="primary"
            onClick={onViewOrders}
            className="flex-1 py-3 rounded-2xl font-extrabold text-xs uppercase tracking-wider shadow-md flex items-center justify-center gap-1.5"
          >
            <span>{isP2P ? 'View Order Details' : 'Track Order Status'}</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
