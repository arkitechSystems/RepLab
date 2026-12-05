import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { server, http, HttpResponse } from '../test/server';
import { renderScreen, signIn } from '../test/renderScreen';
import { resetQueries } from '../test/resetQueries';
import TrainerCentral from './TrainerCentral';

const trainer = (over) => ({
  id: '1', userId: 1, name: 'Will Martin', initials: 'WM', title: 'RepLab Trainer',
  tags: ['Strength'], location: 'Online', acceptingClients: true, featured: false,
  approved: true, stats: { rating: 0, reviews: 0 }, workouts: [], ...over,
});

beforeEach(signIn);
afterEach(resetQueries);

describe('Trainer Central (trainers from the database)', () => {
  it('lists the trainers from GET /trainers, with the coming-soon card when none is featured', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([
      trainer(),
      trainer({ id: '2', userId: 2, name: 'Dana Fowler', initials: 'DF', tags: ['HIIT'], location: 'In-person · Denver, CO' }),
    ])));
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    expect(await screen.findByText('Will Martin')).toBeInTheDocument();
    expect(screen.getByText('Dana Fowler')).toBeInTheDocument();
    expect(screen.getByText('2 approved')).toBeInTheDocument();
    expect(screen.getByText('Featured coaches land here')).toBeInTheDocument();
  });

  it('shows featured trainers in the Featured row and opens a trainer', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([trainer({ featured: true })])));
    const onOpen = vi.fn();
    renderScreen(<TrainerCentral onOpen={onOpen} />);
    expect(await screen.findByText('Swipe →')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('Will Martin')[0]);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: '1', name: 'Will Martin' }));
  });

  it('filters by search and shows the no-results card', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([trainer()])));
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    await screen.findByText('Will Martin');
    fireEvent.change(screen.getByLabelText('Search trainers'), { target: { value: 'yoga' } });
    expect(screen.getByText('No trainers match “yoga”')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Clear search'));
    expect(screen.getByText('Will Martin')).toBeInTheDocument();
  });

  it('says there are no trainers yet when the list is empty', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([])));
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    expect(await screen.findByText('No trainers yet')).toBeInTheDocument();
  });
});
