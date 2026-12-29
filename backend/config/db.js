const mongoose = require('mongoose');
const { mongooseTimeoutPlugin } = require('../utils/dbTimeout');
const { mongooseTracingPlugin } = require('../utils/tracing');

// Fail fast on buffering if disconnected
mongoose.set('bufferCommands', false);
mongoose.plugin(mongooseTimeoutPlugin);
mongoose.plugin(mongooseTracingPlugin);

const isHostedEnvironment = () =>
  process.env.RENDER === 'true' ||
  Boolean(process.env.RENDER_EXTERNAL_URL) ||
  Boolean(process.env.VERCEL);

let dbKind = null;

const connectDB = async () => {
  if (process.env.NODE_ENV === 'test') return;
  if (mongoose.connection.readyState === 1) return;

  const isProduction = process.env.NODE_ENV === 'production' || isHostedEnvironment();

  // A production service must never serve demo/in-memory data.  Failing fast
  // ensures a bad Atlas configuration is visible to Render and its health check.
  if (isProduction && !process.env.MONGODB_URI) {
    throw new Error('MONGODB_URI must be configured in production');
  }

  if (process.env.MONGODB_URI) {
    try {
      console.log('Connecting to MongoDB Atlas...');
      const conn = await mongoose.connect(process.env.MONGODB_URI, {
        serverSelectionTimeoutMS: 5000,
        connectTimeoutMS: 10000,
        socketTimeoutMS: 20000
      });
      dbKind = 'atlas';
      console.log(`✅ MongoDB Atlas Connected: ${conn.connection.host}`);
      await require('../utils/userIndexes').ensureUserIndexes();
      return;
    } catch (error) {
      console.error(`❌ MongoDB Atlas Connection Error: ${error.message}`);
      if (isProduction) throw error;
      console.warn('⚠️ Atlas is unreachable. Falling back to an in-memory database...');
    }
  } else {
    console.log('ℹ️ MONGODB_URI not provided. Starting in-memory database...');
  }

  try {
    const { MongoMemoryServer } = require('mongodb-memory-server');
    const mongod = await MongoMemoryServer.create();
    const uri = mongod.getUri();
    const conn = await mongoose.connect(uri);
    dbKind = 'in-memory';
    console.log(`✅ In-Memory MongoDB Connected at ${conn.connection.host}`);

    // Auto-seed so sandbox works
    await seedInMemory();
  } catch (memError) {
    console.warn(`⚠️ In-memory database initialization error: ${memError.message}`);
  }
};

connectDB.getDbKind = () => dbKind;

