import { OrdersRepository } from './orders.repository';
import { CartRepository } from '../cart/cart.repository';
import { ListingRepository } from '../books/listing.repository';
import { CatalogRepository } from '../books/catalog.repository';
import { TransactionModel } from '../../models/transaction.model';
import { BookListingModel } from '../../models/book-listing.model';
import { OrderModel } from '../../models/order.model';
import { NotificationsService } from '../notifications/notifications.service';
import { sseManager } from '../notifications/sse.manager';
import { getCourierProvider } from './logistics/courier-provider.factory';
import { EmailService } from '../../services/email.service';
import { UserModel } from '../../models/user.model';
import { AppError, NotFoundError, ValidationError, UnauthorizedError } from '../../utils/AppError';
import { ContactParty, Order, OrderStatus } from '@bookmarket/types';
import mongoose from 'mongoose';

/** Default return window in days — can be surfaced to admin settings later */
const RETURN_WINDOW_DAYS = 7;

export class OrdersService {
  private ordersRepository: OrdersRepository;
  private cartRepository: CartRepository;
  private listingRepository: ListingRepository;
  private catalogRepository: CatalogRepository;

  constructor() {
    this.ordersRepository = new OrdersRepository();
    this.cartRepository = new CartRepository();
    this.listingRepository = new ListingRepository();
    this.catalogRepository = new CatalogRepository();
  }

  private generateOrderNumber(): string {
    const timestamp = Date.now().toString().slice(-6);
    const random = Math.random().toString(36).substring(2, 6).toUpperCase();
    return `ORD-${timestamp}-${random}`;
  }

  private buildSubOrders(
    orderNumber: string,
    orderItems: any[],
    totalSubtotal: number,
    totalShippingFee: number,
    isP2PUsed: boolean = false
  ): any[] {
    const sellerMap = new Map<string, any[]>();
    for (const item of orderItems) {
      const sId = item.sellerId.toString();
      if (!sellerMap.has(sId)) {
        sellerMap.set(sId, []);
      }
      sellerMap.get(sId)!.push(item);
    }

    const subOrders: any[] = [];
    let idx = 1;
    for (const [sellerIdStr, sItems] of sellerMap.entries()) {
      const sSubtotal = sItems.reduce((acc, it) => acc + it.price * it.quantity, 0);
      const sRatio = totalSubtotal > 0 ? sSubtotal / totalSubtotal : 1 / sellerMap.size;
      const sShipping = isP2PUsed ? 0 : parseFloat((totalShippingFee * sRatio).toFixed(2));

      // New books: 8% GST & 10% commission. Used books: 0% GST & 0% commission (P2P direct deal).
      let sTax = 0;
      let sPayout = 0;
      for (const it of sItems) {
        const itTotal = it.price * it.quantity;
        if (it.condition === 'new' && !isP2PUsed) {
          sTax += itTotal * 0.08;
          sPayout += itTotal * 0.90;
        } else {
          sPayout += itTotal;
        }
      }
      const sTaxFixed = parseFloat(sTax.toFixed(2));
      const sPayoutFixed = parseFloat(sPayout.toFixed(2));
      const sTotal = parseFloat((sSubtotal + sShipping + sTaxFixed).toFixed(2));
      const initialStatus: OrderStatus = isP2PUsed ? 'confirmed' : 'pending';

      subOrders.push({
        _id: new mongoose.Types.ObjectId(),
        subOrderNumber: `${orderNumber}-S${idx}`,
        sellerId: new mongoose.Types.ObjectId(sellerIdStr),
        items: sItems,
        subtotal: sSubtotal,
        shippingFee: sShipping,
        tax: sTaxFixed,
        total: sTotal,
        sellerPayout: sPayoutFixed,
        status: initialStatus,
        shippingDetails: {},
        timeline: [
          {
            status: initialStatus,
            note: isP2PUsed
              ? 'Direct P2P order confirmed — connect with seller via WhatsApp, Email, or Phone.'
              : 'Package created, awaiting payment',
            timestamp: new Date(),
          },
        ],
      });
      idx++;
    }
    return subOrders;
  }

  private async loadAndValidateCartListings(buyerId: string, cartItems: any[]) {
    const resolved: Array<{ item: any; listing: any }> = [];
    let hasNew = false;
    let hasUsed = false;

    for (const item of cartItems) {
      const listingIdStr = (item.listingId as any)?._id
        ? (item.listingId as any)._id.toString()
        : (item as any).bookId
        ? (item as any).bookId.toString()
        : item.listingId?.toString() ?? '';

      const listing = await this.listingRepository.findById(listingIdStr);
      if (!listing || listing.status !== 'active') {
        throw new NotFoundError('Book listing is no longer available');
      }

      const sellerIdStr = (listing.sellerId as any)?._id
        ? (listing.sellerId as any)._id.toString()
        : listing.sellerId.toString();
      if (sellerIdStr === buyerId) {
        throw new ValidationError('You cannot purchase your own listed book.');
      }

      if (listing.condition === 'new') hasNew = true;
      else hasUsed = true;

      resolved.push({ item, listing });
    }

    if (hasNew && hasUsed) {
      throw new AppError(
        'You can buy either New books or Old (used) books at a time, not both together. Please checkout or remove one category from your cart.',
        400,
        'CART_MIXED_CONDITION_NOT_ALLOWED'
      );
    }

    return { resolved, isUsedOnly: hasUsed && !hasNew };
  }

  private async decrementListingsAtomically(
    resolvedItems: Array<{ item: any; listing: any }>
  ): Promise<{ orderItems: any[]; subtotal: number }> {
    const orderItems: any[] = [];
    const decremented: Array<{ listingId: string; quantity: number }> = [];
    let subtotal = 0;

    try {
      for (const { item, listing } of resolvedItems) {
        const catalogDoc = listing.catalogId as any;
        const updatedListing = await BookListingModel.findOneAndUpdate(
          {
            _id: listing._id,
            status: 'active',
            stock: { $gte: item.quantity },
          },
          [
            {
              $set: {
                stock: { $subtract: ['$stock', item.quantity] },
                status: {
                  $cond: {
                    if: { $lte: [{ $subtract: ['$stock', item.quantity] }, 0] },
                    then: 'sold',
                    else: '$status',
                  },
                },
              },
            },
          ],
          { new: true }
        );

        if (!updatedListing) {
          throw new ValidationError(
            `Insufficient stock for "${catalogDoc?.title || 'this book'}". The last unit may have just been purchased.`
          );
        }

        decremented.push({ listingId: listing._id.toString(), quantity: item.quantity });
        const price = listing.price;
        subtotal += price * item.quantity;

        orderItems.push({
          listingId: listing._id,
          bookId: catalogDoc?._id || listing.catalogId,
          sellerId: listing.sellerId,
          title: catalogDoc?.title || 'Book',
          price,
          quantity: item.quantity,
          condition: listing.condition,
        });
      }
    } catch (err) {
      for (const { listingId, quantity } of decremented) {
        try {
          await BookListingModel.findOneAndUpdate(
            { _id: listingId },
            [
              {
                $set: {
                  stock: { $add: ['$stock', quantity] },
                  status: {
                    $cond: { if: { $eq: ['$status', 'sold'] }, then: 'active', else: '$status' },
                  },
                },
              },
            ]
          );
        } catch (rollbackErr) {
          console.error('[Stock Rollback Error]:', rollbackErr);
        }
      }
      throw err;
    }

    return { orderItems, subtotal };
  }

