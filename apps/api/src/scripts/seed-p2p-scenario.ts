import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { env } from '../config/env';
import { UserModel } from '../models/user.model';
import { CategoryModel } from '../models/category.model';
import { BookCatalogModel } from '../models/book-catalog.model';
import { BookListingModel } from '../models/book-listing.model';
import { PlatformSettingsModel } from '../models/platform-settings.model';

async function upsertUser(def: {
  name: string;
  email: string;
  password: string;
  phone: string;
  roles: Array<'customer' | 'seller' | 'admin'>;
  city: string;
  state: string;
  zipCode: string;
  street: string;
  storeName?: string;
  bio?: string;
}) {
  const passwordHash = await bcrypt.hash(def.password, 12);
  let user = await UserModel.findOne({ email: def.email });
  const payload = {
    name: def.name,
    email: def.email,
    passwordHash,
    phone: def.phone,
    roles: def.roles,
    isEmailVerified: true,
    isBanned: false,
    addresses: [
      {
        street: def.street,
        city: def.city,
        state: def.state,
        zipCode: def.zipCode,
        country: 'India',
        isDefault: true,
      },
    ],
    sellerProfile: def.storeName
      ? {
          storeName: def.storeName,
          bio: def.bio || 'Verified student seller sharing affordable textbooks.',
          rating: 4.9,
          totalSales: 0,
        }
      : null,
    ...(def.roles.includes('seller')
      ? {
          sellerOnboardingStatus: 'complete' as const,
          sellerVerificationStatus: 'approved' as const,
        }
      : {}),
  };

  if (user) {
    Object.assign(user, payload);
    await user.save();
  } else {
    user = await UserModel.create(payload);
  }
  return user;
}

