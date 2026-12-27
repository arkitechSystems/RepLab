// Link RepLab CDN videos to their master-library exercises.
// Will's standing rule (2026-12-27): every video added to the CDN gets linked.
// The exercise id is the number at the start of the file name. Prints the old
// link of each exercise so it can be switched back. All or nothing.
//
// Preview (default), then save with --apply:
//   node --env-file=.env --env-file=.env.production-db scripts/link-cdn-video.js 111-peck-dek-chest-flyes.mp4 [more files]
// After --apply, run scripts/bookmark-cdn-videos.js (see CLAUDE.md).

import pool from '../dbPool.js';

const BASE = 'https://replab-media.onrender.com/exercises/';
const APPLY = process.argv.includes('--apply');
const files = process.argv.slice(2).filter((a) => a !== '--apply');

let client;
try {
  if (!files.length) throw new Error('Give at least one file name, e.g. 111-peck-dek-chest-flyes.mp4');
  const items = await Promise.all(files.map(async (file) => {
    const id = Number(/^(\d+)-[a-z0-9-]+\.mp4$/.exec(file)?.[1]);
    if (!id) throw new Error(`File name must look like <id>-<name>.mp4: ${file}`);
    const url = BASE + file;
    const res = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(40000) });
    if (!res.ok || !res.headers.get('content-type')?.startsWith('video/')) {
      throw new Error(`Not online yet (${res.status}): ${url}`);
    }
    return { id, url };
  }));

  client = await pool.connect();
  await client.query('BEGIN');
  for (const { id, url } of items) {
    const { rows: [ex] } = await client.query(
      'SELECT name, video_id, video_linked_by FROM exercises WHERE id = $1 AND created_by IS NULL FOR UPDATE',
      [id]
    );
    if (!ex) throw new Error(`No master exercise with id ${id}`);
    console.log(`${id} "${ex.name}"\n   old: ${ex.video_id || '(none)'} (linked by ${ex.video_linked_by || 'n/a'})\n   new: ${url}`);
    await client.query(
      "UPDATE exercises SET video_id = $1, video_linked_by = 'claude_code' WHERE id = $2",
      [url, id]
    );
  }
  await client.query(APPLY ? 'COMMIT' : 'ROLLBACK');
  console.log(APPLY ? 'Saved.' : 'Preview only, nothing saved. Add --apply to save.');
} catch (err) {
  await client?.query('ROLLBACK').catch(() => {});
  console.error('Nothing saved:', err.message);
  process.exitCode = 1;
} finally {
  client?.release();
  await pool.end();
}
