import express from 'express';
import { z } from 'zod';
import { verifyToken, AuthRequest } from '../middleware/auth';
import { markItemsWorn, NotFoundError, recordFeedback } from '../services/recommendationService';

const router = express.Router();

router.use(verifyToken);

const wearConfirmationSchema = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(10),
  occasion: z.string().max(40).optional(),
  /** When the worn outfit came from a recommendation, also record `worn` feedback on it. */
  recommendationId: z.string().uuid().optional(),
});

router.post('/wear-confirmation', async (req: AuthRequest, res) => {
  try {
    const data = wearConfirmationSchema.parse(req.body);
    // Uses the shared pool (previously this created a new Pool on every request).
    await markItemsWorn(req.user!.id, data.itemIds);

    let feedbackRecorded = false;
    if (data.recommendationId) {
      try {
        await recordFeedback(req.user!.id, data.recommendationId, 'worn', { skipWearUpdate: true });
        feedbackRecorded = true;
      } catch (err) {
        if (!(err instanceof NotFoundError)) throw err;
      }
    }

    res.json({
      success: true,
      message: 'Items marked as worn — they will rest in rotation for a few days',
      itemsUpdated: data.itemIds.length,
      feedbackRecorded,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid input data', details: error.errors });
    }
    console.error('Wear confirmation error:', error);
    res.status(500).json({ error: 'Failed to confirm wear' });
  }
});

export default router;
