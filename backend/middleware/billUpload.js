const multer = require('multer');
const path = require('path');
const { validateMagicBytes } = require('./imageSecurity');

const ALLOWED_BILL_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf'
]);

const ALLOWED_BILL_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf']);
const MAX_BILL_SIZE = 15 * 1024 * 1024; // 15MB

function validateBillMagicBytes(buffer) {
  if (!buffer || buffer.length < 5) return false;
  // PDF starts with "%PDF-" (25 50 44 46 2D)
  if (
    buffer[0] === 0x25 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x44 &&
    buffer[3] === 0x46 &&
    buffer[4] === 0x2d
  ) {
    return 'application/pdf';
  }
  return validateMagicBytes(buffer);
}

const billFileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const extValid = ALLOWED_BILL_EXTS.has(ext);
  const mimeValid = ALLOWED_BILL_MIMES.has(file.mimetype);

  if (extValid && mimeValid) {
    return cb(null, true);
  }
  cb(new Error(`Only PDF or image bills (PDF, JPG, JPEG, PNG, WebP) are allowed. Received: ${ext || file.mimetype}`));
};

const billUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BILL_SIZE },
  fileFilter: billFileFilter
});

module.exports = {
  billUpload,
  validateBillMagicBytes,
  ALLOWED_BILL_MIMES,
  ALLOWED_BILL_EXTS,
  MAX_BILL_SIZE
};