  private async createP2PUsedOrder(
    buyerId: string,
    resolvedItems: Array<{ item: any; listing: any }>,
    shippingAddress: {
      street: string;
      city: string;
      state: string;
      zipCode: string;
      country: string;
    },
    buyerContactOverride?: { phone?: string; whatsappPhone?: string; note?: string }
  ): Promise<{ order: Order; usedRequests: any[] }> {
    const buyerUser = await UserModel.findById(buyerId);
    if (!buyerUser) {
      throw new NotFoundError('Buyer account profile not found.');
    }

    const { orderItems, subtotal } = await this.decrementListingsAtomically(resolvedItems);
    const orderNumber = this.generateOrderNumber();
    const subOrders = this.buildSubOrders(orderNumber, orderItems, subtotal, 0, true);

    const buyerContact = {
      name: buyerUser.name,
      email: buyerUser.email,
      phone: buyerContactOverride?.phone || buyerUser.phone || undefined,
      whatsappPhone:
        buyerContactOverride?.whatsappPhone ||
        buyerContactOverride?.phone ||
        buyerUser.phone ||
        undefined,
      note: buyerContactOverride?.note || undefined,
    };

    const orderDoc = await this.ordersRepository.create({
      orderNumber,
      buyerId: new mongoose.Types.ObjectId(buyerId),
      orderType: 'p2p_used',
      paymentMode: 'direct_p2p',
      buyerContact,
      items: orderItems,
      subOrders,
      shippingAddress,
      subtotal,
      discountAmount: 0,
      shippingFee: 0,
      tax: 0,
      total: parseFloat(subtotal.toFixed(2)),
      currency: 'INR',
      status: 'confirmed',
      paymentStatus: 'direct_p2p',
      timeline: [
        {
          status: 'confirmed',
          note: 'Direct P2P old-book order placed. Portal payment skipped — buyer & seller connect directly via WhatsApp, Email, or Phone.',
          timestamp: new Date(),
        },
      ],
    });

    // Also create auto-unlocked UsedBookRequest records grouped by seller for inquiry tracking
    let usedRequests: any[] = [];
    try {
      const { UsedBookRequestsService } = await import('../used-book-requests/used-book-requests.service');
      const usedRequestsService = new UsedBookRequestsService();
      usedRequests = await usedRequestsService.createBatchRequests(buyerId, {
        listingIds: resolvedItems.map(({ listing }) => listing._id.toString()),
        phone: buyerContact.phone,
        whatsappPhone: buyerContact.whatsappPhone,
        note: buyerContact.note,
        autoUnlockContacts: true,
      });
    } catch (reqErr) {
      console.warn('[P2P UsedBookRequest Sync Warning]:', reqErr);
    }

    await this.cartRepository.update(buyerId, []);

    // Non-blocking notifications & emails for buyer and each seller
    setImmediate(async () => {
      try {
        const notificationsService = new NotificationsService();
        const emailService = new EmailService();

        await notificationsService.createNotification(
          buyerId,
          'p2p_order_placed',
          'Direct Old-Book Order Confirmed!',
          `Order #${orderNumber} placed. Connect directly with your seller(s) via WhatsApp or Email to complete handover.`,
          { orderId: orderDoc._id.toString(), orderNumber }
        );

        for (const sub of subOrders) {
          const sellerIdStr = sub.sellerId.toString();
          const titles = sub.items.map((it: any) => it.title).join(', ');
          await notificationsService.createNotification(
            sellerIdStr,
            'p2p_new_order',
            'New Direct Old-Book Order!',
            `${buyerUser.name} ordered your old book(s) (${titles}) under #${orderNumber}. Contact them via WhatsApp or Email!`,
            { orderId: orderDoc._id.toString(), orderNumber }
          );

          const sellerUser = await UserModel.findById(sellerIdStr);
          if (sellerUser) {
            await emailService.sendUsedBookRequestToSeller(
              sellerUser.email,
              sellerUser.name,
              orderNumber,
              titles,
              buyerUser.name,
              buyerUser.email,
              buyerContact.phone
            );
          }
        }
      } catch (notifErr) {
        console.warn('[P2P Order Notification Warning]:', notifErr);
      }
    });

    const dto = this.mapToDTO(orderDoc);
    const [enriched] = await this.enrichOrdersWithContacts([dto], {
      includeBuyerContact: true,
      includeSellerContacts: true,
    });

    return { order: enriched, usedRequests };
  }

