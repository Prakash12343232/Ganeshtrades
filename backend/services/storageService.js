const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const cloudinary = require('cloudinary').v2;
const mongoose = require('mongoose');
const { sanitizeFilename, validateMagicBytes } = require('../middleware/imageSecurity');

// Configure Cloudinary if env vars are present
if (process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET
  });
}

/**
 * Helper to get MongoDB GridFSBucket
 */
function getGridFSBucket() {
  if (!mongoose.connection || !mongoose.connection.db) {
    throw new Error('Database connection not established for GridFS');
  }
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: 'product_photos'
  });
}

/**
 * Optimize image buffer using Sharp
 * - Resizes max 1200x1200px maintaining aspect ratio
 * - Converts to WebP format (quality 82)
 */
async function optimizeImage(buffer) {
  try {
    const sharpInstance = sharp(buffer);
    const metadata = await sharpInstance.metadata();

    const pipeline = sharpInstance
      .resize({
        width: 1200,
        height: 1200,
        fit: 'inside',
        withoutEnlargement: true
      })
      .webp({ quality: 82 });

    const optimizedBuffer = await pipeline.toBuffer();
    const resultMeta = await sharp(optimizedBuffer).metadata();

    return {
      buffer: optimizedBuffer,
      width: resultMeta.width || metadata.width || 800,
      height: resultMeta.height || metadata.height || 800,
      format: 'webp',
      mimeType: 'image/webp',
      size: optimizedBuffer.length
    };
  } catch (err) {
    console.warn('⚠️ Sharp optimization failed, using original buffer:', err.message);
    return {
      buffer,
      width: 800,
      height: 800,
      format: 'jpeg',
      mimeType: 'image/jpeg',
      size: buffer.length
    };
  }
}

function detectOriginalMime(buffer, originalName = '') {
  const magicMime = validateMagicBytes(buffer);
  if (magicMime) return magicMime;
  const lower = String(originalName).toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

function uploadToCloudinary(buffer, options) {
  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { timeout: Number(process.env.CLOUDINARY_TIMEOUT_MS) || 20000, ...options },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    uploadStream.end(buffer);
  });
}

async function uploadToGridFS(bucket, filename, contentType, buffer, metadata = {}) {
  const uploadStream = bucket.openUploadStream(filename, {
    contentType,
    metadata: { ...metadata, uploadedAt: new Date() }
  });
  await new Promise((resolve, reject) => {
    uploadStream.on('error', reject);
    uploadStream.on('finish', resolve);
    uploadStream.end(buffer);
  });
  return uploadStream.id.toString();
}

function writeLocalUpload(filename, buffer) {
  const uploadsDir = path.join(__dirname, '../uploads');
  if (!fs.existsSync(uploadsDir)) {
    fs.mkdirSync(uploadsDir, { recursive: true });
  }
  const localFilePath = path.join(uploadsDir, filename);
  fs.writeFileSync(localFilePath, buffer);
}

function unlinkLocalByUrlOrFilename(url, filename) {
  const uploadsDir = path.join(__dirname, '../uploads');
  const candidates = new Set();
  if (url && String(url).startsWith('/uploads/')) {
    candidates.add(path.basename(url));
  }
  if (filename) {
    candidates.add(path.basename(filename));
  }
  for (const name of candidates) {
    const filePath = path.join(uploadsDir, name);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  }
}

/**
 * Process & Upload Product Image
 * Converts to optimized WebP AND keeps the untouched original file across
 * Cloudinary (Cloud CDN), GridFS (MongoDB), or Local Disk.
 */
