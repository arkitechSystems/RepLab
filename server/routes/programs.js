import { Router } from 'express';
import db from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import { validateBody } from '../validation.js';
import { createProgramBody, renameProgramBody, programLayoutBody, programGoalModeBody } from '../schemas/misc.js';

const router = Router();

router.get('/', authMiddleware, async (req, res) => {
  try {
    const programs = await db.getPrograms(req.userId);
    res.json(programs);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Name / description rules: createProgramBody, renameProgramBody (schemas/misc.js).
router.post('/', authMiddleware, validateBody(createProgramBody), async (req, res) => {
  try {
    const { name, description } = req.body;
    const result = await db.createProgram(req.userId, name, description || '');
    res.status(201).json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.put('/:id', authMiddleware, validateBody(renameProgramBody), async (req, res) => {
  try {
    const { name } = req.body;
    const programId = Number(req.params.id);
    const result = await db.updateProgram(req.userId, programId, name);
    if (!result) {
      return res.status(404).json({ error: 'Program not found' });
    }
    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// A user repeating a guided program picks whose numbers are their goals:
// { mode: 'best' | 'first' } (see db.getProgramGoals).
router.put('/:id/goal-mode', authMiddleware, validateBody(programGoalModeBody), async (req, res) => {
  try {
    const programId = Number(req.params.id);
    if (!Number.isInteger(programId) || programId <= 0) {
      return res.status(400).json({ error: 'Invalid program id' });
    }
    const saved = await db.setProgramGoalMode(req.userId, programId, req.body.mode);
    if (!saved) return res.status(404).json({ error: 'Program not found' });
    res.json({ mode: req.body.mode });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Program builder (sample calendar): rewrite the program's ordered day list
// in one transaction — keep / reorder its templates, add copies and rest
// days, delete the ones no longer used, optionally set the start weekday.
// Owner-only: library programs (user_id IS NULL) answer 404.
// Body rules: programLayoutBody (schemas/misc.js); logic: programLayout.js.
router.put('/:id/layout', authMiddleware, validateBody(programLayoutBody), async (req, res) => {
  try {
    const programId = Number(req.params.id);
    if (!Number.isInteger(programId) || programId <= 0) {
      return res.status(400).json({ error: 'Invalid program id' });
    }
    const { slots, startWeekday } = req.body;
    const result = await db.setProgramLayout(req.userId, programId, slots, { startWeekday });
    if (!result) return res.status(404).json({ error: 'Program not found' });
    res.json(result);
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.delete('/:id', authMiddleware, async (req, res) => {
  try {
    const programId = Number(req.params.id);
    const result = await db.deleteProgram(req.userId, programId);
    if (!result) {
      return res.status(404).json({ error: 'Program not found' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
