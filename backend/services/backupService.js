const mongoose = require('mongoose');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { validateBackupFilename, resolveBackupPath } = require('../utils/security');
const logger = require('../utils/logger');
const Backup = require('../models/Backup');

const BACKUP_DIR = path.join(__dirname, '../backups');
const EXCLUDED_MODELS = new Set(['Backup', 'DistributedLock', 'BackgroundJob', 'IdempotencyKey']);

const DEFAULT_RETENTION = {
  daily: Math.max(1, Number(process.env.BACKUP_RETENTION_DAILY) || 14),
  weekly: Math.max(1, Number(process.env.BACKUP_RETENTION_WEEKLY) || 8),
  monthly: Math.max(1, Number(process.env.BACKUP_RETENTION_MONTHLY) || 12),
  manual: Math.max(1, Number(process.env.BACKUP_RETENTION_MANUAL) || 10)
};

function getBackupsBucket() {
  if (!mongoose.connection || !mongoose.connection.db) {
    throw new Error('Database connection not established for backup GridFS');
  }
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'backups'
  });
}

async function uploadBackupToGridFS(filename, buffer) {
  const bucket = getBackupsBucket();
  const uploadStream = bucket.openUploadStream(filename, {
    contentType: 'application/json',
    metadata: { uploadedAt: new Date(), kind: 'database_backup' }
  });
  await new Promise((resolve, reject) => {
    uploadStream.on('error', reject);
    uploadStream.on('finish', resolve);
    uploadStream.end(buffer);
  });
  return uploadStream.id;
}

async function readBackupFromGridFS(fileId) {
  const bucket = getBackupsBucket();
  const chunks = [];
  await new Promise((resolve, reject) => {
    const stream = bucket.openDownloadStream(new mongoose.Types.ObjectId(fileId));
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return Buffer.concat(chunks).toString('utf-8');
}

async function readBackupContent(safeName, record) {
  if (record && record.fileId) {
    return readBackupFromGridFS(record.fileId);
  }
  const filepath = resolveBackupPath(safeName, BACKUP_DIR);
  if (!fs.existsSync(filepath)) {
    throw new Error('Backup file not found');
  }
  return fs.readFileSync(filepath, 'utf-8');
}

function sha256Hex(bufferOrString) {
  return crypto.createHash('sha256').update(bufferOrString).digest('hex');
}

async function verifyBackupIntegrity(filename) {
  const safeName = validateBackupFilename(filename);
  const record = await Backup.findOne({ filename: safeName, status: 'completed' }).sort({ createdAt: -1 });
  const fileContent = await readBackupContent(safeName, record);
  const actualChecksum = sha256Hex(Buffer.from(fileContent, 'utf-8'));

  if (record?.checksum && record.checksum !== actualChecksum) {
    record.verificationStatus = 'corrupted';
    await record.save();
    throw new Error('Backup checksum verification failed (file may be corrupted)');
  }

  let data;
  try {
    data = JSON.parse(fileContent);
  } catch (err) {
    if (record) {
      record.verificationStatus = 'corrupted';
      await record.save();
    }
    throw new Error(`Backup archive contains invalid JSON: ${err.message}`);
  }

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Backup archive has invalid root structure');
  }

  let documentCount = 0;
  const collections = {};
  for (const [modelName, docs] of Object.entries(data)) {
    if (!Array.isArray(docs)) {
      throw new Error(`Backup collection '${modelName}' is not an array`);
    }
    collections[modelName] = docs.length;
    documentCount += docs.length;
  }

  if (record) {
    record.verificationStatus = 'verified';
    record.verifiedAt = new Date();
    if (!record.checksum) record.checksum = actualChecksum;
    if (!record.documentCount) record.documentCount = documentCount;
    await record.save();
  }

  return {
    filename: safeName,
    valid: true,
    checksum: actualChecksum,
    documentCount,
    collections,
    verifiedAt: new Date()
  };
}

const performBackup = async (type = 'manual') => {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `backup_${type}_${timestamp}.json`;

  const backupRecord = await Backup.create({
    filename,
    type,
    status: 'pending',
    storageProvider: 'gridfs'
  });

  try {
    const data = {};
    let totalDocuments = 0;
    const modelNames = mongoose.modelNames();

    for (const modelName of modelNames) {
      if (EXCLUDED_MODELS.has(modelName)) continue;
      const Model = mongoose.model(modelName);
      const hiddenFields = [];
      Model.schema.eachPath((pathname, schemaType) => {
        if (schemaType && schemaType.options && schemaType.options.select === false) {
          hiddenFields.push(`+${pathname}`);
        }
      });
      const query = Model.find({});
      if (hiddenFields.length > 0) {
        query.select(hiddenFields.join(' '));
      }
      const docs = await query.lean();
      data[modelName] = docs;
      totalDocuments += docs.length;
    }

    const jsonData = JSON.stringify(data, null, 2);
    const jsonBuffer = Buffer.from(jsonData, 'utf-8');
    const checksum = sha256Hex(jsonBuffer);

    try {
      const fileId = await uploadBackupToGridFS(filename, jsonBuffer);
      backupRecord.fileId = fileId;
      backupRecord.storageProvider = 'gridfs';
    } catch (gridFsErr) {
      // Fallback to local disk only if GridFS cannot be written
      if (!fs.existsSync(BACKUP_DIR)) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
      }
      const filepath = path.join(BACKUP_DIR, filename);
      fs.writeFileSync(filepath, jsonBuffer);
      backupRecord.storageProvider = 'local';
      logger.warn('Backup GridFS fallback to local disk', { reason: gridFsErr.message });
    }

    if (process.env.KEEP_LOCAL_BACKUP_CACHE === 'true') {
      if (!fs.existsSync(BACKUP_DIR)) {
        fs.mkdirSync(BACKUP_DIR, { recursive: true });
      }
      fs.writeFileSync(path.join(BACKUP_DIR, filename), jsonBuffer);
    }

    backupRecord.status = 'completed';
    backupRecord.size = jsonBuffer.length;
    backupRecord.checksum = checksum;
    backupRecord.documentCount = totalDocuments;
    await backupRecord.save();

    if (process.env.BACKUP_VERIFY_ON_CREATE !== 'false') {
      await verifyBackupIntegrity(filename).catch((verifyErr) => {
        logger.error('Automated post-backup integrity verification failed', {
          filename,
          error: verifyErr
        });
      });
    }

    return await Backup.findById(backupRecord._id);
  } catch (error) {
    backupRecord.status = 'failed';
    backupRecord.error = error.message;
    await backupRecord.save();
    logger.error('Database backup failed', { type, filename, error });
    throw error;
  }
};