async function uploadProductImage(fileBuffer, originalName = 'product.jpg') {
  if (!fileBuffer || fileBuffer.length === 0) {
    throw new Error('Empty file buffer provided for image upload');
  }

  // 1. Optimize image (resize & compress to webp) while retaining original buffer + MIME
  const originalMime = detectOriginalMime(fileBuffer, originalName);
  const optimized = await optimizeImage(fileBuffer);
  const webpFileName = sanitizeFilename(originalName, optimized.mimeType || 'image/webp');
  const originalFileName = `orig-${sanitizeFilename(originalName, originalMime)}`;

  // Check Cloudinary configuration first
  const hasCloudinary = process.env.CLOUDINARY_CLOUD_NAME &&
                        process.env.CLOUDINARY_API_KEY &&
                        process.env.CLOUDINARY_API_SECRET;

  if (hasCloudinary) {
    const [webpResult, origResult] = await Promise.all([
      uploadToCloudinary(optimized.buffer, {
        folder: 'ganesh_trades/products',
        format: 'webp',
        public_id: webpFileName.replace(/\.[^/.]+$/, '')
      }),
      uploadToCloudinary(fileBuffer, {
        folder: 'ganesh_trades/products/originals',
        resource_type: 'image',
        public_id: originalFileName.replace(/\.[^/.]+$/, '')
      })
    ]);

    return {
      url: webpResult.secure_url,
      public_id: webpResult.public_id,
      filename: webpFileName,
      storageProvider: 'cloudinary',
      width: webpResult.width || optimized.width,
      height: webpResult.height || optimized.height,
      mimeType: optimized.mimeType || 'image/webp',
      size: webpResult.bytes || optimized.size,
      originalUrl: origResult.secure_url,
      originalPublic_id: origResult.public_id,
      originalFilename: originalFileName,
      originalMimeType: originalMime,
      originalSize: origResult.bytes || fileBuffer.length
    };
  }

  // Fallback 1: MongoDB GridFS (Production-compatible, safe for Render/Vercel/Atlas)
  try {
    const bucket = getGridFSBucket();
    const [webpFileId, origFileId] = await Promise.all([
      uploadToGridFS(bucket, webpFileName, optimized.mimeType || 'image/webp', optimized.buffer, {
        originalName,
        variant: 'webp',
        width: optimized.width,
        height: optimized.height
      }),
      uploadToGridFS(bucket, originalFileName, originalMime, fileBuffer, {
        originalName,
        variant: 'original',
        isOriginal: true
      })
    ]);

    // Only mirror to local disk when explicitly opted in; shared GridFS keeps servers stateless.
    if (process.env.KEEP_LOCAL_UPLOAD_CACHE === 'true') {
      writeLocalUpload(webpFileName, optimized.buffer);
      writeLocalUpload(originalFileName, fileBuffer);
    }

    return {
      url: `/api/media/${webpFileId}`,
      fileId: webpFileId,
      filename: webpFileName,
      storageProvider: 'gridfs',
      width: optimized.width,
      height: optimized.height,
      mimeType: optimized.mimeType || 'image/webp',
      size: optimized.size,
      originalUrl: `/api/media/${origFileId}`,
      originalFileId: origFileId,
      originalFilename: originalFileName,
      originalMimeType: originalMime,
      originalSize: fileBuffer.length
    };
  } catch (gridFsErr) {
    console.warn('⚠️ GridFS upload fallback to local disk:', gridFsErr.message);

    // Fallback 2: Local Filesystem
    writeLocalUpload(webpFileName, optimized.buffer);
    writeLocalUpload(originalFileName, fileBuffer);

    return {
      url: `/uploads/${webpFileName}`,
      filename: webpFileName,
      storageProvider: 'local',
      width: optimized.width,
      height: optimized.height,
      mimeType: optimized.mimeType || 'image/webp',
      size: optimized.size,
      originalUrl: `/uploads/${originalFileName}`,
      originalFilename: originalFileName,
      originalMimeType: originalMime,
      originalSize: fileBuffer.length
    };
  }
}

/**
 * Delete image (both WebP and preserved original) from storage provider
 */
async function deleteProductImage(meta) {
  if (!meta) return;

  try {
    if (meta.storageProvider === 'cloudinary') {
      const destroyTasks = [];
      if (meta.public_id) destroyTasks.push(cloudinary.uploader.destroy(meta.public_id));
      if (meta.originalPublic_id) destroyTasks.push(cloudinary.uploader.destroy(meta.originalPublic_id));
      await Promise.all(destroyTasks);
    } else if (meta.storageProvider === 'gridfs') {
      const bucket = getGridFSBucket();
      if (meta.fileId) {
        await bucket.delete(new mongoose.Types.ObjectId(meta.fileId));
      }
      if (meta.originalFileId) {
        await bucket.delete(new mongoose.Types.ObjectId(meta.originalFileId)).catch(() => {});
      }
    }

    // Delete local files (both WebP and original) if present
    unlinkLocalByUrlOrFilename(meta.url, meta.filename);
    unlinkLocalByUrlOrFilename(meta.originalUrl, meta.originalFilename);
  } catch (err) {
    console.warn('⚠️ Delete product image notice:', err.message);
  }
}

module.exports = {
  uploadProductImage,
  deleteProductImage,
  optimizeImage
};