  private async enrichOrdersWithContacts(
    orders: Order[],
    options: { includeBuyerContact: boolean; includeSellerContacts: boolean; publicMasked?: boolean }
  ): Promise<Order[]> {
    if (orders.length === 0) return orders;

    const sellerIds = new Set<string>();
    const buyerIds = new Set<string>();
    for (const ord of orders) {
      buyerIds.add(ord.buyerId);
      for (const sub of ord.subOrders || []) {
        if (sub.sellerId) sellerIds.add(sub.sellerId);
      }
      for (const it of ord.items || []) {
        if (it.sellerId) sellerIds.add(it.sellerId);
      }
    }

    const [sellers, buyers] = await Promise.all([
      options.includeSellerContacts && sellerIds.size > 0
        ? UserModel.find({ _id: { $in: Array.from(sellerIds) } })
            .select('name email phone sellerProfile.storeName addresses')
            .lean()
        : Promise.resolve([]),
      options.includeBuyerContact && buyerIds.size > 0
        ? UserModel.find({ _id: { $in: Array.from(buyerIds) } })
            .select('name email phone addresses')
            .lean()
        : Promise.resolve([]),
    ]);

    const sellerMap = new Map<string, ContactParty>();
    for (const s of sellers as any[]) {
      const addr = s.addresses?.[0];
      sellerMap.set(s._id.toString(), {
        userId: s._id.toString(),
        name: s.name,
        storeName: s.sellerProfile?.storeName || s.name,
        email: options.publicMasked ? undefined : s.email,
        phone: options.publicMasked ? undefined : s.phone,
        whatsappPhone: options.publicMasked ? undefined : s.phone,
        city: addr?.city,
        state: addr?.state,
      });
    }

    const buyerMap = new Map<string, any>();
    for (const b of buyers as any[]) {
      buyerMap.set(b._id.toString(), b);
    }

    return orders.map((ord) => {
      const next: Order = { ...ord };

      if (!options.includeBuyerContact || options.publicMasked) {
        delete next.buyerContact;
      } else if (!next.buyerContact) {
        const b = buyerMap.get(ord.buyerId);
        if (b) {
          next.buyerContact = {
            userId: b._id.toString(),
            name: b.name,
            email: b.email,
            phone: b.phone,
            whatsappPhone: b.phone,
          };
        }
      }

      if (options.includeSellerContacts) {
        const contactsBySeller = new Map<string, ContactParty>();
        next.subOrders = (ord.subOrders || []).map((sub) => {
          const contact = sellerMap.get(sub.sellerId);
          if (contact) contactsBySeller.set(sub.sellerId, contact);
          return {
            ...sub,
            sellerName: contact?.storeName || contact?.name || sub.sellerName,
            sellerCity: contact?.city || sub.sellerCity,
            sellerContact: contact,
          };
        });
        for (const it of ord.items || []) {
          const contact = sellerMap.get(it.sellerId);
          if (contact && !contactsBySeller.has(it.sellerId)) {
            contactsBySeller.set(it.sellerId, contact);
          }
        }
        next.sellerContacts = Array.from(contactsBySeller.values());
      } else {
        delete next.sellerContacts;
      }

      return next;
    });
  }

  async createOrder(
    buyerId: string,
    shippingAddress: {
      street: string;
      city: string;
      state: string;
      zipCode: string;
      country: string;
    },
    couponCode?: string,
    buyerContactOverride?: { phone?: string; whatsappPhone?: string; note?: string }
  ): Promise<Order> {
    const cart = await this.cartRepository.findByUserId(buyerId);
    if (!cart || cart.items.length === 0) {
      throw new ValidationError('Your cart is empty');
    }

    const { resolved, isUsedOnly } = await this.loadAndValidateCartListings(buyerId, cart.items);
    if (isUsedOnly) {
      const { order } = await this.createP2PUsedOrder(
        buyerId,
        resolved,
        shippingAddress,
        buyerContactOverride
      );
      return order;
    }

    const { orderItems, subtotal } = await this.decrementListingsAtomically(resolved);

    let discountAmount = 0;
    let appliedCouponCode: string | undefined = undefined;

    if (couponCode) {
      try {
        const { CouponsService } = await import('../coupons/coupons.service');
        const couponsService = new CouponsService();
        const validation = await couponsService.validateCoupon(couponCode, subtotal);
        if (validation.valid) {
          discountAmount = validation.coupon.discountAmount;
          appliedCouponCode = validation.coupon.code;
          await couponsService.incrementUsage(appliedCouponCode);
        }
      } catch (err) {
        console.warn(`Coupon validation warning for code "${couponCode}":`, err);
      }
    }

    const discountedSubtotal = Math.max(0, subtotal - discountAmount);
    const shippingFee = discountedSubtotal > 499 || discountedSubtotal === 0 ? 0 : 49;
    const tax = parseFloat((discountedSubtotal * 0.08).toFixed(2));
    const total = parseFloat((discountedSubtotal + shippingFee + tax).toFixed(2));

    const orderNumber = this.generateOrderNumber();
    const subOrders = this.buildSubOrders(orderNumber, orderItems, subtotal, shippingFee, false);

    const orderDoc = await this.ordersRepository.create({
      orderNumber,
      buyerId: new mongoose.Types.ObjectId(buyerId),
      orderType: 'retail_new',
      paymentMode: 'online_gateway',
      items: orderItems,
      subOrders,
      shippingAddress,
      subtotal,
      discountAmount,
      couponCode: appliedCouponCode,
      shippingFee,
      tax,
      total,
      currency: 'INR',
      status: 'pending',
      paymentStatus: 'pending',
      timeline: [
        {
          status: 'pending',
          note: 'Order created, awaiting payment',
          timestamp: new Date(),
        },
      ],
    });

    await this.cartRepository.update(buyerId, []);

    setImmediate(async () => {
      try {
        const emailService = new EmailService();
        const buyerUser = await UserModel.findById(buyerId);
        if (buyerUser) {
          await emailService.queueOrderConfirmation(
            buyerUser.email,
            buyerUser.name,
            orderNumber,
            orderItems.map((item) => ({
              title: item.title,
              price: item.price,
              quantity: item.quantity,
            })),
            total
          );
        }

        for (const item of orderItems) {
          const sellerUser = await UserModel.findById(item.sellerId);
          if (sellerUser) {
            const payoutAmount = parseFloat((item.price * 0.9).toFixed(2));
            await emailService.queueSaleNotification(
              sellerUser.email,
              sellerUser.name,
              orderNumber,
              item.title,
              payoutAmount
            );
          }
        }
      } catch (emailErr) {
        console.error('[Order Email Notification Warning] Non-blocking email error:', emailErr);
      }
    });

    return this.mapToDTO(orderDoc);
  }

  async createMixedCheckout(
    buyerId: string,
    shippingAddress: {
      street: string;
      city: string;
      state: string;
      zipCode: string;
      country: string;
    },
    couponCode?: string,
    buyerContactOverride?: { phone?: string; whatsappPhone?: string; note?: string }
  ): Promise<{
    order: Order | null;
    usedOrder: Order | null;
    usedRequests: any[];
    newOrder: Order | null;
    requiresPayment: boolean;
  }> {
    const cart = await this.cartRepository.findByUserId(buyerId);
    if (!cart || cart.items.length === 0) {
      throw new ValidationError('Your cart is empty');
    }

    const { resolved, isUsedOnly } = await this.loadAndValidateCartListings(buyerId, cart.items);

    if (isUsedOnly) {
      const { order, usedRequests } = await this.createP2PUsedOrder(
        buyerId,
        resolved,
        shippingAddress,
        buyerContactOverride
      );
      return {
        order,
        usedOrder: order,
        usedRequests,
        newOrder: null,
        requiresPayment: false,
      };
    }

    const newOrder = await this.createOrder(
      buyerId,
      shippingAddress,
      couponCode,
      buyerContactOverride
    );

    return {
      order: newOrder,
      usedOrder: null,
      usedRequests: [],
      newOrder,
      requiresPayment: true,
    };
  }