async function seedInMemory() {
  const User = require('../models/User');
  const Product = require('../models/Product');
  const Settings = require('../models/Settings');

  const userCount = await User.countDocuments();
  if (userCount > 0) return; // Already seeded

  console.log('🌱 Seeding in-memory database...');

  await Settings.create({ shopLocation: { lat: 18.557473097373734, lng: 73.92156518195121 }, deliveryRadiusKm: 15 });

  const adminPassword = process.env.ADMIN_PASSWORD || 'SecureAdmin@123';

  // Create Founder Admin
  await User.create({
    name: 'Founder', 
    mobile: '8010412539', 
    email: 'founder@ganeshtrades.com',
    password: adminPassword, 
    role: 'admin', 
    customerType: 'public',
    address: { street: 'Main Road', area: 'Market Area', city: 'Local', pincode: '500001' }
  });

  // Create Shop Owner Admin
  await User.create({
    name: 'Shop Owner', 
    mobile: '8898289887', 
    email: 'owner@ganeshtrades.com',
    password: adminPassword, 
    role: 'admin', 
    customerType: 'public',
    address: { street: 'Main Road', area: 'Market Area', city: 'Local', pincode: '500001' }
  });

  const products = [
    { name: 'Basmati Rice (Premium)', category: 'rice_grains', price: 120, wholesalePrice: 105, stock: 200, minStock: 20, unit: 'kg', description: 'Premium quality aged basmati rice' },
    { name: 'Sona Masoori Rice', category: 'rice_grains', price: 55, wholesalePrice: 48, stock: 300, minStock: 30, unit: 'kg', description: 'Daily use rice, light and fluffy' },
    { name: 'Toor Dal', category: 'dal_pulses', price: 140, wholesalePrice: 125, stock: 150, minStock: 15, unit: 'kg', description: 'Fresh toor dal for daily cooking' },
    { name: 'Moong Dal', category: 'dal_pulses', price: 120, wholesalePrice: 108, stock: 100, minStock: 10, unit: 'kg', description: 'Yellow moong dal, cleaned' },
    { name: 'Chana Dal', category: 'dal_pulses', price: 85, wholesalePrice: 75, stock: 120, minStock: 12, unit: 'kg', description: 'Premium chana dal' },
    { name: 'Turmeric Powder', category: 'spices', price: 220, wholesalePrice: 195, stock: 80, minStock: 8, unit: 'kg', description: 'Pure turmeric powder' },
    { name: 'Red Chilli Powder', category: 'spices', price: 280, wholesalePrice: 250, stock: 60, minStock: 8, unit: 'kg', description: 'Premium red chilli powder' },
    { name: 'Cumin Seeds', category: 'spices', price: 350, wholesalePrice: 310, stock: 40, minStock: 5, unit: 'kg', description: 'Whole cumin seeds' },
    { name: 'Sunflower Oil', category: 'oil_ghee', price: 150, wholesalePrice: 135, stock: 100, minStock: 10, unit: 'l', description: 'Refined sunflower oil' },
    { name: 'Pure Ghee', category: 'oil_ghee', price: 550, wholesalePrice: 500, stock: 50, minStock: 5, unit: 'kg', description: 'Pure cow ghee' },
    { name: 'Wheat Flour (Atta)', category: 'flour', price: 45, wholesalePrice: 38, stock: 250, minStock: 25, unit: 'kg', description: 'Fresh wheat atta' },
    { name: 'Sugar', category: 'sugar_jaggery', price: 42, wholesalePrice: 38, stock: 300, minStock: 30, unit: 'kg', description: 'White crystal sugar' },
    { name: 'Jaggery (Gud)', category: 'sugar_jaggery', price: 60, wholesalePrice: 52, stock: 100, minStock: 10, unit: 'kg', description: 'Organic jaggery' },
    { name: 'Tea Powder (Brooke Bond)', category: 'tea_coffee', price: 420, wholesalePrice: 380, stock: 70, minStock: 7, unit: 'kg', description: 'Premium tea powder' },
    { name: 'Coffee Powder', category: 'tea_coffee', price: 380, wholesalePrice: 340, stock: 40, minStock: 5, unit: 'kg', description: 'Filter coffee powder' },
    { name: 'Cashew Nuts', category: 'dry_fruits', price: 850, wholesalePrice: 780, stock: 30, minStock: 5, unit: 'kg', description: 'Whole cashew nuts W320' },
    { name: 'Almonds', category: 'dry_fruits', price: 750, wholesalePrice: 680, stock: 25, minStock: 5, unit: 'kg', description: 'California almonds' },
    { name: 'Surf Excel Powder', category: 'cleaning', price: 180, wholesalePrice: 160, stock: 80, minStock: 8, unit: 'kg', description: 'Washing powder' },
    { name: 'Vim Dishwash Bar', category: 'cleaning', price: 25, wholesalePrice: 22, stock: 200, minStock: 20, unit: 'piece', description: 'Dishwash bar 200g' },
    { name: 'Maggi Noodles', category: 'packaged_food', price: 14, wholesalePrice: 12, stock: 500, minStock: 50, unit: 'packet', description: 'Instant noodles 70g' },
  ];

  await Product.insertMany(products);

  console.log('✅ In-memory database seeded with demo data!');
}

module.exports = connectDB;