async function seedP2PScenario() {
  await mongoose.connect(env.MONGODB_URI);
  console.log('✅ Connected to MongoDB');

  await PlatformSettingsModel.findOneAndUpdate(
    {},
    { $set: { sellerLoginEnabled: true, sellerRegistrationEnabled: true } },
    { upsert: true }
  );

  let csCategory = await CategoryModel.findOne({ slug: 'engineering-cs' });
  if (!csCategory) {
    csCategory = await CategoryModel.create({
      name: 'Engineering & Computer Science',
      slug: 'engineering-cs',
      description: 'B.Tech, coding, algorithms, and systems textbooks.',
      order: 1,
    });
  }

  let examCategory = await CategoryModel.findOne({ slug: 'competitive-exams' });
  if (!examCategory) {
    examCategory = await CategoryModel.create({
      name: 'Competitive Exams (UPSC, GATE, JEE)',
      slug: 'competitive-exams',
      description: 'Preparation guides and solved mock test series.',
      order: 2,
    });
  }

  const buyer = await upsertUser({
    name: 'Aarav Mehta',
    email: 'aarav.buyer@bookfry.com',
    password: 'BuyerDemo123!',
    phone: '+919811112233',
    roles: ['customer'],
    street: 'Hostel 4, North Campus, University Road',
    city: 'New Delhi',
    state: 'Delhi',
    zipCode: '110007',
  });

  const seller1 = await upsertUser({
    name: 'Kavya Sharma',
    email: 'kavya.seller@bookfry.com',
    password: 'SellerDemo123!',
    phone: '+919822223344',
    roles: ['customer', 'seller'],
    street: 'Sector 18, Rohini',
    city: 'New Delhi',
    state: 'Delhi',
    zipCode: '110089',
    storeName: 'Kavya Campus Books',
    bio: 'CS senior selling clean semester & interview prep books.',
  });

  const seller2 = await upsertUser({
    name: 'Rohan Deshmukh',
    email: 'rohan.seller@bookfry.com',
    password: 'SellerDemo123!',
    phone: '+919833334455',
    roles: ['customer', 'seller'],
    street: 'FC Road, Shivajinagar',
    city: 'Pune',
    state: 'Maharashtra',
    zipCode: '411004',
    storeName: 'Rohan Second-Hand Reads',
    bio: 'Direct campus pickup & peer-to-peer used textbooks.',
  });

  const listingsSeed = [
    {
      title: 'Data Structures & Algorithms Made Easy (Narasimha Karumanchi)',
      slug: 'dsa-made-easy-karumanchi',
      author: 'Narasimha Karumanchi',
      isbn: '9788193245279',
      description: 'Pre-owned paperback in clean condition with minimal pencil notes.',
      category: csCategory._id,
      seller: seller1,
      condition: 'good' as const,
      conditionNotes: 'Clean pages, no torn corners, light pencil notes in Ch. 2.',
      price: 290,
      stock: 2,
      image: 'https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&q=80&w=600',
    },
    {
      title: 'System Design Interview — An Insider Guide (Vol. 1)',
      slug: 'system-design-interview-alex-xu',
      author: 'Alex Xu',
      isbn: '9781736049112',
      description: 'Like-new copy used for placement prep. Crisp diagrams and unmarked pages.',
      category: csCategory._id,
      seller: seller1,
      condition: 'like_new' as const,
      conditionNotes: 'Zero markings, looks almost brand new.',
      price: 420,
      stock: 2,
      image: 'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&q=80&w=600',
    },
    {
      title: 'Designing Data-Intensive Applications (Brand New)',
      slug: 'designing-data-intensive-applications-new',
      author: 'Martin Kleppmann',
      isbn: '9781449373320',
      description: 'Sealed brand-new retail edition for testing New Book online checkout.',
      category: csCategory._id,
      seller: seller1,
      condition: 'new' as const,
      conditionNotes: 'Brand new sealed copy.',
      price: 1150,
      stock: 5,
      image: 'https://images.unsplash.com/photo-1532012197267-da84d127e765?auto=format&fit=crop&q=80&w=600',
    },
    {
      title: 'Database System Concepts (7th Edition - Pre-Owned)',
      slug: 'database-system-concepts-korth',
      author: 'Abraham Silberschatz, Henry F. Korth',
      isbn: '9780078022159',
      description: 'Well-maintained 7th edition textbook from Pune engineering senior.',
      category: csCategory._id,
      seller: seller2,
      condition: 'good' as const,
      conditionNotes: 'Solid binding, neat highlighting on SQL chapters.',
      price: 360,
      stock: 2,
      image: 'https://images.unsplash.com/photo-1497633762265-9d179a990aa6?auto=format&fit=crop&q=80&w=600',
    },
    {
      title: 'Indian Art and Culture for Civil Services (Used)',
      slug: 'indian-art-and-culture-nitin-singhania',
      author: 'Nitin Singhania',
      isbn: '9789354601804',
      description: 'Pre-owned UPSC reference book available for direct buyer-seller exchange.',
      category: examCategory._id,
      seller: seller2,
      condition: 'fair' as const,
      conditionNotes: 'Cover crease present, all pages intact and readable.',
      price: 240,
      stock: 2,
      image: 'https://images.unsplash.com/photo-1543002588-bfa74002ed7e?auto=format&fit=crop&q=80&w=600',
    },
  ];

  for (const item of listingsSeed) {
    let catalog = await BookCatalogModel.findOne({ isbn: item.isbn });
    if (!catalog) {
      catalog = await BookCatalogModel.create({
        title: item.title,
        slug: item.slug,
        author: item.author,
        isbn: item.isbn,
        description: item.description,
        category: item.category,
        images: [{ url: item.image, publicId: `seed/${item.slug}` }],
        language: 'English',
        tags: [item.condition === 'new' ? 'new' : 'used', 'p2p'],
      });
    }

    const existingListing = await BookListingModel.findOne({
      catalogId: catalog._id,
      sellerId: item.seller._id,
      condition: item.condition,
    });

    const sellerAddr = item.seller.addresses[0];
    if (existingListing) {
      existingListing.price = item.price;
      existingListing.stock = Math.max(existingListing.stock, item.stock);
      existingListing.status = 'active';
      existingListing.conditionNotes = item.conditionNotes;
      existingListing.city = sellerAddr?.city;
      existingListing.state = sellerAddr?.state;
      await existingListing.save();
    } else {
      await BookListingModel.create({
        catalogId: catalog._id,
        sellerId: item.seller._id,
        condition: item.condition,
        conditionNotes: item.conditionNotes,
        images: [{ url: item.image, publicId: `seed/${item.slug}` }],
        price: item.price,
        stock: item.stock,
        status: 'active',
        city: sellerAddr?.city,
        state: sellerAddr?.state,
        pincode: sellerAddr?.zipCode,
      });
    }
  }

  console.log('🎉 Seeded P2P Buyer & Sellers + Old/New Books:');
  console.log(`   Buyer   : ${buyer.email} / BuyerDemo123! (${buyer.phone})`);
  console.log(`   Seller 1: ${seller1.email} / SellerDemo123! (${seller1.phone})`);
  console.log(`   Seller 2: ${seller2.email} / SellerDemo123! (${seller2.phone})`);

  await mongoose.disconnect();
}

seedP2PScenario().catch((err) => {
  console.error('❌ Seed P2P failed:', err);
  process.exit(1);
});
