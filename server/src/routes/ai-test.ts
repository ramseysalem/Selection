/**
 * Development-only AI diagnostics (mounted only when NODE_ENV !== 'production').
 * The former /test-recommendations route (LLM judging outfits) was removed: the LLM only extracts features.
 */
import express from 'express';
import multer from 'multer';
import { aiVisionService } from '../services/aiVisionService';
import { verifyToken, AuthRequest } from '../middleware/auth';

const router = express.Router();

// Configure multer for test uploads
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB limit
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  },
});

// Test AI vision analysis without saving to database
router.post('/analyze-image', verifyToken, upload.single('image'), async (req: AuthRequest, res) => {
  console.log('\n🧪 [AI TEST] Image analysis test started');
  
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Image file is required' });
    }

    console.log(`📁 [AI TEST] Received image: ${req.file.originalname}`);
    console.log(`📊 [AI TEST] File size: ${(req.file.size / 1024).toFixed(2)}KB`);
    console.log(`🎨 [AI TEST] MIME type: ${req.file.mimetype}`);

    // Test AI analysis
    const analysis = await aiVisionService.analyzeClothingImage(
      req.file.buffer, 
      req.file.mimetype
    );

    console.log('✅ [AI TEST] Analysis successful!');
    console.log('📋 [AI TEST] Results:', {
      category: analysis.category,
      colors: { primary: analysis.color_primary, secondary: analysis.color_secondary },
      confidence: analysis.confidence,
      formality: analysis.formality
    });

    res.json({
      success: true,
      analysis: {
        category: analysis.category,
        subcategory: analysis.subcategory,
        color_primary: analysis.color_primary,
        color_secondary: analysis.color_secondary,
        material: analysis.material,
        formality: analysis.formality,
        season: analysis.season,
        occasion: analysis.occasion,
        description: analysis.description,
        confidence: analysis.confidence
      },
      test_info: {
        file_name: req.file.originalname,
        file_size_kb: Math.round(req.file.size / 1024),
        mime_type: req.file.mimetype,
        openai_available: !!process.env.OPENAI_API_KEY
      }
    });

  } catch (error) {
    console.error('❌ [AI TEST] Analysis failed:', error);
    res.status(500).json({ 
      error: error instanceof Error ? error.message : 'Analysis failed',
      openai_available: !!process.env.OPENAI_API_KEY
    });
  }
});

// Get current AI service status
router.get('/status', (req, res) => {
  const hasOpenAI = !!process.env.OPENAI_API_KEY;
  console.log(`🔍 [AI TEST] Status check - OpenAI available: ${hasOpenAI}`);
  
  res.json({
    ai_vision_available: hasOpenAI,
    openai_configured: hasOpenAI,
    endpoints: {
      analyze_image: '/api/ai-test/analyze-image (POST with image file)',
      status: '/api/ai-test/status (GET)'
    },
    test_suggestions: [
      'First, check if OpenAI API key is configured',
      'Test image analysis with /analyze-image endpoint',
      'Outfit recommendations are deterministic (no LLM): POST /api/wardrobe/recommendations'
    ]
  });
});

export default router;