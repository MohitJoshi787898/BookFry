'use client';

import React from 'react';
import { MessageCircle, Phone, FileText } from 'lucide-react';

interface CartP2PContactBoxProps {
  phone: string;
  note: string;
  sellerCount: number;
  onPhoneChange: (val: string) => void;
  onNoteChange: (val: string) => void;
}

export function CartP2PContactBox({
  phone,
  note,
  sellerCount,
  onPhoneChange,
  onNoteChange,
}: CartP2PContactBoxProps) {
  return (
    <div className="p-4 sm:p-5 rounded-2xl bg-card border border-secondary/30 space-y-3.5 shadow-xs font-sans">
      <div className="flex items-start gap-3">
        <div className="p-2 rounded-xl bg-secondary/15 text-secondary shrink-0">
          <MessageCircle className="h-4 w-4" />
        </div>
        <div className="space-y-0.5">
          <h3 className="text-xs sm:text-sm font-extrabold text-foreground">
            Direct Seller–Buyer Contact Exchange
          </h3>
          <p className="text-xs text-muted-foreground leading-relaxed">
            BookFry does not open an online payment gateway for old books. Your order &amp; bill will be
            generated immediately, and you &amp; {sellerCount === 1 ? 'the seller' : `all ${sellerCount} sellers`} will
            receive each other&apos;s WhatsApp, Email &amp; Phone to coordinate handover and direct payment.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <div>
          <label
            htmlFor="p2p-buyer-phone"
            className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1 mb-1"
          >
            <Phone className="h-3 w-3 text-secondary" /> Your WhatsApp / Phone Number
          </label>
          <input
            id="p2p-buyer-phone"
            type="tel"
            value={phone}
            onChange={(e) => onPhoneChange(e.target.value)}
            placeholder="+91 98XXXXXXXX"
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs font-mono text-foreground focus:outline-none focus:ring-2 focus:ring-secondary/50"
          />
        </div>
        <div>
          <label
            htmlFor="p2p-buyer-note"
            className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground flex items-center gap-1 mb-1"
          >
            <FileText className="h-3 w-3 text-secondary" /> Note for Seller(s) (Optional)
          </label>
          <input
            id="p2p-buyer-note"
            type="text"
            value={note}
            onChange={(e) => onNoteChange(e.target.value)}
            placeholder="e.g. Available near campus gate after 5 PM"
            className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-secondary/50"
          />
        </div>
      </div>
    </div>
  );
}