  async getOrderById(id: string, userId: string, roles: string[]): Promise<Order> {
    const order = await this.ordersRepository.findByIdOrOrderNumber(id);
    if (!order) {
      throw new NotFoundError('Order not found');
    }

    const isAdmin = roles.includes('admin');
    const isBuyer = order.buyerId.toString() === userId;
    const isSellerOfItem = order.items.some((item) => item.sellerId.toString() === userId);

    if (!isAdmin && !isBuyer && !isSellerOfItem) {
      throw new UnauthorizedError('Not authorized to view this order');
    }

    const dto = this.mapToDTO(order);

    if (!isAdmin && !isBuyer && isSellerOfItem) {
      const sellerSubOrders = (order.subOrders || []).filter(
        (s: any) => s.sellerId?.toString() === userId
      );
      const sellerItems = dto.items.filter((item) => item.sellerId === userId);
      const sellerSubtotal = sellerItems.reduce((sum, it) => sum + it.price * it.quantity, 0);
      const isP2P = order.orderType === 'p2p_used';

      const isolated: Order = {
        ...dto,
        items: sellerItems,
        subOrders: dto.subOrders?.filter((s) => s.sellerId === userId),
        subtotal: sellerSubtotal,
        total:
          sellerSubOrders.length > 0
            ? sellerSubOrders.reduce((sum: number, s: any) => sum + s.total, 0)
            : isP2P
            ? sellerSubtotal
            : parseFloat((sellerSubtotal * 1.08).toFixed(2)),
      };
      const [enrichedSeller] = await this.enrichOrdersWithContacts([isolated], {
        includeBuyerContact: true,
        includeSellerContacts: false,
      });
      return enrichedSeller;
    }

    const [enriched] = await this.enrichOrdersWithContacts([dto], {
      includeBuyerContact: true,
      includeSellerContacts: true,
    });
    return enriched;
  }

  async getPublicInvoice(idOrOrderNumber: string, userId?: string, roles: string[] = []): Promise<Order> {
    const order = await this.ordersRepository.findByIdOrOrderNumber(idOrOrderNumber);
    if (!order) {
      throw new NotFoundError('Tax Invoice not found');
    }

    if (userId) {
      return this.getOrderById(order._id.toString(), userId, roles);
    }

    const [masked] = await this.enrichOrdersWithContacts([this.mapToDTO(order)], {
      includeBuyerContact: false,
      includeSellerContacts: true,
      publicMasked: true,
    });
    return masked;
  }

  async getBuyerOrders(buyerId: string): Promise<Order[]> {
    const docs = await this.ordersRepository.findByBuyerId(buyerId);
    const dtos = docs.map((doc) => this.mapToDTO(doc));
    return this.enrichOrdersWithContacts(dtos, {
      includeBuyerContact: true,
      includeSellerContacts: true,
    });
  }

  async getSellerOrders(sellerId: string): Promise<Order[]> {
    const docs = await this.ordersRepository.findBySellerId(sellerId);
    const isolatedList = docs.map((doc) => {
      const sellerSubOrders = (doc.subOrders || []).filter(
        (s: any) => s.sellerId?.toString() === sellerId
      );
      const sellerItems = doc.items.filter(
        (item: any) => item.sellerId?.toString() === sellerId
      );
      const sellerSubtotal = sellerItems.reduce(
        (sum: number, it: any) => sum + it.price * it.quantity,
        0
      );
      const isP2P = doc.orderType === 'p2p_used';

      const dto = this.mapToDTO(doc);
      return {
        ...dto,
        items: sellerItems.map((item: any) => ({
          listingId: item.listingId ? item.listingId.toString() : '',
          bookId: item.bookId ? item.bookId.toString() : '',
          sellerId: item.sellerId ? item.sellerId.toString() : '',
          title: item.title,
          price: item.price,
          quantity: item.quantity,
          condition: item.condition,
        })),
        subOrders: dto.subOrders?.filter((s) => s.sellerId === sellerId),
        subtotal: sellerSubtotal,
        total:
          sellerSubOrders.length > 0
            ? sellerSubOrders.reduce((sum: number, s: any) => sum + s.total, 0)
            : isP2P
            ? sellerSubtotal
            : parseFloat((sellerSubtotal * 1.08).toFixed(2)),
      };
    });

    return this.enrichOrdersWithContacts(isolatedList, {
      includeBuyerContact: true,
      includeSellerContacts: false,
    });
  }

  async updateSubOrderStatus(
    orderId: string,
    subOrderId: string,
    userId: string,
    roles: string[],
    newStatus: OrderStatus,
    shippingDetails?: {
      carrier?: string;
      trackingNumber?: string;
      trackingUrl?: string;
      estimatedDays?: number;
    },
    note?: string
  ): Promise<Order> {
    const order = await this.ordersRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }

    const isAdmin = roles.includes('admin');
    const subOrder = (order.subOrders || []).find(
      (s: any) => s._id?.toString() === subOrderId || s.subOrderNumber === subOrderId
    );

    if (!subOrder) {
      return this.updateOrderStatus(orderId, userId, roles, newStatus, note);
    }

    const isSellerOfSubOrder = subOrder.sellerId.toString() === userId;
    if (!isAdmin && !isSellerOfSubOrder) {
      throw new UnauthorizedError('Not authorized to update this package status');
    }

    const isP2P = order.orderType === 'p2p_used';
    const VALID_TRANSITIONS: Record<string, string[]> = {
      pending: ['confirmed', 'cancelled'],
      confirmed: isP2P ? ['shipped', 'delivered', 'cancelled'] : ['shipped', 'cancelled'],
      shipped: ['delivered', 'cancelled'],
      delivered: ['return_requested'],
      return_requested: ['return_approved', 'return_rejected'],
      return_approved: ['refunded'],
      return_rejected: [],
      cancelled: [],
      refunded: [],
    };

