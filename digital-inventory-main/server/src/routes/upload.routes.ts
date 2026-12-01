import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();

const uploadDir = process.env.VERCEL
  ? path.join('/tmp', 'uploads')
  : path.join(process.cwd(), 'uploads');

if (!fs.existsSync(uploadDir)) {
  try {
    fs.mkdirSync(uploadDir, { recursive: true });
  } catch {}
}

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp'];
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const cleanBase = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_-]/g, '_');
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    cb(null, `${cleanBase}-${uniqueSuffix}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const mime = file.mimetype.toLowerCase();

    // Explicitly reject SVG files to prevent stored XSS attacks
    if (ext === '.svg' || mime.includes('svg') || mime.includes('xml')) {
      const error = new Error('SVG uploads are strictly blocked to prevent Cross-Site Scripting (XSS).') as any;
      error.statusCode = 400;
      return cb(error);
    }

    if (ALLOWED_EXTENSIONS.includes(ext) && ALLOWED_MIME_TYPES.includes(mime)) {
      cb(null, true);
    } else {
      const error = new Error('Only raster image files (JPEG, PNG, WebP) are permitted. SVG files are not allowed.') as any;
      error.statusCode = 400;
      cb(error);
    }
  },
});

/**
 * Validates actual binary magic bytes of the uploaded file on disk.
 * Ensures the content matches legitimate JPEG, PNG, or WebP files and
 * does not contain disguised SVG XML or JavaScript vectors.
 */
export const isValidImageFile = (filePath: string): boolean => {
  try {
    if (!fs.existsSync(filePath)) return false;

    // Read first 16 bytes for magic number analysis
    const headerBuffer = Buffer.alloc(16);
    const fd = fs.openSync(filePath, 'r');
    fs.readSync(fd, headerBuffer, 0, 16, 0);
    fs.closeSync(fd);

    // JPEG signature: FF D8 FF
    const isJpeg = headerBuffer[0] === 0xff && headerBuffer[1] === 0xd8 && headerBuffer[2] === 0xff;

    // PNG signature: 89 50 4E 47 0D 0A 1A 0A
    const isPng =
      headerBuffer[0] === 0x89 &&
      headerBuffer[1] === 0x50 &&
      headerBuffer[2] === 0x4e &&
      headerBuffer[3] === 0x47 &&
      headerBuffer[4] === 0x0d &&
      headerBuffer[5] === 0x0a &&
      headerBuffer[6] === 0x1a &&
      headerBuffer[7] === 0x0a;

    // WebP signature: 'RIFF' at 0..3 and 'WEBP' at 8..11
    const isWebp =
      headerBuffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      headerBuffer.subarray(8, 12).toString('ascii') === 'WEBP';

    if (!isJpeg && !isPng && !isWebp) {
      return false;
    }

    // Inspect first 1024 bytes for embedded XML/SVG or script payloads
    const probeBuffer = Buffer.alloc(1024);
    const probeFd = fs.openSync(filePath, 'r');
    const bytesRead = fs.readSync(probeFd, probeBuffer, 0, 1024, 0);
    fs.closeSync(probeFd);

    const probeText = probeBuffer.subarray(0, bytesRead).toString('utf-8').toLowerCase();
    if (probeText.includes('<svg') || probeText.includes('<script') || probeText.includes('javascript:')) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
};

const handleMulterUpload = (req: Request, res: Response, next: NextFunction) => {
  upload.single('image')(req, res, (err: any) => {
    if (!err) {
      return next();
    }

    if (err instanceof multer.MulterError) {
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? 'Image file size must be 10MB or smaller.'
          : `Upload error: ${err.message}`;
      res.status(400).json({ success: false, message });
      return;
    }

    const statusCode = typeof err.statusCode === 'number' ? err.statusCode : 400;
    res.status(statusCode).json({ success: false, message: err.message || 'File upload rejected.' });
  });
};

// POST /api/upload - Strictly restricted to OWNER and STAFF; blocks SVG and validates magic bytes
router.post(
  '/',
  authenticate,
  requireRole(['OWNER', 'STAFF']),
  handleMulterUpload,
  (req: Request, res: Response, next: NextFunction) => {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, message: 'No file uploaded.' });
        return;
      }

      // Verify file magic bytes signature
      const valid = isValidImageFile(req.file.path);
      if (!valid) {
        // Immediately remove invalid file from storage
        try {
          fs.unlinkSync(req.file.path);
        } catch {}

        res.status(400).json({
          success: false,
          message: 'Invalid image file signature. The uploaded file is not a valid JPEG, PNG, or WebP image.',
        });
        return;
      }

      const publicUrl = `/uploads/${req.file.filename}`;
      res.json({
        success: true,
        url: publicUrl,
        filename: req.file.filename,
        size: req.file.size,
      });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
