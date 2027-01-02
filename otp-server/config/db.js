const mongoose = require('mongoose');

const OTP_DB_QUERY_TIMEOUT_MS = Math.max(500, Number(process.env.DB_QUERY_TIMEOUT_MS) || 8000);
mongoose.plugin((schema) => {
  for (const op of ['find', 'findOne', 'findOneAndUpdate', 'countDocuments', 'updateOne', 'deleteOne', 'deleteMany']) {
    schema.pre(op, function applyOtpDbTimeout() {
      if (typeof this.getOptions === 'function' && this.getOptions().maxTimeMS === undefined) {
        this.maxTimeMS(OTP_DB_QUERY_TIMEOUT_MS);
      }
    });
  }
});

let isConnected = false;

const connectDB = async () => {
  if (isConnected || mongoose.connection.readyState === 1) {
    isConnected = true;
    return mongoose.connection;
  }

  const mongoURI = process.env.MONGODB_URI;

  if (!mongoURI) {
    if (process.env.NODE_ENV === 'test') {
      console.warn('[DB WARNING] MONGODB_URI not provided in test mode.');
      return null;
    }
    console.error('❌ [DB ERROR] MONGODB_URI environment variable is missing.');
    throw new Error('MONGODB_URI is required for production database connection.');
  }

  try {
    const conn = await mongoose.connect(mongoURI, {
      serverSelectionTimeoutMS: 5000,
      connectTimeoutMS: 10000,
      socketTimeoutMS: 20000
    });
    isConnected = true;
    console.log(`✅ [DB CONNECTED] MongoDB connected: ${conn.connection.host}`);
    return conn.connection;
  } catch (error) {
    console.error(`❌ [DB ERROR] MongoDB Connection Error: ${error.message}`);
    isConnected = false;
    throw error;
  }
};

module.exports = connectDB;
