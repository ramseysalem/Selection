import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import { verifyToken, AuthRequest } from '../middleware/auth';
import { wardrobeStore, ClothingCategory, ClothingSubcategory, Season, Occasion } from '../models/WardrobeItemPG';
import { imageStorageService } from '../services/imageStorageService';
import { checkBudget, enqueueAnalysis } from '../services/analysisQueue';
import { aiVisionService } from '../services/aiVisionService';
import { refundAnalysisBudget } from '../lib/budget';
import { getRecommendations, recommendationRequestSchema } from '../services/recommendationService';

const router = express.Router();

// Configure multer for file uploads (store in memory for now)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  },
});

// Validation schemas
const createWardrobeItemSchema = z.object({
  name: z.string().min(1).max(100),
  category: z.nativeEnum(ClothingCategory).optional(), // Made optional for AI analysis
  subcategory: z.nativeEnum(ClothingSubcategory).optional(),
  color_primary: z.string().min(1).optional(), // Made optional for AI analysis
  color_secondary: z.string().optional(),
  brand: z.string().optional(),
  size: z.string().optional(),
  material: z.string().optional(),
  season: z.array(z.nativeEnum(Season)).default([Season.ALL_SEASONS]),
  occasion: z.array(z.nativeEnum(Occasion)).default([Occasion.CASUAL]),
  tags: z.array(z.string()).default([]),
  is_favorite: z.boolean().default(false)
});

const updateWardrobeItemSchema = createWardrobeItemSchema.partial();

