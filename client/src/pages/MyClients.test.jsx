import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { server, http, HttpResponse } from '../test/server';
import { renderScreen, signIn, TEST_USER } from '../test/renderScreen';
import { resetQueries } from '../test/resetQueries';
import MyClients from './MyClients';
import ClientHistory from './ClientHistory';
import ClientSessionDetail from './ClientSessionDetail';
import MyClientsCard from '../components/MyClientsCard';

const LIST = {
  clients: [{ id: 10, name: 'Dana Fowler', firstName: 'Dana', lastName: 'Fowler', username: 'dfowler11', plan: 'Free', completedSessions: 12, lastWorkout: '2026-12-01', assignedAt: null }],
  requests: [{ id: 5, clientId: 20, name: 'Sam Lee', username: 'sam', message: 'Help me squat', createdAt: '2026-12-02T12:00:00Z' }],
};
const HISTORY = {
  client: { id: 10, name: 'Dana Fowler', username: 'dfowler11', plan: 'Free' },
  sessions: [{ id: 900, date: '2026-12-01', completed: true, templateName: 'Upper A', totalSets: 9, completedSets: 8, exerciseCount: 3 }],
};
const SESSION = {
  id: 900, date: '2026-12-01', templateName: 'Upper A', programName: 'Strength Block', completed: true,
  entries: [
    { id: 1, exerciseName: 'Bench Press', setNumber: 1, weight: 185, reps: 8, isCompleted: true },
    { id: 2, exerciseName: 'Bench Press', setNumber: 2, weight: 185, reps: 7, isCompleted: false },
    { id: 3, exerciseName: 'Pull Up', setNumber: 1, weight: -1, reps: 10, isCompleted: true },
  ],
};

function signInAs(role) {
  signIn();
  localStorage.setItem('replab_user', JSON.stringify({ ...TEST_USER, role }));
  server.use(http.get('*/auth/me', () => HttpResponse.json({ user: { ...TEST_USER, role } })));
}

afterEach(resetQueries);

describe('My Clients (trainers)', () => {
  beforeEach(() => {
    signInAs('trainer');
    server.use(http.get('*/trainers/clients', () => HttpResponse.json(LIST)));
  });

  it('lists waiting requests, then clients with last workout and completed count', async () => {
    renderScreen(<MyClients />);
    expect(await screen.findByText('REQUESTS (1)')).toBeInTheDocument();
    expect(screen.getByText('Sam Lee')).toBeInTheDocument();
    expect(screen.getByText('“Help me squat”')).toBeInTheDocument();
    expect(screen.getByText('Dana Fowler')).toBeInTheDocument();
    expect(screen.getByText(/Last workout Tue, Dec 1 · 12 completed/)).toBeInTheDocument();
  });

  it('Accept sends the answer and takes the request off the list', async () => {
    const posts = [];
    server.use(http.post('*/trainers/clients/requests/:id/:answer', ({ params }) => {
      posts.push(`${params.id}/${params.answer}`);
      return HttpResponse.json({ success: true });
    }));
    renderScreen(<MyClients />);
    fireEvent.click(await screen.findByText('Accept'));
    expect(await screen.findByText('Sam Lee is now your client')).toBeInTheDocument();
    expect(posts).toEqual(['5/accept']);
  });

  it('tapping a client opens their history', async () => {
    renderScreen(<MyClients />);
    fireEvent.click(await screen.findByText('Dana Fowler'));
    expect(screen.getByTestId('location')).toHaveTextContent('/my-clients/10');
  });

  it("says You're offline and sends nothing without a connection", async () => {
    let posts = 0;
    server.use(http.post('*/trainers/clients/requests/:id/:answer', () => { posts += 1; return HttpResponse.json({}); }));
    renderScreen(<MyClients />);
    const decline = await screen.findByText('Decline');
    const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      fireEvent.click(decline);
      expect(await screen.findByText(/offline/i)).toBeInTheDocument();
      expect(posts).toBe(0);
    } finally {
      delete navigator.onLine;
      if (online) Object.defineProperty(Navigator.prototype, 'onLine', online);
    }
  });
});

describe('Client history and session (trainers)', () => {
  beforeEach(() => {
    signInAs('trainer');
    server.use(
      http.get('*/trainers/clients/10', () => HttpResponse.json(HISTORY)),
      http.get('*/trainers/clients/10/sessions/900', () => HttpResponse.json(SESSION)),
    );
  });

  it("shows the client's workouts; tapping one opens its sets", async () => {
    renderScreen(<ClientHistory />, { path: '/my-clients/:clientId', route: '/my-clients/10' });
    expect(await screen.findByText('Upper A')).toBeInTheDocument();
    expect(screen.getByText(/8 of 9 sets done/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Upper A'));
    expect(screen.getByTestId('location')).toHaveTextContent('/my-clients/10/sessions/900');
  });

  it('Remove client asks in the app first, then removes', async () => {
    let deleted = 0;
    server.use(http.delete('*/trainers/clients/10', () => { deleted += 1; return HttpResponse.json({ removed: true }); }));
    renderScreen(<ClientHistory />, { path: '/my-clients/:clientId', route: '/my-clients/10' });
    fireEvent.click(await screen.findByText('Remove client'));
    expect(await screen.findByText('Remove Dana Fowler?')).toBeInTheDocument();
    expect(deleted).toBe(0);
    fireEvent.click(screen.getByText('Remove'));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/my-clients'));
    expect(deleted).toBe(1);
  });

  it('session detail shows each exercise, its sets and which were checked off', async () => {
    renderScreen(<ClientSessionDetail />, { path: '/my-clients/:clientId/sessions/:sessionId', route: '/my-clients/10/sessions/900' });
    expect(await screen.findByText('Bench Press')).toBeInTheDocument();
    expect(screen.getByText('Pull Up')).toBeInTheDocument();
    expect(screen.getByText('BW')).toBeInTheDocument();
    expect(screen.getAllByText('Done')).toHaveLength(2);
    expect(screen.getByText('Not checked')).toBeInTheDocument();
    expect(screen.getByText(/2 of 3 sets checked off/)).toBeInTheDocument();
  });
});

describe('Who sees My Clients', () => {
  it('Profile card shows for trainers with the waiting-request count', async () => {
    signInAs('trainer');
    server.use(http.get('*/trainers/clients', () => HttpResponse.json(LIST)));
    renderScreen(<MyClientsCard />);
    expect(await screen.findByText('MY CLIENTS')).toBeInTheDocument();
    expect(await screen.findByText(/1 new request/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('MY CLIENTS'));
    expect(screen.getByTestId('location')).toHaveTextContent('/my-clients');
  });

  it('hidden for everyone else, and the screens send them back to Profile', async () => {
    signInAs('client');
    let listLoads = 0;
    server.use(http.get('*/trainers/clients', () => { listLoads += 1; return HttpResponse.json(LIST); }));
    const { unmount } = renderScreen(<MyClientsCard />);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText('MY CLIENTS')).not.toBeInTheDocument();
    unmount();
    renderScreen(<MyClients />);
    expect(await screen.findByTestId('location')).toHaveTextContent('/profile');
    expect(listLoads).toBe(0);
  });

  it('a user made a trainer after signing in gets the card once /auth/me says so', async () => {
    signInAs('client');
    server.use(
      http.get('*/auth/me', () => HttpResponse.json({ user: { ...TEST_USER, role: 'trainer' } })),
      http.get('*/trainers/clients', () => HttpResponse.json(LIST)),
    );
    renderScreen(<MyClientsCard />);
    expect(await screen.findByText('MY CLIENTS')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('replab_user')).role).toBe('trainer');
  });
});
