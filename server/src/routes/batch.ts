import express from 'express';
import { verifyToken, AuthRequest } from '../middleware/auth';
import { wardrobeBatchProcessor } from '../services/wardrobeBatchProcessor';

const router = express.Router();
router.use(verifyToken);

// Enqueue analysis for all unanalyzed / failed items (async; poll /status or item statuses)
router.post('/process-wardrobe', async (req: AuthRequest, res) => {
  try {
    const result = await wardrobeBatchProcessor.enqueueUnanalyzedItems(req.user!.id);
    const message = result.budget_exhausted
      ? `${result.enqueued} item(s) queued; daily AI limit reached — ${result.remaining} more will need another day`
      : `${result.enqueued} item(s) queued for analysis`;
    res.status(202).json({ success: true, message, ...result });
  } catch (error) {
    if (error instanceof Error && error.name === 'AnalysisBudgetError') {
      return res.status(429).json({ error: error.message });
    }
    console.error('[batch] enqueue failed:', error);
    res.status(500).json({ error: 'Failed to queue batch analysis' });
  }
});

// Analysis status counts for the user's wardrobe
router.get('/status', async (req: AuthRequest, res) => {
  try {
    const stats = await wardrobeBatchProcessor.getStatus(req.user!.id);
    res.json({ isProcessing: stats.pending + stats.processing > 0, stats });
  } catch (error) {
    console.error('[batch] status failed:', error);
    res.status(500).json({ error: 'Failed to load batch status' });
  }
});

export default router;
