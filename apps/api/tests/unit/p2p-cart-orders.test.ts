import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { CartService } from '../../src/modules/cart/cart.service';
import { OrdersService } from '../../src/modules/orders/orders.service';
import { PaymentsController } from '../../src/modules/payments/payments.controller';
import { BookListingModel } from '../../src/models/book-listing.model';
import { OrderModel } from '../../src/models/order.model';
import { UserModel } from '../../src/models/user.model';
import { ValidationError } from '../../src/utils/AppError';

vi.mock('../../src/modules/used-book-requests/used-book-requests.service', () => ({
  UsedBookRequestsService: vi.fn().mockImplementation(() => ({
    createBatchRequests: vi.fn().mockResolvedValue([]),
  })),
}));

describe('P2P Old Books, Cart Separation & Payment Gate Unit Tests', () => {
  const buyerId = new mongoose.Types.ObjectId().toString();
  const seller1Id = new mongoose.Types.ObjectId().toString();
  const seller2Id = new mongoose.Types.ObjectId().toString();

  const newListingId = new mongoose.Types.ObjectId().toString();
  const usedListing1Id = new mongoose.Types.ObjectId().toString();
  const usedListing2Id = new mongoose.Types.ObjectId().toString();

  const makeListing = (id: string, sellerId: string, condition: string, price: number, title: string) => ({
    _id: new mongoose.Types.ObjectId(id),
    sellerId: new mongoose.Types.ObjectId(sellerId),
    condition,
    price,
    stock: 2,
    status: 'active',
    catalogId: {
      _id: new mongoose.Types.ObjectId(),
      title,
      author: 'Test Author',
      isbn: '9780000000000',
      images: [],
      slug: title.toLowerCase().replace(/\s+/g, '-'),
    },
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('CartService — New vs Old Separation & Self-Purchase Guard', () => {
    it('rejects adding an old book when cart already has a new book', async () => {
      const cartService = new CartService();
      const newListing = makeListing(newListingId, seller1Id, 'new', 800, 'New Book');
      const usedListing = makeListing(usedListing1Id, seller2Id, 'good', 300, 'Old Book');

      vi.spyOn((cartService as any).listingRepository, 'findById').mockResolvedValue(usedListing);
      vi.spyOn((cartService as any).cartRepository, 'findByUserId').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(buyerId),
        items: [{ listingId: newListing, quantity: 1, priceSnapshot: 800 }],
        updatedAt: new Date(),
      });

      await expect(cartService.addToCart(buyerId, usedListing1Id, 1)).rejects.toMatchObject({
        statusCode: 409,
        errorCode: 'CART_MIXED_CONDITION_NOT_ALLOWED',
      });
    });

    it('rejects adding a new book when cart already has an old book', async () => {
      const cartService = new CartService();
      const newListing = makeListing(newListingId, seller1Id, 'new', 800, 'New Book');
      const usedListing = makeListing(usedListing1Id, seller2Id, 'fair', 250, 'Old Book');

      vi.spyOn((cartService as any).listingRepository, 'findById').mockResolvedValue(newListing);
      vi.spyOn((cartService as any).cartRepository, 'findByUserId').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(buyerId),
        items: [{ listingId: usedListing, quantity: 1, priceSnapshot: 250 }],
        updatedAt: new Date(),
      });

      await expect(cartService.addToCart(buyerId, newListingId, 1)).rejects.toMatchObject({
        statusCode: 409,
        errorCode: 'CART_MIXED_CONDITION_NOT_ALLOWED',
      });
    });

    it('rejects adding a seller own listing to cart', async () => {
      const cartService = new CartService();
      const ownListing = makeListing(usedListing1Id, buyerId, 'good', 300, 'Own Book');
      vi.spyOn((cartService as any).listingRepository, 'findById').mockResolvedValue(ownListing);

      await expect(cartService.addToCart(buyerId, usedListing1Id, 1)).rejects.toThrow(ValidationError);
    });

    it('allows replaceCart=true to switch cart from New to Old books cleanly', async () => {
      const cartService = new CartService();
      const newListing = makeListing(newListingId, seller1Id, 'new', 800, 'New Book');
      const usedListing = makeListing(usedListing1Id, seller2Id, 'good', 300, 'Old Book');

      vi.spyOn((cartService as any).listingRepository, 'findById').mockResolvedValue(usedListing);
      vi.spyOn((cartService as any).cartRepository, 'findByUserId').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(buyerId),
        items: [{ listingId: newListing, quantity: 1, priceSnapshot: 800 }],
        updatedAt: new Date(),
      });
      const updateSpy = vi
        .spyOn((cartService as any).cartRepository, 'update')
        .mockResolvedValue({
          _id: new mongoose.Types.ObjectId(),
          userId: new mongoose.Types.ObjectId(buyerId),
          items: [{ listingId: usedListing, quantity: 1, priceSnapshot: 300 }],
          updatedAt: new Date(),
        });

      const updatedCart = await cartService.addToCart(buyerId, usedListing1Id, 1, true);
      expect(updateSpy).toHaveBeenCalledTimes(1);
      expect(updatedCart.items).toHaveLength(1);
      expect(updatedCart.items[0].listingDetail?.condition).toBe('good');
    });

    it('computes 0 shipping and 0 GST for used-only carts in getCartSummary', async () => {
      const cartService = new CartService();
      const usedListing = makeListing(usedListing1Id, seller1Id, 'good', 250, 'Old Book');

      vi.spyOn((cartService as any).cartRepository, 'findByUserId').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        userId: new mongoose.Types.ObjectId(buyerId),
        items: [{ listingId: usedListing, quantity: 1, priceSnapshot: 250 }],
        updatedAt: new Date(),
      });
      vi.spyOn((cartService as any).listingRepository, 'findById').mockResolvedValue(usedListing);

      const summary = await cartService.getCartSummary(buyerId);
      expect(summary.cartType).toBe('used');
      expect(summary.shippingFee).toBe(0);
      expect(summary.tax).toBe(0);
      expect(summary.total).toBe(250);
    });
  });

  describe('OrdersService & PaymentsController — P2P Used Orders & Multi-Seller Isolation', () => {
    it('rejects checkout if cart mixes new and used books', async () => {
      const ordersService = new OrdersService();
      const newListing = makeListing(newListingId, seller1Id, 'new', 800, 'New Book');
      const usedListing = makeListing(usedListing1Id, seller2Id, 'good', 300, 'Old Book');

      vi.spyOn((ordersService as any).cartRepository, 'findByUserId').mockResolvedValue({
        items: [
          { listingId: newListingId, quantity: 1 },
          { listingId: usedListing1Id, quantity: 1 },
        ],
      });
      vi.spyOn((ordersService as any).listingRepository, 'findById')
        .mockResolvedValueOnce(newListing)
        .mockResolvedValueOnce(usedListing);

      await expect(
        ordersService.createMixedCheckout(buyerId, {
          street: '10 MG Road',
          city: 'Delhi',
          state: 'Delhi',
          zipCode: '110001',
          country: 'India',
        })
      ).rejects.toMatchObject({
        statusCode: 400,
        errorCode: 'CART_MIXED_CONDITION_NOT_ALLOWED',
      });
    });

    it('creates P2P order with 2 seller subOrders, 0 GST, no payment gateway, and seller isolation', async () => {
      const ordersService = new OrdersService();
      const used1 = makeListing(usedListing1Id, seller1Id, 'good', 300, 'Old Book S1');
      const used2 = makeListing(usedListing2Id, seller2Id, 'like_new', 450, 'Old Book S2');

      vi.spyOn((ordersService as any).cartRepository, 'findByUserId').mockResolvedValue({
        items: [
          { listingId: usedListing1Id, quantity: 1 },
          { listingId: usedListing2Id, quantity: 1 },
        ],
      });
      vi.spyOn((ordersService as any).listingRepository, 'findById')
        .mockResolvedValueOnce(used1)
        .mockResolvedValueOnce(used2);
      vi.spyOn(BookListingModel, 'findOneAndUpdate').mockResolvedValue(used1 as any);
      vi.spyOn(UserModel, 'findById').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(buyerId),
        name: 'Aarav Buyer',
        email: 'aarav@bookfry.com',
        phone: '+919811112233',
      } as any);
      vi.spyOn(UserModel, 'find').mockReturnValue({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([
            {
              _id: new mongoose.Types.ObjectId(seller1Id),
              name: 'Kavya Seller',
              email: 'kavya@bookfry.com',
              phone: '+919822223344',
              sellerProfile: { storeName: 'Kavya Campus Books' },
              addresses: [{ city: 'New Delhi', state: 'Delhi' }],
            },
            {
              _id: new mongoose.Types.ObjectId(seller2Id),
              name: 'Rohan Seller',
              email: 'rohan@bookfry.com',
              phone: '+919833334455',
              sellerProfile: { storeName: 'Rohan Second-Hand Reads' },
              addresses: [{ city: 'Pune', state: 'Maharashtra' }],
            },
          ]),
        }),
      } as any);

      let savedOrderDoc: any = null;
      vi.spyOn((ordersService as any).ordersRepository, 'create').mockImplementation(async (data: any) => {
        savedOrderDoc = {
          ...data,
          _id: new mongoose.Types.ObjectId(),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        return savedOrderDoc;
      });
      vi.spyOn((ordersService as any).cartRepository, 'update').mockResolvedValue({} as any);

      const res = await ordersService.createMixedCheckout(
        buyerId,
        {
          street: 'Hostel 4',
          city: 'New Delhi',
          state: 'Delhi',
          zipCode: '110007',
          country: 'India',
        },
        undefined,
        { phone: '+919811112233', note: 'Meet at gate 2' }
      );

      expect(res.requiresPayment).toBe(false);
      expect(res.newOrder).toBeNull();
      expect(res.usedOrder).toBeDefined();
      expect(res.usedOrder!.orderType).toBe('p2p_used');
      expect(res.usedOrder!.paymentMode).toBe('direct_p2p');
      expect(res.usedOrder!.paymentStatus).toBe('direct_p2p');
      expect(res.usedOrder!.tax).toBe(0);
      expect(res.usedOrder!.shippingFee).toBe(0);
      expect(res.usedOrder!.total).toBe(750);
      expect(res.usedOrder!.subOrders).toHaveLength(2);
      expect(res.usedOrder!.sellerContacts).toHaveLength(2);

      // Verify seller isolation on getOrderById
      vi.spyOn((ordersService as any).ordersRepository, 'findByIdOrOrderNumber').mockResolvedValue(savedOrderDoc);
      const seller1View = await ordersService.getOrderById(
        savedOrderDoc._id.toString(),
        seller1Id,
        ['seller']
      );
      expect(seller1View.items).toHaveLength(1);
      expect(seller1View.items[0].sellerId).toBe(seller1Id);
      expect(seller1View.subOrders).toHaveLength(1);
      expect(seller1View.buyerContact?.phone).toBe('+919811112233');
      expect(seller1View.sellerContacts).toBeUndefined();
    });

    it('blocks PaymentsController.createIntent & verify for p2p_used orders', async () => {
      const controller = new PaymentsController();
      vi.spyOn(OrderModel, 'findById').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        buyerId: new mongoose.Types.ObjectId(buyerId),
        orderType: 'p2p_used',
        paymentMode: 'direct_p2p',
        items: [{ condition: 'good' }],
      } as any);

      const req: any = {
        body: { orderId: new mongoose.Types.ObjectId().toString() },
        user: { id: buyerId, roles: ['customer'] },
      };
      const res: any = { status: vi.fn().mockReturnThis(), json: vi.fn() };

      await expect(controller.createIntent(req, res)).rejects.toThrow(ValidationError);
    });
  });
});
