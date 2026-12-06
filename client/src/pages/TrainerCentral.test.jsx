import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { server, http, HttpResponse } from '../test/server';
import { renderScreen, signIn } from '../test/renderScreen';
import { resetQueries } from '../test/resetQueries';
import TrainerCentral, { SHOW_FEATURED } from './TrainerCentral';

const trainer = (over) => ({
  id: '1', userId: 1, name: 'Will Martin', initials: 'WM', title: 'RepLab Trainer',
  tags: ['Fitness'], location: 'Online', acceptingClients: true, featured: false,
  approved: true, stats: { rating: 0, reviews: 0 }, workouts: [], ...over,
});

beforeEach(signIn);
afterEach(resetQueries);

describe('Trainer Central (trainers from the database)', () => {
  it.runIf(SHOW_FEATURED)('lists the trainers from GET /trainers, with the coming-soon card when none is featured', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([
      trainer(),
      trainer({ id: '2', userId: 2, name: 'Dana Fowler', initials: 'DF', tags: ['Nutrition'], location: 'In-person · Denver, CO' }),
    ])));
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    expect(await screen.findByText('Will Martin')).toBeInTheDocument();
    expect(screen.getByText('Dana Fowler')).toBeInTheDocument();
    expect(screen.getByText('2 approved')).toBeInTheDocument();
    expect(screen.getByText('Featured coaches land here')).toBeInTheDocument();
  });

  it.runIf(SHOW_FEATURED)('shows featured trainers in the Featured row and opens a trainer', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([trainer({ featured: true })])));
    const onOpen = vi.fn();
    renderScreen(<TrainerCentral onOpen={onOpen} />);
    expect(await screen.findByText('Swipe →')).toBeInTheDocument();
    fireEvent.click(screen.getAllByText('Will Martin')[0]);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: '1', name: 'Will Martin' }));
  });

  it.skipIf(SHOW_FEATURED)('hides the Featured section while it is switched off, and still lists and opens trainers', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([trainer({ featured: true })])));
    const onOpen = vi.fn();
    renderScreen(<TrainerCentral onOpen={onOpen} />);
    expect(await screen.findByText('Will Martin')).toBeInTheDocument();
    expect(screen.getByText('1 approved')).toBeInTheDocument();
    expect(screen.queryByText('Featured coaches land here')).not.toBeInTheDocument();
    expect(screen.queryByText('Swipe →')).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Will Martin'));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: '1' }));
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

  it('shows only Fitness and Nutrition pills, and a pill shows just the trainers of that type', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([
      trainer(),
      trainer({ id: '2', userId: 2, name: 'Dana Fowler', initials: 'DF', tags: ['Nutrition'] }),
      trainer({ id: '3', userId: 3, name: 'Sam Both', initials: 'SB', tags: ['Fitness', 'Nutrition'] }),
    ])));
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    await screen.findByText('Will Martin');
    const pills = ['All', 'Fitness', 'Nutrition'].map((n) => screen.getByRole('button', { name: n }));
    expect(pills).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Strength' })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Fitness' }));
    expect(screen.getByText('2 results')).toBeInTheDocument();
    expect(screen.getByText('Will Martin')).toBeInTheDocument();
    expect(screen.getByText('Sam Both')).toBeInTheDocument();
    expect(screen.queryByText('Dana Fowler')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Nutrition' }));
    expect(screen.getByText('Dana Fowler')).toBeInTheDocument();
    expect(screen.getByText('Sam Both')).toBeInTheDocument();
    expect(screen.queryByText('Will Martin')).not.toBeInTheDocument();
  });

  it('says there are no trainers yet when the list is empty', async () => {
    server.use(http.get('*/trainers', () => HttpResponse.json([])));
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    expect(await screen.findByText('No trainers yet')).toBeInTheDocument();
  });
});
