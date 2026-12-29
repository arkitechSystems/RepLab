import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { server, http, HttpResponse } from '../test/server';
import { renderScreen, signIn } from '../test/renderScreen';
import { resetQueries } from '../test/resetQueries';
import Community from './Community';
import BlockedPeople from '../components/BlockedPeople';

const now = new Date().toISOString();
const ITEMS = [
  { id: 'pr-1', kind: 'pr', userId: 5, occurredAt: now, exercise: 'Bench Press', weight: 225, reps: 3, likeCount: 0 },
  { id: 'st-2', kind: 'streak', userId: 5, occurredAt: now, days: 10, likeCount: 0 },
  { id: 'prog-3', kind: 'program', userId: 6, occurredAt: now, programName: 'Push Pull', likeCount: 0 },
  { id: 'pc-4', kind: 'programComplete', userId: 37, occurredAt: now, programName: 'My Plan', likeCount: 0, isMine: true },
];
let hidden;

beforeEach(() => {
  signIn();
  window.scrollTo = () => {};
  hidden = () => false;
  server.use(http.get('*/community/feed', () => HttpResponse.json({
    items: ITEMS.filter((i) => !hidden(i)),
    authors: { 5: { name: 'sam' }, 6: { name: 'jo' }, 37: { name: 'tester' } },
  })));
});
afterEach(resetQueries);

const openMenu = async () => fireEvent.click((await screen.findAllByRole('button', { name: 'Report or block sam' }))[0]);

describe('Community report and block', () => {
  it('offers the menu on other people\'s activity only', async () => {
    renderScreen(<Community />);
    expect(await screen.findAllByRole('button', { name: /^Report or block/ })).toHaveLength(3);
    expect(screen.queryByRole('button', { name: 'Report or block tester' })).not.toBeInTheDocument();
  });

  it('reports one item: needs a reason, then that item disappears', async () => {
    let sent;
    server.use(http.post('*/community/reports', async ({ request }) => {
      sent = await request.json();
      hidden = (i) => i.id === 'pr-1';
      return HttpResponse.json({ reported: true }, { status: 201 });
    }));
    renderScreen(<Community />);
    await openMenu();
    fireEvent.click(screen.getByText('Report this activity'));
    expect(screen.getByRole('button', { name: 'Send Report' })).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Spam or fake'));
    fireEvent.click(screen.getByRole('button', { name: 'Send Report' }));
    expect(await screen.findByText('Thanks for telling us')).toBeInTheDocument();
    expect(sent).toEqual({ itemKey: 'pr-1', reason: 'spam', details: '' });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('Bench Press PR')).not.toBeInTheDocument();
    expect(screen.getByText(/10-day workout streak$/, { selector: 'p' })).toBeInTheDocument();
  });

  it('blocks a person: everything of theirs disappears', async () => {
    let blocked;
    server.use(http.put('*/community/blocks/:id', ({ params }) => {
      blocked = params.id;
      hidden = (i) => i.userId === 5;
      return HttpResponse.json({ blocked: true });
    }));
    renderScreen(<Community />);
    await openMenu();
    fireEvent.click(screen.getByText('Block sam'));
    expect(blocked).toBeUndefined(); // asks first
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(await screen.findByText('sam is blocked')).toBeInTheDocument();
    expect(blocked).toBe('5');
    expect(screen.queryAllByRole('button', { name: 'Report or block sam' })).toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Report or block jo' })).toBeInTheDocument();
  });

  it('keeps the activity and says so when blocking fails', async () => {
    server.use(http.put('*/community/blocks/:id', () => HttpResponse.json({ error: 'User not found' }, { status: 404 })));
    renderScreen(<Community />);
    await openMenu();
    fireEvent.click(screen.getByText('Block sam'));
    fireEvent.click(screen.getByRole('button', { name: 'Block' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('User not found');
    expect(screen.getAllByRole('button', { name: 'Report or block sam' })).toHaveLength(2);
  });

  it('Profile list: shows blocked people and unblocks them', async () => {
    let removed;
    server.use(
      http.get('*/community/blocks', () => HttpResponse.json({ users: removed ? [] : [{ id: 5, name: 'sam', photoUrl: null }] })),
      http.delete('*/community/blocks/:id', ({ params }) => { removed = params.id; return HttpResponse.json({ blocked: false }); }),
    );
    renderScreen(<BlockedPeople />);
    fireEvent.click(await screen.findByRole('button', { name: 'Unblock sam' }));
    await waitFor(() => expect(screen.getByText("You haven't blocked anyone.")).toBeInTheDocument());
    expect(removed).toBe('5');
  });
});
