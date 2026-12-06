import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { server, http, HttpResponse } from '../test/server';
import { renderScreen, signIn } from '../test/renderScreen';
import { resetQueries } from '../test/resetQueries';
import TrainerRequestButton from './TrainerRequestButton';

const trainer = { id: '1', userId: 1, name: 'Will Martin' };

beforeEach(signIn);
beforeEach(() => server.use(http.get('*/trainers/requests', () => HttpResponse.json([]))));
afterEach(resetQueries);

describe('Request to train on the trainer profile', () => {
  it('opens a note, sends it with the request, and shows Requested', async () => {
    const posts = [];
    server.use(http.post('*/trainers/:id/request', async ({ params, request }) => {
      posts.push({ id: params.id, body: await request.json() });
      return HttpResponse.json({ id: 3, status: 'pending' }, { status: 201 });
    }));
    renderScreen(<TrainerRequestButton trainer={trainer} variant="full" />);
    fireEvent.click(await screen.findByText('Request to train'));
    expect(posts).toHaveLength(0); // the note comes first
    fireEvent.change(screen.getByLabelText('Add a note for Will Martin (optional)'), { target: { value: '  Want to hit a 300 bench  ' } });
    fireEvent.click(screen.getByText('Send request'));
    expect(await screen.findByText('Requested')).toBeInTheDocument();
    expect(posts).toEqual([{ id: '1', body: { message: 'Want to hit a 300 bench' } }]);
  });

  it('Cancel closes the note without sending', async () => {
    renderScreen(<TrainerRequestButton trainer={trainer} variant="full" />);
    fireEvent.click(await screen.findByText('Request to train'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(screen.getByText('Request to train')).toBeInTheDocument();
    expect(screen.queryByText('Send request')).not.toBeInTheDocument();
  });

  it("says You're offline and sends nothing without a connection", async () => {
    let posts = 0;
    server.use(http.post('*/trainers/:id/request', () => { posts += 1; return HttpResponse.json({}); }));
    renderScreen(<TrainerRequestButton trainer={trainer} />);
    const add = await screen.findByText('Add');
    const online = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    try {
      fireEvent.click(add);
      expect(await screen.findByText(/offline/i)).toBeInTheDocument();
      expect(posts).toBe(0);
    } finally {
      delete navigator.onLine;
      if (online) Object.defineProperty(Navigator.prototype, 'onLine', online);
    }
  });
});
