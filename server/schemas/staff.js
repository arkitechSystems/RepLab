// Request-body schemas for the JSON routes of the admin and Trainer Central
// pages (routes/admin.js, routes/trainer.js).
//
// These pages already check values against their allowed lists with their
// own messages, so the schemas only add what was missing: a number or object
// where text belongs (which crashed on .trim()), and length limits. The
// handlers keep every existing message.
//
// Not validated with a schema: the HTML form posts (login, password,
// announcements, flags, builds, correspondence, create/edit workout, ...) —
// they redirect back to the page with a message instead of answering 400 —
// and POST /admin/backup/restore, which checks the backup file itself.

import { z } from 'zod';
import {
  optionalId, optionalText, optionalAmount, optionalBoolean, MAX_NAME_LEN, MAX_DESCRIPTION_LEN,
} from '../validation.js';
import { MAX_GOAL_TEXT, MAX_SET_LABEL, MAX_REST_SECONDS, MAX_TIMER_SECONDS } from '../workoutOptions.js';

const MUSCLE = 100;
const VIDEO_ID = 200;

// POST /admin/workout-manager/api/exercises, POST /trainer/api/exercises
export const staffCreateExerciseBody = z.looseObject({
  name: optionalText(MAX_NAME_LEN),
  muscleGroup: optionalText(MUSCLE),
});

// POST /admin/workout-manager/api/programs, POST /trainer/api/programs
export const staffCreateProgramBody = z.looseObject({
  name: optionalText(MAX_NAME_LEN),
  description: optionalText(MAX_DESCRIPTION_LEN),
});

// POST /admin/users/:id/reset-password
export const adminResetPasswordBody = z.looseObject({ password: optionalText(200) });

// PUT /admin/exercise-library/video/:id
export const exerciseVideoBody = z.looseObject({ videoId: optionalText(VIDEO_ID) });

// POST /admin/exercise-library/add
export const exerciseAddBody = z.looseObject({
  name: optionalText(MAX_NAME_LEN),
  muscle: optionalText(MUSCLE),
  videoId: optionalText(VIDEO_ID),
});

// PUT /admin/exercise-library/rename/:id
export const exerciseRenameBody = z.looseObject({ name: optionalText(MAX_NAME_LEN) });

// POST /admin/code-errors/update
export const codeErrorUpdateBody = z.looseObject({ note: optionalText(5000) });

// POST /trainer/api/clients
export const assignClientBody = z.looseObject({ clientId: optionalId });

// POST /trainer/api/clients/:clientId/programs — a program with its workouts.
// Fields follow the trainer workout template (docs/trainer-workout-template.md).
const REP_RANGE = 20;
const COACH_NOTES = 2000;
const SUPERSET_LABEL = 10;

// Whole seconds from 1 to `max`; '' / null / missing = not set.
const optionalSeconds = (max) => z.preprocess(
  (v) => (v === '' || v === undefined ? null : v),
  z.number({ error: 'must be a number of seconds' }).int('must be whole seconds')
    .min(1, `must be from 1 to ${max} seconds`).max(max, `must be from 1 to ${max} seconds`).nullable(),
).optional();

const clientSet = z.looseObject({
  setType: optionalText(50),
  setNumber: optionalAmount(),
  plannedReps: optionalAmount(),
  suggestedWeight: optionalAmount(),
  repRange: optionalText(REP_RANGE),
  targetText: optionalText(MAX_GOAL_TEXT),
  setLabel: optionalText(MAX_SET_LABEL),
  restSeconds: optionalSeconds(MAX_REST_SECONDS),
  setTimerSeconds: optionalSeconds(MAX_TIMER_SECONDS),
}, { error: 'must be an object' });

const clientExercise = z.looseObject({
  name: optionalText(MAX_NAME_LEN),
  exerciseId: optionalId,
  isSectionHeader: optionalBoolean,
  sectionNotes: optionalText(MAX_DESCRIPTION_LEN),
  supersetLabel: optionalText(SUPERSET_LABEL),
  programNotes: optionalText(COACH_NOTES),
  repRange: optionalText(REP_RANGE),
  setType: optionalText(50),
  technique: optionalText(50),
  sets: z.array(clientSet, { error: 'must be a list' }).max(100, 'must have 100 sets or fewer').nullable().optional(),
}, { error: 'must be an object' });

const clientWorkout = z.looseObject({
  name: optionalText(MAX_NAME_LEN),
  description: optionalText(MAX_DESCRIPTION_LEN),
  isRest: optionalBoolean,
  exercises: z.array(clientExercise, { error: 'must be a list' }).max(100, 'Max 100 exercises per workout').nullable().optional(),
}, { error: 'must be an object' });

export const clientProgramBody = z.looseObject({
  name: optionalText(MAX_NAME_LEN),
  description: optionalText(MAX_DESCRIPTION_LEN),
  programType: optionalText(50),
  startWeekday: z.number({ error: 'must be a weekday number (0–6)' }).int('must be a weekday number (0–6)')
    .min(0, 'must be a weekday number (0–6)').max(6, 'must be a weekday number (0–6)').nullable().optional(),
  workouts: z.array(clientWorkout, { error: 'must be a list' }).max(400, 'must have 400 workouts or fewer').nullable().optional(),
});