    if (!isAdmin && !VALID_TRANSITIONS[subOrder.status]?.includes(newStatus)) {
      throw new ValidationError(
        `Invalid status transition from "${subOrder.status}" to "${newStatus}"`
      );
    }

    subOrder.status = newStatus;
    subOrder.timeline.push({
      status: newStatus,
      note: note || `Package status updated to ${newStatus}`,
      timestamp: new Date(),
    });

    if (shippingDetails) {
      if (!subOrder.shippingDetails) {
        subOrder.shippingDetails = {};
      }
      if (shippingDetails.carrier) subOrder.shippingDetails.carrier = shippingDetails.carrier;
      if (shippingDetails.trackingNumber)
        subOrder.shippingDetails.trackingNumber = shippingDetails.trackingNumber;
      if (shippingDetails.trackingUrl)
        subOrder.shippingDetails.trackingUrl = shippingDetails.trackingUrl;
      if (newStatus === 'shipped') {
        subOrder.shippingDetails.shippedAt = new Date();
        if (shippingDetails.estimatedDays) {
          const est = new Date();
          est.setDate(est.getDate() + shippingDetails.estimatedDays);
          subOrder.shippingDetails.estimatedDelivery = est;
        }
      } else if (newStatus === 'delivered') {
        subOrder.shippingDetails.deliveredAt = new Date();
      }
    }

    // When a sub-order is cancelled, atomically restore its item inventory
    if (newStatus === 'cancelled' && subOrder.items && subOrder.items.length > 0) {
      for (const it of subOrder.items) {
        if (it.listingId) {
          try {
            await BookListingModel.findOneAndUpdate(
              { _id: it.listingId },
              [
                {
                  $set: {
                    stock: { $add: ['$stock', it.quantity || 1] },
                    status: {
                      $cond: { if: { $eq: ['$status', 'sold'] }, then: 'active', else: '$status' },
                    },
                  },
                },
              ]
            );
          } catch (err) {
            console.error(`[SubOrder Cancellation Stock Restore Error]: Failed for listing ${it.listingId}:`, err);
          }
        }
      }
    }

    const allStatuses = order.subOrders.map((s: any) => s.status);
    if (
      allStatuses.every((s: string) => s === 'delivered' || s === 'cancelled') &&
      allStatuses.some((s: string) => s === 'delivered')
    ) {
      order.status = 'delivered';
    } else if (allStatuses.some((s: string) => s === 'shipped' || s === 'delivered')) {
      order.status = 'shipped';
    } else if (allStatuses.every((s: string) => s === 'cancelled')) {
      order.status = 'cancelled';
    }

    order.timeline.push({
      status: order.status,
      note: `Package ${subOrder.subOrderNumber} updated to ${newStatus}`,
      timestamp: new Date(),
    });

    await order.save();

    try {
      const notificationsService = new NotificationsService();
      await notificationsService.createNotification(
        order.buyerId.toString(),
        `package_${newStatus}`,
        `Package ${newStatus === 'shipped' ? 'Dispatched' : newStatus === 'delivered' ? 'Delivered' : 'Updated'}!`,
        `Your package #${subOrder.subOrderNumber} has been marked as ${newStatus}${
          shippingDetails?.carrier ? ` via ${shippingDetails.carrier}` : ''
        }.`,
        { orderId: order._id.toString(), subOrderId: subOrder._id?.toString() }
      );
    } catch (err) {
      console.warn('[SubOrder Notification Warning]:', err);
    }