// Get wardrobe item image (public endpoint - redirects to S3)
router.get('/:id/image', async (req, res) => {
  try {
    const item = await wardrobeStore.findById(req.params.id);

    if (!item) {
      return res.status(404).json({ error: 'Wardrobe item not found' });
    }

    // All images are now on S3 - redirect to the S3 URL
    if (item.image_url) {
      console.log(`🔗 [IMAGE] Redirecting to S3: ${item.image_url}`);
      return res.redirect(item.image_url);
    }

    // No image found
    return res.status(404).json({ error: 'Image not found' });

  } catch (error) {
    console.error('Get wardrobe item image error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get wardrobe item thumbnail (public endpoint - redirects to S3)
router.get('/:id/thumbnail', async (req, res) => {
  try {
    console.log(`📸 [THUMBNAIL] Request for item: ${req.params.id}`);
    const item = await wardrobeStore.findById(req.params.id);

    if (!item) {
      console.log(`❌ [THUMBNAIL] Item not found: ${req.params.id}`);
      return res.status(404).json({ error: 'Wardrobe item not found' });
    }

    console.log(`✅ [THUMBNAIL] Item found. thumbnail_url: ${item.thumbnail_url}, image_url: ${item.image_url}`);

    // Prefer thumbnail, fallback to main image
    const imageUrl = item.thumbnail_url || item.image_url;

    if (imageUrl) {
      console.log(`🔗 [THUMBNAIL] Redirecting to S3: ${imageUrl}`);
      return res.redirect(imageUrl);
    }

    // No image found
    console.log(`❌ [THUMBNAIL] No image URL found for item: ${req.params.id}`);
    return res.status(404).json({ error: 'Image not found' });

  } catch (error) {
    console.error('Get wardrobe item thumbnail error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Apply authentication to all other routes
router.use(verifyToken);

// Get all wardrobe items for user
router.get('/', async (req: AuthRequest, res) => {
  try {
    const items = await wardrobeStore.findByUserId(req.user!.id);
    res.json({ items });
  } catch (error) {
    console.error('Get wardrobe items error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get wardrobe items by category
router.get('/category/:category', async (req: AuthRequest, res) => {
  try {
    const category = req.params.category as ClothingCategory;
    
    if (!Object.values(ClothingCategory).includes(category)) {
      return res.status(400).json({ error: 'Invalid category' });
    }

    const items = await wardrobeStore.findByUserIdAndCategory(req.user!.id, category);
    res.json({ items });
  } catch (error) {
    console.error('Get wardrobe items by category error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get wardrobe statistics
router.get('/stats', async (req: AuthRequest, res) => {
  try {
    const stats = await wardrobeStore.getStatsByUserId(req.user!.id);
    const totalItems = Object.values(stats).reduce((sum, count) => sum + count, 0);
    
    res.json({ 
      stats,
      totalItems,
      categories: Object.keys(ClothingCategory),
      subcategories: Object.keys(ClothingSubcategory)
    });
  } catch (error) {
    console.error('Get wardrobe stats error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Add new wardrobe item. Stores the image, creates the row with analysis_status = 'pending' and returns 202;
// AI feature extraction runs asynchronously (queue worker, or in-process when Redis is unavailable).
router.post('/items', upload.single('image'), async (req: AuthRequest, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Image file is required' });
    }

    let tags: string[] = [];
    try {
      tags = req.body.tags ? JSON.parse(req.body.tags) : [];
    } catch {
      return res.status(400).json({ error: 'tags must be a JSON array' });
    }
    const userCategory = Object.values(ClothingCategory).includes(req.body.category) ? (req.body.category as ClothingCategory) : undefined;

    const validated = createWardrobeItemSchema.parse({
      name: req.body.name || req.file.originalname.replace(/\.[^/.]+$/, '') || 'New item',
      category: userCategory,
      brand: req.body.brand || undefined,
      size: req.body.size || undefined,
      tags,
    });

    // Reserve today's AI budget before storing anything (429 if the daily cap is reached).
    const budgetReserved = aiVisionService.available;
    if (budgetReserved) await checkBudget(req.user!.id);

    let imageResult;
    try {
      imageResult = await imageStorageService.uploadImage(req.file.buffer, req.file.originalname, req.file.mimetype, req.user!.id);
    } catch (err) {
      if (budgetReserved) await refundAnalysisBudget(req.user!.id);
      throw err;
    }

    // Placeholder attributes until analysis completes (items in pending/processing are excluded from recommendations).
    const newItem = await wardrobeStore.create({
      ...validated,
      category: userCategory ?? ClothingCategory.TOPS,
      color_primary: '#808080',
      season: [Season.ALL_SEASONS],
      occasion: [Occasion.CASUAL],
      user_id: req.user!.id,
      image_url: imageResult.url,
      image_s3_key: imageResult.s3Key,
      thumbnail_url: imageResult.thumbnailUrl,
      image_optimized_size: imageResult.size,
      storage_type: imageResult.storageType,
      ai_analyzed: false,
      analysis_status: 'pending',
    });

    const mode = await enqueueAnalysis(
      { itemId: newItem.id, userId: req.user!.id, userCategory, mode: 'full' },
      { buffer: req.file.buffer, mimeType: req.file.mimetype },
      { budgetAlreadyConsumed: budgetReserved },
    );

    const { image_data, ...itemResponse } = newItem;
    res.status(202).json({
      message: mode === 'unavailable' ? 'Item saved; AI analysis is unavailable — please add details manually' : 'Item saved; analysis in progress',
      item: { ...itemResponse, analysis_status: mode === 'unavailable' ? 'failed' : 'pending' },
      analysis: { status: mode === 'unavailable' ? 'failed' : 'pending', mode },
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.errors });
    }
    if (error instanceof Error && error.name === 'AnalysisBudgetError') {
      return res.status(429).json({ error: error.message });
    }
    console.error('Create wardrobe item error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Analysis status for polling ("Analyzing…" badges)
router.get('/items/status', async (req: AuthRequest, res) => {
  try {
    const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 100);
    if (ids.length === 0 || !ids.every(id => /^[0-9a-f-]{36}$/i.test(id))) {
      return res.status(400).json({ error: 'ids must be a comma-separated list of item ids' });
    }
    const items = await wardrobeStore.findStatusByIds(req.user!.id, ids);
    res.json({ items });
  } catch (error) {
    console.error('Item status error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Get single wardrobe item
router.get('/:id', async (req: AuthRequest, res) => {
  try {
    const item = await wardrobeStore.findById(req.params.id);
    
    if (!item) {
      return res.status(404).json({ error: 'Wardrobe item not found' });
    }

    if (item.user_id !== req.user!.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Return item without image data for response
    const { image_data, ...itemResponse } = item;
    res.json({ item: itemResponse });
  } catch (error) {
    console.error('Get wardrobe item error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Update wardrobe item
router.put('/:id', upload.single('image'), async (req: AuthRequest, res) => {
  try {
    const item = await wardrobeStore.findById(req.params.id);

    if (!item) {
      return res.status(404).json({ error: 'Wardrobe item not found' });
    }

    if (item.user_id !== req.user!.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Handle both JSON body and FormData with nested JSON string
    let updateData = {};
    if (req.body.data) {
      // FormData: data is sent as a stringified JSON
      try {
        updateData = JSON.parse(req.body.data);
      } catch (parseError) {
        console.error('Failed to parse req.body.data:', parseError);
        return res.status(400).json({ error: 'Invalid JSON in data field' });
      }
    } else if (Object.keys(req.body).length > 0) {
      // Direct JSON body (without file upload)
      updateData = req.body;
    }

    const validatedData = updateWardrobeItemSchema.parse(updateData);

    const updates: any = { ...validatedData };

    // If new image is uploaded, upload to S3
    if (req.file) {
      console.log('📁 [STORAGE] Uploading updated image to S3...');
      const imageResult = await imageStorageService.uploadImage(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype,
        req.user!.id
      );

      updates.image_url = imageResult.url;
      updates.image_s3_key = imageResult.s3Key;
      updates.thumbnail_url = imageResult.thumbnailUrl;
      updates.image_optimized_size = imageResult.size;
      updates.storage_type = 's3';
    }

    const updatedItem = await wardrobeStore.update(req.params.id, updates);
    
    if (!updatedItem) {
      return res.status(404).json({ error: 'Failed to update item' });
    }

    // Return item without image data for response
    const { image_data, ...itemResponse } = updatedItem;
    res.json({ 
      message: 'Wardrobe item updated successfully', 
      item: itemResponse 
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.errors });
    }

    console.error('Update wardrobe item error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Delete wardrobe item
router.delete('/:id', async (req: AuthRequest, res) => {
  try {
    const item = await wardrobeStore.findById(req.params.id);

    if (!item) {
      return res.status(404).json({ error: 'Wardrobe item not found' });
    }

    if (item.user_id !== req.user!.id) {
      return res.status(403).json({ error: 'Access denied' });
    }

    // Delete image from S3 if it exists
    if (item.storage_type === 's3' && item.image_s3_key) {
      try {
        console.log(`🗑️ [S3] Deleting image from S3: ${item.image_s3_key}`);
        await imageStorageService.deleteImage(item);
      } catch (s3Error) {
        console.warn(`⚠️ [S3] Failed to delete from S3, continuing with DB delete:`, s3Error);
        // Don't fail the whole operation if S3 delete fails
      }
    }

    // Delete from database
    const deleted = await wardrobeStore.delete(req.params.id);

    if (!deleted) {
      return res.status(500).json({ error: 'Failed to delete item' });
    }

    res.json({ message: 'Wardrobe item and associated images deleted successfully' });
  } catch (error) {
    console.error('Delete wardrobe item error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Outfit recommendations — Recommendation Engine v2 (deterministic math + seeded randomness; no LLM).
router.post('/recommendations', async (req: AuthRequest, res) => {
  try {
    const body = recommendationRequestSchema.parse(req.body ?? {});
    const result = await getRecommendations(req.user!.id, body);
    res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input', details: error.errors });
    }
    console.error('Recommendations error:', error);
    res.status(500).json({ error: 'Failed to generate recommendations' });
  }
});

export default router;