async function getBackupDownloadInfo(filename) {
  const safeName = validateBackupFilename(filename);
  const record = await Backup.findOne({ filename: safeName, status: 'completed' }).sort({ createdAt: -1 }).lean();

  if (record && record.fileId && mongoose.connection?.db) {
    const bucket = getBackupsBucket();
    const files = await bucket.find({ _id: new mongoose.Types.ObjectId(record.fileId) }).toArray();
    if (files.length > 0) {
      return {
        source: 'gridfs',
        filename: safeName,
        stream: bucket.openDownloadStream(files[0]._id)
      };
    }
  }

  const filepath = resolveBackupPath(safeName, BACKUP_DIR);
  if (fs.existsSync(filepath)) {
    return {
      source: 'local',
      filename: safeName,
      filepath
    };
  }

  return null;
}

const restoreBackup = async (filename) => {
  const safeName = validateBackupFilename(filename);
  const record = await Backup.findOne({ filename: safeName, status: 'completed' }).sort({ createdAt: -1 }).lean();

  // Verify checksum & JSON structure BEFORE wiping any live collections
  await verifyBackupIntegrity(safeName);
  const fileContent = await readBackupContent(safeName, record);

  try {
    const data = JSON.parse(fileContent);

    for (const modelName of Object.keys(data)) {
      if (mongoose.modelNames().includes(modelName) && !EXCLUDED_MODELS.has(modelName)) {
        const Model = mongoose.model(modelName);
        await Model.deleteMany({});
        if (Array.isArray(data[modelName]) && data[modelName].length > 0) {
          await Model.insertMany(data[modelName], { ordered: true });
        }
      }
    }

    logger.info('Database restore completed', { filename: safeName });
    return true;
  } catch (error) {
    logger.error('Database restore failed', { filename: safeName, error });
    throw error;
  }
};

async function pruneOldBackups(retentionOverrides = {}) {
  const limits = { ...DEFAULT_RETENTION, ...retentionOverrides };
  let removedCount = 0;
  let bucket = null;
  try {
    bucket = getBackupsBucket();
  } catch {
    bucket = null;
  }

  for (const [type, keepCount] of Object.entries(limits)) {
    const docs = await Backup.find({ type, status: 'completed' })
      .sort({ createdAt: -1 })
      .skip(keepCount)
      .lean();

    for (const old of docs) {
      if (old.fileId && bucket) {
        await bucket.delete(new mongoose.Types.ObjectId(old.fileId)).catch(() => {});
      }
      const localPath = path.join(BACKUP_DIR, old.filename);
      if (fs.existsSync(localPath)) {
        fs.unlinkSync(localPath);
      }
      await Backup.deleteOne({ _id: old._id });
      removedCount += 1;
    }
  }

  return { removedCount };
}

module.exports = {
  performBackup,
  restoreBackup,
  verifyBackupIntegrity,
  getBackupDownloadInfo,
  pruneOldBackups
};