    return this.mapToDTO(order);
  }

  /** Admin: fetch all orders, optionally filtered by status */
  async getAdminOrders(statusFilter?: string): Promise<Order[]> {
    const docs = await this.ordersRepository.findAll(statusFilter);
    return docs.map((doc) => this.mapToDTO(doc));
  }

  async updateOrderStatus(
    id: string,
    userId: string,
    roles: string[],
    newStatus: OrderStatus,
    note?: string
  ): Promise<Order> {
    const order = await this.ordersRepository.findById(id);
    if (!order) {
      throw new NotFoundError('Order not found');
    }

    const isAdmin = roles.includes('admin');
    const isSellerOfItem = order.items.some((item) => item.sellerId.toString() === userId);

    if (!isAdmin && !isSellerOfItem) {
      throw new UnauthorizedError('Not authorized to update order status');
    }

    // If caller is a seller and order has sub-orders, route through sub-order handler
    if (!isAdmin && isSellerOfItem && order.subOrders && order.subOrders.length > 0) {
      const sellerSub = order.subOrders.find((s: any) => s.sellerId.toString() === userId);
      if (sellerSub) {
        return this.updateSubOrderStatus(
          id,
          sellerSub._id?.toString() || sellerSub.subOrderNumber,
          userId,
          roles,
          newStatus,
          undefined,
          note
        );
      }
    }

    // State machine transition validation
    const isP2P = order.orderType === 'p2p_used';
    const VALID_TRANSITIONS: Record<string, string[]> = {
      pending: ['confirmed', 'cancelled'],
      confirmed: isP2P ? ['shipped', 'delivered', 'cancelled'] : ['shipped', 'cancelled'],
      shipped: ['delivered', 'cancelled'],
      delivered: ['return_requested'],
      return_requested: ['return_approved', 'return_rejected'],
      cancelled: [],
      refunded: [],
      return_approved: [],
      return_rejected: [],
    };

    const allowedNextStatuses = VALID_TRANSITIONS[order.status] || [];
    if (!isAdmin && !allowedNextStatuses.includes(newStatus)) {
      throw new ValidationError(
        `Invalid order status transition from "${order.status}" to "${newStatus}". Allowed next statuses: ${
          allowedNextStatuses.join(', ') || 'none'
        }`
      );
    }

    order.status = newStatus;
    order.timeline.push({
      status: newStatus,
      note: note || `Status updated to ${newStatus}`,
      timestamp: new Date(),
    });

    if (order.subOrders && order.subOrders.length > 0) {
      for (const sub of order.subOrders) {
        if (isAdmin || sub.sellerId.toString() === userId) {
          sub.status = newStatus;
          if (!sub.timeline) sub.timeline = [];
          sub.timeline.push({
            status: newStatus,
            note: note || `Package status updated to ${newStatus}`,
            timestamp: new Date(),
          });
        }
      }
    }

    if (newStatus === 'cancelled' && order.items && order.items.length > 0) {
      for (const it of order.items) {
        const listingId = it.listingId ? it.listingId.toString() : (it as any).bookId ? (it as any).bookId.toString() : '';
        if (listingId) {
          try {
            await BookListingModel.findOneAndUpdate(
              { _id: listingId },
              [
                {
                  $set: {
                    stock: { $add: ['$stock', it.quantity || 1] },
                    status: {
                      $cond: { if: { $eq: ['$status', 'sold'] }, then: 'active', else: '$status' },
                    },
                  },
                },
              ]
            );
          } catch (err) {
            console.error(`[Order Cancellation Stock Restore Error]: Failed for listing ${listingId}:`, err);
          }
        }
      }
    }

    if (newStatus === 'delivered' && order.orderType !== 'p2p_used') {
      order.paymentStatus = 'paid';
      // Release payment transaction funds to sellers
      if (isAdmin) {
        await TransactionModel.updateMany({ orderId: order._id }, { status: 'released' });
      } else {
        await TransactionModel.updateMany(
          { orderId: order._id, sellerId: new mongoose.Types.ObjectId(userId) },
          { status: 'released' }
        );
      }
    }

    const updated = await this.ordersRepository.update(id, {
      status: newStatus,
      paymentStatus: order.paymentStatus,
      subOrders: order.subOrders,
      timeline: order.timeline,
    } as any);

    // Send buyer notification
    await this.sendStatusNotification(order, newStatus);

    return this.mapToDTO(updated!);
  }

  /** Allow buyer (or seller/admin) to cancel a direct P2P old-book order before completion */
  async cancelP2POrder(
    orderId: string,
    userId: string,
    roles: string[],
    reason?: string
  ): Promise<Order> {
    const order = await this.ordersRepository.findById(orderId);
    if (!order) throw new NotFoundError('Order not found');

    const isAdmin = roles.includes('admin');
    const isBuyer = order.buyerId.toString() === userId;
    const isSeller = order.items.some((it) => it.sellerId.toString() === userId);

    if (!isAdmin && !isBuyer && !isSeller) {
      throw new UnauthorizedError('Not authorized to cancel this order');
    }

    if (isBuyer && !isAdmin && order.orderType !== 'p2p_used') {
      throw new ValidationError('Online retail orders must be cancelled through support/seller.');
    }

    if (!['pending', 'confirmed'].includes(order.status)) {
      throw new ValidationError(`Cannot cancel order in "${order.status}" state.`);
    }

    if (isSeller && !isBuyer && !isAdmin && order.subOrders && order.subOrders.length > 1) {
      const sellerSub = order.subOrders.find((s: any) => s.sellerId.toString() === userId);
      if (sellerSub) {
        return this.updateSubOrderStatus(
          orderId,
          sellerSub._id?.toString() || sellerSub.subOrderNumber,
          userId,
          roles,
          'cancelled',
          undefined,
          reason || 'Cancelled by seller'
        );
      }
    }

    return this.updateOrderStatus(
      orderId,
      userId,
      isBuyer ? [...roles, 'admin'] : roles,
      'cancelled',
      reason || (isBuyer ? 'Cancelled by buyer' : 'Cancelled by seller')
    );
  }

  /** Buyer requests a return within the return window */
  async requestReturn(
    orderId: string,
    buyerId: string,
    reason: string,
    returnWindowDays: number = RETURN_WINDOW_DAYS
  ): Promise<Order> {
    const order = await this.ordersRepository.findById(orderId);
    if (!order) throw new NotFoundError('Order not found');

    if (order.buyerId.toString() !== buyerId) {
      throw new UnauthorizedError('Not authorized to request a return for this order');
    }

    if (order.status !== 'delivered') {
      throw new ValidationError('Returns can only be requested for delivered orders');
    }

    if (order.returnRequest) {
      throw new ValidationError('A return request has already been submitted for this order');
    }

    // Check return window
    const deliveredEvent = [...order.timeline]
      .reverse()
      .find((e) => e.status === 'delivered');
    const deliveredAt = deliveredEvent ? new Date(deliveredEvent.timestamp) : order.updatedAt;
    const windowMs = returnWindowDays * 24 * 60 * 60 * 1000;
    if (Date.now() - deliveredAt.getTime() > windowMs) {
      throw new ValidationError(
        `The ${returnWindowDays}-day return window for this order has expired`
      );
    }

    order.returnRequest = {
      reason,
      requestedAt: new Date(),
      status: 'pending',
    };
    order.status = 'return_requested';
    order.timeline.push({
      status: 'return_requested',
      note: `Buyer requested a return: ${reason}`,
      timestamp: new Date(),
    });

    const updated = await this.ordersRepository.update(orderId, {
      status: 'return_requested',
      returnRequest: order.returnRequest,
      timeline: order.timeline,
    } as any);

    // Notify buyer that return request was received
    const notificationsService = new NotificationsService();
    await notificationsService.createNotification(
      buyerId,
      'return_requested',
      'Return Request Submitted',
      `Your return request for order ${order.orderNumber} has been received and is under review.`,
      { orderId: order._id.toString() }
    );

    return this.mapToDTO(updated!);
  }

  /** Admin approves or rejects a return request */
  async resolveReturn(
    orderId: string,
    adminId: string,
    action: 'approve' | 'reject',
    adminNote?: string
  ): Promise<Order> {
    const order = await this.ordersRepository.findById(orderId);
    if (!order) throw new NotFoundError('Order not found');

    if (!order.returnRequest || order.returnRequest.status !== 'pending') {
      throw new ValidationError('No pending return request found for this order');
    }

    const newStatus: OrderStatus = action === 'approve' ? 'return_approved' : 'return_rejected';

    order.returnRequest.status = action === 'approve' ? 'approved' : 'rejected';
    order.returnRequest.adminNote = adminNote;
    order.returnRequest.resolvedAt = new Date();
    order.status = newStatus;

    order.timeline.push({
      status: newStatus,
      note:
        adminNote ||
        (action === 'approve'
          ? 'Return approved. Refund will be processed.'
          : 'Return request rejected.'),
      timestamp: new Date(),
    });

    if (action === 'approve') {
      order.paymentStatus = 'refunded';
      await TransactionModel.updateMany({ orderId: order._id }, { status: 'released' });
    }

    const updated = await this.ordersRepository.update(orderId, {
      status: newStatus,
      paymentStatus: order.paymentStatus,
      returnRequest: order.returnRequest,
      timeline: order.timeline,
    } as any);

    // Notify buyer of decision
    const notificationsService = new NotificationsService();
    await notificationsService.createNotification(
      order.buyerId.toString(),
      action === 'approve' ? 'return_approved' : 'return_rejected',
      action === 'approve' ? 'Return Approved' : 'Return Rejected',
      action === 'approve'
        ? `Your return request for order ${order.orderNumber} has been approved. Refund will be processed.`
        : `Your return request for order ${order.orderNumber} was not approved. ${adminNote || ''}`,
      { orderId: order._id.toString() }
    );

    return this.mapToDTO(updated!);
  }

  private async sendStatusNotification(order: any, newStatus: OrderStatus): Promise<void> {
    const notificationsService = new NotificationsService();
    let notificationTitle = '';
    let notificationBody = '';
    let notificationType = '';

    if (newStatus === 'shipped') {
      notificationType = 'order_shipped';
      notificationTitle = 'Order Shipped!';
      notificationBody = `Your order ${order.orderNumber} has been shipped by the seller.`;
    } else if (newStatus === 'delivered') {
      notificationType = 'order_delivered';
      notificationTitle = 'Order Delivered!';
      notificationBody = `Your order ${order.orderNumber} has been delivered successfully.`;
    } else if (newStatus === 'cancelled') {
      notificationType = 'order_cancelled';
      notificationTitle = 'Order Cancelled';
      notificationBody = `Your order ${order.orderNumber} was cancelled.`;
    }

    if (notificationType) {
      await notificationsService.createNotification(
        order.buyerId.toString(),
        notificationType,
        notificationTitle,
        notificationBody,
        { orderId: order._id.toString() }
      );
    }
  }

  async generateSubOrderAwb(
    orderId: string,
    subOrderId: string,
    userId: string,
    roles: string[]
  ): Promise<{ order: Order; awbCode: string; trackingUrl: string; courierName: string }> {
    const order = await this.ordersRepository.findById(orderId);
    if (!order) {
      throw new NotFoundError('Order not found');
    }

    const isAdmin = roles.includes('admin');
    const subOrder = (order.subOrders || []).find(
      (s: any) => s._id?.toString() === subOrderId || s.subOrderNumber === subOrderId
    );

    if (!subOrder) {
      throw new NotFoundError('Package / sub-order not found in this order');
    }

    const isSeller = subOrder.sellerId.toString() === userId;
    if (!isAdmin && !isSeller) {
      throw new UnauthorizedError('Not authorized to book courier dispatch for this package');
    }

    const sellerUser = await UserModel.findById(subOrder.sellerId);
    const buyerUser = await UserModel.findById(order.buyerId);

    const courierProvider = getCourierProvider();
    const shipmentResult = await courierProvider.createShipment({
      orderId: order._id.toString(),
      subOrderNumber: subOrder.subOrderNumber,
      orderDate: order.createdAt,
      pickupLocation: {
        name: sellerUser?.sellerProfile?.storeName || sellerUser?.name || 'BookFry Seller Hub',
        email: sellerUser?.email || 'seller@bookfry.in',
        phone: sellerUser?.phone || '+919876543210',
        address: sellerUser?.addresses?.[0]?.street || 'Marketplace Hub Sector 62',
        city: sellerUser?.addresses?.[0]?.city || 'Noida',
        state: sellerUser?.addresses?.[0]?.state || 'Uttar Pradesh',
        pincode: sellerUser?.addresses?.[0]?.zipCode || '201301',
        country: 'India',
      },
      deliveryAddress: {
        name: buyerUser?.name || 'Customer',
        email: buyerUser?.email || 'buyer@bookfry.in',
        phone: buyerUser?.phone || '+919876543210',
        address: order.shippingAddress.street,
        city: order.shippingAddress.city,
        state: order.shippingAddress.state,
        pincode: order.shippingAddress.zipCode,
        country: order.shippingAddress.country || 'India',
      },
      items: subOrder.items.map((it: any) => ({
        name: it.title,
        units: it.quantity,
        sellingPrice: it.price,
      })),
      paymentMethod: order.paymentStatus === 'paid' ? 'Prepaid' : 'COD',
      subTotal: subOrder.total,
    });

    // Update subOrder with AWB details and transition to 'shipped'
    if (!subOrder.shippingDetails) {
      subOrder.shippingDetails = {};
    }
    subOrder.shippingDetails.carrier = shipmentResult.courierName;
    subOrder.shippingDetails.trackingNumber = shipmentResult.awbCode;
    subOrder.shippingDetails.trackingUrl = shipmentResult.trackingUrl;
    subOrder.shippingDetails.shippedAt = new Date();
    subOrder.shippingDetails.estimatedDelivery = shipmentResult.estimatedDeliveryDate;

    subOrder.status = 'shipped';
    subOrder.timeline.push({
      status: 'shipped',
      note: `Shipment booked with ${shipmentResult.courierName}. AWB: ${shipmentResult.awbCode}`,
      timestamp: new Date(),
    });

    const allStatuses = order.subOrders.map((s: any) => s.status);
    if (allStatuses.every((s: string) => s === 'shipped' || s === 'delivered')) {
      order.status = 'shipped';
    }

    await order.save();

    // Broadcast SSE update to buyer
    try {
      sseManager.broadcastToUser(order.buyerId.toString(), 'order:updated', {
        orderId: order._id.toString(),
        subOrderId: subOrder._id?.toString() || subOrder.subOrderNumber,
        newStatus: 'shipped',
        awbCode: shipmentResult.awbCode,
        courierName: shipmentResult.courierName,
        trackingUrl: shipmentResult.trackingUrl,
      });
    } catch {
      // Non-blocking
    }

    return {
      order: this.mapToDTO(order),
      awbCode: shipmentResult.awbCode,
      trackingUrl: shipmentResult.trackingUrl,
      courierName: shipmentResult.courierName,
    };
  }

  async processCourierWebhook(payload: any): Promise<{ processed: boolean; subOrderNumber?: string }> {
    const awb = payload?.awb || payload?.awb_code || payload?.awbNumber;
    const current_status = payload?.current_status || payload?.status || '';
    const delivered_at = payload?.delivered_at || payload?.deliveredDate;

    if (!awb) {
      return { processed: false };
    }

    const order = await OrderModel.findOne({
      'subOrders.shippingDetails.trackingNumber': awb,
    });

    if (!order) {
      return { processed: false };
    }

    const subOrder = (order.subOrders || []).find(
      (s: any) => s.shippingDetails?.trackingNumber === awb
    );

    if (!subOrder) {
      return { processed: false };
    }

    const normalizedStatus = (current_status || '').toUpperCase();
    let newStatus: OrderStatus | null = null;
    let note = `Courier status update: ${current_status}`;

    if (normalizedStatus.includes('DELIVERED')) {
      newStatus = 'delivered';
      if (!subOrder.shippingDetails) {
        subOrder.shippingDetails = {};
      }
      subOrder.shippingDetails.deliveredAt = delivered_at ? new Date(delivered_at) : new Date();
      note = 'Package successfully delivered by courier.';
    } else if (normalizedStatus.includes('OUT_FOR_DELIVERY') || normalizedStatus.includes('OUT FOR DELIVERY')) {
      note = 'Package is out for delivery today.';
    } else if (normalizedStatus.includes('IN_TRANSIT') || normalizedStatus.includes('IN TRANSIT')) {
      note = 'Package is in transit between logistics hubs.';
    }

    if (newStatus && subOrder.status !== newStatus) {
      subOrder.status = newStatus;
    }

    subOrder.timeline.push({
      status: subOrder.status,
      note,
      timestamp: new Date(),
    });

    const allStatuses = order.subOrders.map((s: any) => s.status);
    if (allStatuses.every((s: string) => s === 'delivered')) {
      order.status = 'delivered';
    }

    await order.save();

    // Broadcast SSE to buyer
    try {
      sseManager.broadcastToUser(order.buyerId.toString(), 'order:updated', {
        orderId: order._id.toString(),
        subOrderId: subOrder._id?.toString() || subOrder.subOrderNumber,
        newStatus: subOrder.status,
        note,
      });
    } catch {
      // Non-blocking
    }

    return { processed: true, subOrderNumber: subOrder.subOrderNumber };
  }

  mapToDTO(doc: any): Order {
    return {
      id: doc._id.toString(),
      orderNumber: doc.orderNumber,
      buyerId: doc.buyerId.toString(),
      orderType: doc.orderType || (doc.items?.every((i: any) => i.condition !== 'new') ? 'p2p_used' : 'retail_new'),
      paymentMode: doc.paymentMode || (doc.paymentStatus === 'direct_p2p' ? 'direct_p2p' : 'online_gateway'),
      buyerContact: doc.buyerContact
        ? {
            userId: doc.buyerId.toString(),
            name: doc.buyerContact.name,
            email: doc.buyerContact.email,
            phone: doc.buyerContact.phone,
            whatsappPhone: doc.buyerContact.whatsappPhone,
            note: doc.buyerContact.note,
          }
        : undefined,
      items: doc.items.map((item: any) => ({
        listingId: item.listingId ? item.listingId.toString() : '',
        bookId: item.bookId ? item.bookId.toString() : '',
        sellerId: item.sellerId ? item.sellerId.toString() : '',
        title: item.title,
        price: item.price,
        quantity: item.quantity,
        condition: item.condition,
      })),
      subOrders: (doc.subOrders || []).map((sub: any) => ({
        id: sub._id ? sub._id.toString() : sub.subOrderNumber,
        subOrderNumber: sub.subOrderNumber,
        sellerId: sub.sellerId ? sub.sellerId.toString() : '',
        items: (sub.items || []).map((item: any) => ({
          listingId: item.listingId ? item.listingId.toString() : undefined,
          bookId: item.bookId ? item.bookId.toString() : '',
          sellerId: item.sellerId ? item.sellerId.toString() : '',
          title: item.title,
          price: item.price,
          quantity: item.quantity,
          condition: item.condition,
        })),
        subtotal: sub.subtotal,
        shippingFee: sub.shippingFee,
        tax: sub.tax,
        total: sub.total,
        sellerPayout: sub.sellerPayout,
        status: sub.status,
        shippingDetails: sub.shippingDetails
          ? {
              carrier: sub.shippingDetails.carrier,
              trackingNumber: sub.shippingDetails.trackingNumber,
              trackingUrl: sub.shippingDetails.trackingUrl,
              shippedAt: sub.shippingDetails.shippedAt
                ? new Date(sub.shippingDetails.shippedAt).toISOString()
                : undefined,
              estimatedDelivery: sub.shippingDetails.estimatedDelivery
                ? new Date(sub.shippingDetails.estimatedDelivery).toISOString()
                : undefined,
              deliveredAt: sub.shippingDetails.deliveredAt
                ? new Date(sub.shippingDetails.deliveredAt).toISOString()
                : undefined,
            }
          : undefined,
        timeline: (sub.timeline || []).map((ev: any) => ({
          status: ev.status,
          note: ev.note,
          timestamp: ev.timestamp
            ? new Date(ev.timestamp).toISOString()
            : new Date().toISOString(),
        })),
        returnRequest: sub.returnRequest
          ? {
              reason: sub.returnRequest.reason,
              requestedAt: sub.returnRequest.requestedAt
                ? new Date(sub.returnRequest.requestedAt).toISOString()
                : new Date().toISOString(),
              status: sub.returnRequest.status,
              adminNote: sub.returnRequest.adminNote,
              resolvedAt: sub.returnRequest.resolvedAt
                ? new Date(sub.returnRequest.resolvedAt).toISOString()
                : undefined,
            }
          : undefined,
        createdAt: sub.createdAt ? new Date(sub.createdAt).toISOString() : doc.createdAt.toISOString(),
        updatedAt: sub.updatedAt ? new Date(sub.updatedAt).toISOString() : doc.updatedAt.toISOString(),
      })),
      shippingAddress: doc.shippingAddress,
      subtotal: doc.subtotal,
      discountAmount: doc.discountAmount,
      couponCode: doc.couponCode,
      shippingFee: doc.shippingFee,
      tax: doc.tax,
      total: doc.total,
      currency: doc.currency,
      status: doc.status,
      paymentStatus: doc.paymentStatus,
      paymentRef: doc.paymentRef,
      returnRequest: doc.returnRequest
        ? {
            reason: doc.returnRequest.reason,
            requestedAt: doc.returnRequest.requestedAt.toISOString(),
            status: doc.returnRequest.status,
            adminNote: doc.returnRequest.adminNote,
            resolvedAt: doc.returnRequest.resolvedAt
              ? doc.returnRequest.resolvedAt.toISOString()
              : undefined,
          }
        : undefined,
      timeline: doc.timeline.map((event: any) => ({
        status: event.status,
        note: event.note,
        timestamp: event.timestamp.toISOString(),
      })),
      createdAt: doc.createdAt.toISOString(),
      updatedAt: doc.updatedAt.toISOString(),
    };
  }
}
export default OrdersService;
