import { CartModel, ICartDocument } from '../../models/cart.model';

const CART_POPULATE = {
  path: 'items.listingId',
  populate: [
    { path: 'catalogId', select: 'title author isbn images slug' },
    { path: 'sellerId', select: 'name sellerProfile.storeName addresses' },
  ],
};

export class CartRepository {
  async findByUserId(userId: string): Promise<ICartDocument | null> {
    return CartModel.findOne({ userId })
      .populate(CART_POPULATE)
      .exec();
  }

  async create(userId: string): Promise<ICartDocument> {
    const cart = new CartModel({ userId, items: [] });
    return cart.save();
  }

  async update(userId: string, items: any[]): Promise<ICartDocument | null> {
    return CartModel.findOneAndUpdate({ userId }, { items }, { new: true })
      .populate(CART_POPULATE)
      .exec();
  }
}
export default CartRepository;
