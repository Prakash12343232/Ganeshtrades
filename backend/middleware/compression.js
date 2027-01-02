const zlib = require('zlib');
const compression = require('compression');

const DEFAULT_THRESHOLD = 1024;
const COMPRESSIBLE_CONTENT_TYPE = /^(text\/|application\/(json|javascript|x-javascript|xml|xhtml\+xml|ld\+json|manifest\+json)|image\/svg\+xml)/i;

const gzipFallback = compression({ threshold: DEFAULT_THRESHOLD });

function isCompressibleContentType(contentType) {
  if (!contentType) return false;
  const mime = String(contentType).split(';')[0].trim();
  return COMPRESSIBLE_CONTENT_TYPE.test(mime);
}

function acceptsBrotli(req) {
  const header = req.headers['accept-encoding'];
  if (!header || typeof header !== 'string') return false;
  return /\bbr\b/i.test(header);
}

function appendVaryAcceptEncoding(res) {
  const existing = res.getHeader('Vary');
  if (!existing) {
    res.setHeader('Vary', 'Accept-Encoding');
    return;
  }
  const str = Array.isArray(existing) ? existing.join(', ') : String(existing);
  if (!/\bAccept-Encoding\b/i.test(str)) {
    res.setHeader('Vary', `${str}, Accept-Encoding`);
  }
}

/**
 * Brotli-first HTTP compression middleware for text & JSON responses,
 * falling back to `compression` (gzip/deflate) when client does not advertise `br`.
 */
function brotliCompression(options = {}) {
  const threshold = Number.isFinite(options.threshold) ? options.threshold : DEFAULT_THRESHOLD;
  const quality = Number.isFinite(options.quality) ? options.quality : 4;

  return function compressionMiddleware(req, res, next) {
    if (req.headers['x-no-compression'] || req.method === 'HEAD') {
      return next();
    }

    if (!acceptsBrotli(req)) {
      return gzipFallback(req, res, next);
    }

    const origWrite = res.write;
    const origEnd = res.end;
    const origWriteHead = res.writeHead;

    let decided = false;
    let useBrotli = false;
    let brotliStream = null;
    let bufferedChunks = [];
    let bufferedSize = 0;

    const cleanup = () => {
      if (brotliStream) {
        brotliStream.removeAllListeners();
        try { brotliStream.destroy(); } catch { /* ignore */ }
        brotliStream = null;
      }
    };

    res.on('close', cleanup);

    const startBrotli = () => {
      useBrotli = true;
      decided = true;

      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'br');
      appendVaryAcceptEncoding(res);

      brotliStream = zlib.createBrotliCompress({
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: quality
        }
      });

      brotliStream.on('data', (chunk) => {
        if (!origWrite.call(res, chunk)) {
          brotliStream.pause();
        }
      });

      brotliStream.on('end', () => {
        origEnd.call(res);
      });

      brotliStream.on('error', () => {
        cleanup();
      });

      res.on('drain', () => {
        if (brotliStream) brotliStream.resume();
      });

      for (const item of bufferedChunks) {
        brotliStream.write(item.chunk, item.encoding);
      }
      bufferedChunks = [];
    };

    const passthrough = () => {
      decided = true;
      useBrotli = false;
      for (const item of bufferedChunks) {
        origWrite.call(res, item.chunk, item.encoding);
      }
      bufferedChunks = [];
    };

    const evaluateEligibility = (incomingBytes = 0) => {
      if (res.statusCode === 204 || res.statusCode === 304) return false;
      if (res.getHeader('Content-Encoding')) return false;
      const contentType = res.getHeader('Content-Type');
      if (!isCompressibleContentType(contentType)) return false;

      const contentLengthHeader = res.getHeader('Content-Length');
      if (contentLengthHeader !== undefined) {
        const len = Number(contentLengthHeader);
        if (Number.isFinite(len) && len < threshold) return false;
      }

      return bufferedSize + incomingBytes >= threshold;
    };

    res.writeHead = function patchedWriteHead(statusCode, reasonPhrase, headers) {
      if (typeof reasonPhrase === 'object' && reasonPhrase !== null) {
        headers = reasonPhrase;
        reasonPhrase = undefined;
      }

      if (headers) {
        for (const [key, val] of Object.entries(headers)) {
          res.setHeader(key, val);
        }
      }

      if (!decided) {
        const contentLengthHeader = res.getHeader('Content-Length');
        const knownLen = contentLengthHeader !== undefined ? Number(contentLengthHeader) : null;
        const canCompressStream =
          statusCode !== 204 &&
          statusCode !== 304 &&
          !res.getHeader('Content-Encoding') &&
          isCompressibleContentType(res.getHeader('Content-Type')) &&
          (knownLen === null || !Number.isFinite(knownLen) || knownLen >= threshold);

        if (canCompressStream) {
          startBrotli();
        } else {
          passthrough();
        }
      }

      if (useBrotli) {
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', 'br');
        appendVaryAcceptEncoding(res);
      }

      return reasonPhrase !== undefined
        ? origWriteHead.call(res, statusCode, reasonPhrase)
        : origWriteHead.call(res, statusCode);
    };

    res.write = function patchedWrite(chunk, encoding, callback) {
      if (typeof encoding === 'function') {
        callback = encoding;
        encoding = undefined;
      }

      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || '', encoding || 'utf8');

      if (!decided) {
        if (res.statusCode === 204 || res.statusCode === 304 || res.getHeader('Content-Encoding') || !isCompressibleContentType(res.getHeader('Content-Type'))) {
          passthrough();
        } else if (bufferedSize + buf.length >= threshold) {
          startBrotli();
        } else {
          bufferedChunks.push({ chunk: buf, encoding });
          bufferedSize += buf.length;
          if (typeof callback === 'function') callback();
          return true;
        }
      }

      if (useBrotli && brotliStream) {
        return brotliStream.write(buf, callback);
      }
      return origWrite.call(res, buf, callback);
    };

    res.end = function patchedEnd(chunk, encoding, callback) {
      if (typeof chunk === 'function') {
        callback = chunk;
        chunk = undefined;
        encoding = undefined;
      } else if (typeof encoding === 'function') {
        callback = encoding;
        encoding = undefined;
      }

      const buf = chunk !== undefined && chunk !== null
        ? (Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding || 'utf8'))
        : Buffer.alloc(0);

      if (!decided) {
        if (evaluateEligibility(buf.length)) {
          startBrotli();
        } else {
          passthrough();
        }
      }

      if (useBrotli && brotliStream) {
        if (typeof callback === 'function') {
          res.once('finish', callback);
        }
        if (buf.length > 0) {
          brotliStream.write(buf);
        }
        brotliStream.end();
        return res;
      }

      if (buf.length > 0) {
        return origEnd.call(res, buf, callback);
      }
      return origEnd.call(res, callback);
    };

    next();
  };
}

module.exports = brotliCompression;
module.exports.isCompressibleContentType = isCompressibleContentType;
