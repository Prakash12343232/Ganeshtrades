const cron = require('node-cron');
const { withDistributedLock } = require('../utils/distributedLock');
const { enqueueJob, processNextJob } = require('../services/jobQueue');

function dateWindowKey(prefix, date = new Date()) {
  return `${prefix}:${date.toISOString().slice(0, 10)}`;
}

function hourWindowKey(prefix, date = new Date()) {
  return `${prefix}:${date.toISOString().slice(0, 13)}`;
}

async function runLockedScheduledBackup(type) {
  const key = dateWindowKey(`cron:backup:${type}`);
  return withDistributedLock(key, 10 * 60 * 1000, async () => {
    const { job, deduplicated } = await enqueueJob(
      'backup_database',
      { type },
      { maxAttempts: 3, backoffMs: 5000, dedupeKey: key }
    );
    if (!deduplicated) {
      await processNextJob();
      const { pruneOldBackups } = require('../services/backupService');
      await pruneOldBackups().catch(() => {});
    }
    return job;
  });
}

async function runDeliveryReminders() {
  const now = new Date();
  const key = hourWindowKey('cron:delivery_reminders', now);

  return withDistributedLock(key, 5 * 60 * 1000, async () => {
    const Order = require('../models/Order');
    const Notification = require('../models/Notification');

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    const tomorrowEnd = new Date(tomorrowStart);
    tomorrowEnd.setDate(tomorrowEnd.getDate() + 1);

    // 1) Remind customers about tomorrow's deliveries (run between 6-7 PM)
    if (now.getHours() === 18) {
      const tomorrowOrders = await Order.find({
        deliveryType: 'scheduled',
        'scheduledDelivery.date': { $gte: tomorrowStart, $lt: tomorrowEnd },
        orderStatus: { $nin: ['delivered', 'cancelled'] }
      });

      if (tomorrowOrders.length > 0) {
        const tomorrowNotifications = tomorrowOrders.map((order) => ({
          title: '⏰ Delivery Reminder',
          message: `Your order #${order.orderNumber} is scheduled for delivery tomorrow (${order.scheduledDelivery.timeSlot}).`,
          type: 'order',
          recipient: order.user,
          metadata: { orderId: order._id, reminderType: 'day_before' }
        }));
        tomorrowNotifications.push({
          title: '📅 Tomorrow\'s Deliveries',
          message: `${tomorrowOrders.length} scheduled delivery(s) for tomorrow. Review the delivery schedule.`,
          type: 'order',
          recipientRole: 'admin'
        });
        await Notification.insertMany(tomorrowNotifications);
      }

      console.log(`📅 Sent ${tomorrowOrders.length} delivery reminders for tomorrow`);
    }

    // 2) Alert admin about late deliveries (run at 10 AM)
    if (now.getHours() === 10) {
      const lateOrders = await Order.find({
        deliveryType: 'scheduled',
        'scheduledDelivery.date': { $lt: todayStart },
        orderStatus: { $nin: ['delivered', 'cancelled'] }
      });

      if (lateOrders.length > 0) {
        await Notification.create({
          title: '⚠️ Late Deliveries Alert',
          message: `${lateOrders.length} scheduled delivery(s) are past their scheduled date and not yet delivered!`,
          type: 'order',
          recipientRole: 'admin',
          metadata: { lateCount: lateOrders.length }
        });
        console.log(`⚠️ ${lateOrders.length} late delivery alerts sent`);
      }
    }
  });
}

async function runPaymentReminders() {
  const key = dateWindowKey('cron:payment_reminders');
  return withDistributedLock(key, 5 * 60 * 1000, async () => {
    const User = require('../models/User');
    const Notification = require('../models/Notification');

    const usersWithPending = await User.find({
      $or: [
        { pendingAmount: { $gt: 0 } },
        { creditBalance: { $gt: 0 } }
      ],
      isActive: true,
      role: 'customer'
    }).select('_id name pendingAmount creditBalance');

    const paymentNotifications = [];
    for (const u of usersWithPending) {
      const totalDue = (u.pendingAmount || 0) + (u.creditBalance || 0);
      if (totalDue <= 0) continue;

      paymentNotifications.push({
        title: '💰 Payment Reminder',
        message: `You have a pending balance of ₹${totalDue.toFixed(2)}. Please clear your dues at the earliest.`,
        type: 'payment_reminder',
        priority: totalDue > 5000 ? 'high' : 'normal',
        recipient: u._id,
        link: '/orders'
      });
    }

    const reminderCount = paymentNotifications.length;
    if (reminderCount > 0) {
      paymentNotifications.push({
        title: '📊 Daily Payment Summary',
        message: `${reminderCount} customer(s) have pending payments. Total outstanding to review.`,
        type: 'payment_reminder',
        recipientRole: 'admin',
        priority: 'normal'
      });
      await Notification.insertMany(paymentNotifications);
      console.log(`💰 Sent ${reminderCount} payment reminders`);
    }
  });
}

const initCronJobs = () => {
  if (process.env.ENABLE_EMBEDDED_CRON === 'false') {
    console.log('⏱️ Embedded cron disabled (handled by dedicated worker)');
    return;
  }

  // Daily backup at 2:00 AM
  cron.schedule('0 2 * * *', () => {
    console.log('Running daily backup...');
    runLockedScheduledBackup('daily').catch(err => console.error('Daily backup failed', err));
  });

  // Weekly backup on Sunday at 3:00 AM
  cron.schedule('0 3 * * 0', () => {
    console.log('Running weekly backup...');
    runLockedScheduledBackup('weekly').catch(err => console.error('Weekly backup failed', err));
  });

  // Monthly backup on the 1st of every month at 4:00 AM
  cron.schedule('0 4 1 * *', () => {
    console.log('Running monthly backup...');
    runLockedScheduledBackup('monthly').catch(err => console.error('Monthly backup failed', err));
  });

  // ─── Scheduled Delivery Reminders — Runs every hour ───
  cron.schedule('0 * * * *', async () => {
    try {
      await runDeliveryReminders();
    } catch (err) {
      console.error('Scheduled delivery cron error:', err.message);
    }
  });

  // ─── Payment Reminder — Daily at 9 AM ───
  cron.schedule('0 9 * * *', async () => {
    try {
      await runPaymentReminders();
    } catch (err) {
      console.error('Payment reminder cron error:', err.message);
    }
  });

  console.log('⏱️ Cron jobs initialized with distributed locks + job queue');
};

module.exports = {
  initCronJobs,
  runLockedScheduledBackup,
  runDeliveryReminders,
  runPaymentReminders
};
