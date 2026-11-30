'use client';

import React from 'react';
import { ContactParty, OrderItem } from '@bookmarket/types';
import { MessageCircle, Mail, Phone, MapPin, Store, User } from 'lucide-react';

interface P2PContactCardProps {
  roleLabel: 'Seller' | 'Buyer';
  contact: ContactParty;
  orderNumber: string;
  items?: OrderItem[];
  subtotal?: number;
  status?: string;
}

function sanitizePhoneForWhatsApp(phone?: string): string {
  if (!phone) return '';
  const digits = phone.replace(/[^\d]/g, '');
  if (digits.length === 10) return `91${digits}`;
  return digits;
}

export function P2PContactCard({
  roleLabel,
  contact,
  orderNumber,
  items,
  subtotal,
  status,
}: P2PContactCardProps) {
  const displayName =
    roleLabel === 'Seller' ? contact.storeName || contact.name : contact.name;
  const rawPhone = contact.whatsappPhone || contact.phone;
  const waNumber = sanitizePhoneForWhatsApp(rawPhone);
  const bookTitles = items?.map((i) => i.title).join(', ') || 'used book(s)';

  const waMessage = encodeURIComponent(
    `Hi ${displayName}, regarding BookFry Direct Order #${orderNumber} for "${bookTitles}". Let's coordinate handover & payment.`
  );
  const emailSubject = encodeURIComponent(`BookFry Order #${orderNumber} — ${bookTitles}`);
  const emailBody = encodeURIComponent(
    `Hi ${displayName},\n\nReaching out regarding BookFry Direct Order #${orderNumber} (${bookTitles}). Please share convenient time/location for handover.\n\nThanks!`
  );

  return (
    <div className="rounded-2xl border border-border/80 bg-card p-4 sm:p-5 space-y-3.5 shadow-xs font-sans">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-secondary/15 text-secondary text-[10px] font-black uppercase tracking-wider">
              {roleLabel === 'Seller' ? (
                <Store className="h-3 w-3" />
              ) : (
                <User className="h-3 w-3" />
              )}
              {roleLabel} Contact
            </span>
            {status && (
              <span className="px-2 py-0.5 rounded-full bg-muted border border-border/60 text-[10px] font-bold uppercase text-foreground">
                {status.replace('_', ' ')}
              </span>
            )}
          </div>
          <h4 className="font-serif text-base font-bold text-foreground truncate">
            {displayName}
          </h4>
          {contact.city && (
            <p className="text-xs text-muted-foreground flex items-center gap-1">
              <MapPin className="h-3.5 w-3.5 text-secondary shrink-0" />
              <span>
                {contact.city}
                {contact.state ? `, ${contact.state}` : ''}
              </span>
            </p>
          )}
        </div>

        {typeof subtotal === 'number' && (
          <div className="text-right shrink-0">
            <span className="text-[10px] uppercase font-bold text-muted-foreground block">
              Direct Deal
            </span>
            <span className="font-mono text-base font-black text-secondary">
              ₹{subtotal.toFixed(0)}
            </span>
          </div>
        )}
      </div>

      {items && items.length > 0 && (
        <div className="rounded-xl bg-muted/40 border border-border/60 p-3 space-y-1">
          {items.map((it, idx) => (
            <div key={idx} className="flex justify-between text-xs gap-2">
              <span className="font-medium text-foreground truncate">
                {it.title} <span className="text-muted-foreground">× {it.quantity}</span>
              </span>
              <span className="font-mono font-bold text-foreground shrink-0">
                ₹{(it.price * it.quantity).toFixed(0)}
              </span>
            </div>
          ))}
        </div>
      )}

      {contact.note && (
        <p className="text-xs text-muted-foreground bg-muted/30 border border-border/50 rounded-xl px-3 py-2 italic">
          &ldquo;{contact.note}&rdquo;
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 pt-1">
        {waNumber && (
          <a
            href={`https://wa.me/${waNumber}?text=${waMessage}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-success text-success-foreground text-xs font-extrabold hover:opacity-90 transition-opacity shadow-xs"
          >
            <MessageCircle className="h-3.5 w-3.5" />
            <span>WhatsApp</span>
          </a>
        )}
        {contact.email && (
          <a
            href={`mailto:${contact.email}?subject=${emailSubject}&body=${emailBody}`}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-extrabold hover:opacity-90 transition-opacity shadow-xs"
          >
            <Mail className="h-3.5 w-3.5" />
            <span>Email</span>
          </a>
        )}
        {rawPhone && (
          <a
            href={`tel:${rawPhone}`}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-border bg-background hover:bg-muted text-foreground text-xs font-bold transition-colors"
          >
            <Phone className="h-3.5 w-3.5 text-secondary" />
            <span className="font-mono">{rawPhone}</span>
          </a>
        )}
        {!waNumber && !contact.email && !rawPhone && (
          <span className="text-xs text-muted-foreground">
            Contact details not added by {roleLabel.toLowerCase()} yet.
          </span>
        )}
      </div>
    </div>
  );
}
