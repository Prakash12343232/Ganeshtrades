require('dotenv').config({ override: false });
const mongoose = require('mongoose');
const connectDB = require('./config/db');
const { initCache, closeCache } = require('./utils/cache');
const { initCronJobs } = require('./config/cron');
const { startWorkerLoop, stopWorkerLoop } = require('./services/jobQueue');

async function startDedicatedWorker() {
  console.log('🚀 Starting Ganesh Trades dedicated background worker...');
  await connectDB();
  await initCache().catch(() => {});
  initCronJobs();
  startWorkerLoop(Number(process.env.JOB_WORKER_POLL_MS) || 3000);
}

async function shutdown(signal) {
  console.log(`\n🛑 ${signal} received. Stopping background worker...`);
  stopWorkerLoop();
  await closeCache();
  if (mongoose.connection.readyState !== 0) {
    await mongoose.connection.close(false).catch(() => {});
  }
  process.exit(0);
}

if (require.main === module) {
  startDedicatedWorker().catch((err) => {
    console.error('❌ Worker startup failed:', err);
    process.exit(1);
  });
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

module.exports = { startDedicatedWorker, shutdown };
