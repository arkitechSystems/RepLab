// Add Workout pop-up, shared by the workout library, My Workouts and Featured.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { server, http, HttpResponse } from '../test/server';
import { renderScreen, signIn } from '../test/renderScreen';
import { resetQueries } from '../test/resetQueries';
import AddWorkoutModal from './AddWorkoutModal';

afterEach(resetQueries);

const today = new Date().toLocaleDateString('en-CA');
const schedule = (rows) => server.use(http.get('*/schedule', () => HttpResponse.json(rows)));
function open(props = {}) {
  signIn();
  const onAdd = vi.fn(async () => {});
  renderScreen(<AddWorkoutModal template={{ id: 5, name: 'Chest (Week 1)' }} onClose={() => {}} onAdd={onAdd} {...props} />);
  return onAdd;
}

describe('AddWorkoutModal', () => {
  it('adds to a free day without asking', async () => {
    schedule([]);
    const onAdd = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Begin Today' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith({ date: today, templateId: 5 }));
  });

  it('warns before replacing a workout, and saves only on Overwrite', async () => {
    schedule([{ date: today, templateId: 9, templateName: 'Leg Day' }]);
    const onAdd = open();
    fireEvent.click(await screen.findByRole('button', { name: 'Begin Today' }));
    expect(await screen.findByText('(Leg Day)')).toBeTruthy();
    expect(onAdd).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Overwrite' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledWith({ date: today, templateId: 5 }));
  });

  it('skips the warning in the tutorial (nothing is saved there)', async () => {
    schedule([{ date: today, templateId: 9, templateName: 'Leg Day' }]);
    const onAdd = open({ tutorialActive: true });
    fireEvent.click(await screen.findByRole('button', { name: 'Begin Today' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
  });
});
