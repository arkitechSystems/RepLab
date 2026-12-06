import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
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
// Request-to-train statuses: never asked anyone, unless a test says otherwise.
beforeEach(() => server.use(http.get('*/trainers/requests', () => HttpResponse.json([]))));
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

describe('Request to train from Trainer Central', () => {
  it('the Add button on a card sends a request without opening the profile, then shows Requested', async () => {
    const posts = [];
    server.use(
      http.get('*/trainers', () => HttpResponse.json([trainer()])),
      http.post('*/trainers/:id/request', async ({ params, request }) => {
        posts.push({ id: params.id, body: await request.json() });
        return HttpResponse.json({ id: 9, status: 'pending' }, { status: 201 });
      }),
    );
    const onOpen = vi.fn();
    renderScreen(<TrainerCentral onOpen={onOpen} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request Will Martin as your trainer' }));
    expect(await screen.findByText('Requested')).toBeInTheDocument();
    expect(posts).toEqual([{ id: '1', body: {} }]);
    expect(onOpen).not.toHaveBeenCalled();
    expect(await screen.findByText('Request sent to Will Martin')).toBeInTheDocument();
  });

  it("shows each trainer's status, and no button on your own card", async () => {
    server.use(
      http.get('*/trainers', () => HttpResponse.json([
        trainer(),
        trainer({ id: '2', userId: 2, name: 'Dana Fowler', initials: 'DF' }),
        trainer({ id: '37', userId: 37, name: 'Test Me', initials: 'TM' }), // the signed-in user
      ])),
      http.get('*/trainers/requests', () => HttpResponse.json([
        { trainerId: 1, status: 'client' },
        { trainerId: 2, status: 'pending' },
      ])),
    );
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    expect(await screen.findByText('Your trainer')).toBeInTheDocument();
    expect(screen.getByText('Requested')).toBeInTheDocument();
    expect(screen.getByText('Test Me')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Test Me/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Add')).not.toBeInTheDocument();
  });

  it('tapping Requested asks first, then withdraws the request', async () => {
    let deleted = 0;
    server.use(
      http.get('*/trainers', () => HttpResponse.json([trainer()])),
      http.get('*/trainers/requests', () => HttpResponse.json(deleted ? [] : [{ trainerId: 1, status: 'pending' }])),
      http.delete('*/trainers/:id/request', () => { deleted += 1; return HttpResponse.json({ status: null }); }),
    );
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: /withdraw your request to Will Martin/ }));
    expect(await screen.findByText('Withdraw request?')).toBeInTheDocument();
    expect(deleted).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(deleted).toBe(1));
    expect(await screen.findByText('Add')).toBeInTheDocument();
  });

  it("shows the server's message when the request is refused", async () => {
    server.use(
      http.get('*/trainers', () => HttpResponse.json([trainer()])),
      http.post('*/trainers/:id/request', () => HttpResponse.json({ error: 'You already asked Will Martin — waiting for an answer' }, { status: 400 })),
    );
    renderScreen(<TrainerCentral onOpen={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Request Will Martin as your trainer' }));
    expect(await screen.findByText('You already asked Will Martin — waiting for an answer')).toBeInTheDocument();
    expect(screen.getByText('Add')).toBeInTheDocument();
  });
});
