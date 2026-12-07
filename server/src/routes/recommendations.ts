import express from 'express';
import { z } from 'zod';
import { verifyToken, AuthRequest } from '../middleware/auth';
import { feedbackSchema, getOnlineMetrics, NotFoundError, recordFeedback } from '../services/recommendationService';

/** /api/recommendations — feedback on shown outfits (drives personalization + online metrics). */
export const recommendationsRouter = express.Router();
recommendationsRouter.use(verifyToken);

recommendationsRouter.post('/:id/feedback', async (req: AuthRequest, res) => {
  try {
    if (!z.string().uuid().safeParse(req.params.id).success) {
      return res.status(400).json({ error: 'Invalid recommendation id' });
    }
    const { action } = feedbackSchema.parse(req.body ?? {});
    const result = await recordFeedback(req.user!.id, req.params.id, action);
    res.status(201).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid input', details: error.errors });
    if (error instanceof NotFoundError) return res.status(404).json({ error: error.message });
    console.error('[recs] feedback failed:', error);
    res.status(500).json({ error: 'Failed to record feedback' });
  }
});

/** /api/metrics — the current user's online recommendation metrics. */
export const metricsRouter = express.Router();
metricsRouter.use(verifyToken);

metricsRouter.get('/recommendations', async (req: AuthRequest, res) => {
  try {
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 90));
    res.json(await getOnlineMetrics(req.user!.id, days));
  } catch (error) {
    console.error('[recs] metrics failed:', error);
    res.status(500).json({ error: 'Failed to load metrics' });
  }
});
