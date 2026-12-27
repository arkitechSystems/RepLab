// A session keeps a copy of its workout (sessions.workout_data), and the app
// matches logged sets to it by exercise name. When an exercise is renamed or
// merged, the copies must get the new name too, or old workouts open blank.
// Returns how many sessions changed. Run inside the caller's transaction.
export async function renameInSessionSnapshots(client, from, to) {
  const { rowCount } = await client.query(
    `UPDATE sessions SET workout_data = jsonb_set(workout_data, '{exercises}', (
       SELECT jsonb_agg(CASE WHEN x.e->>'name' = $1::text THEN jsonb_set(x.e, '{name}', to_jsonb($2::text)) ELSE x.e END ORDER BY x.ord)
         FROM jsonb_array_elements(workout_data->'exercises') WITH ORDINALITY AS x(e, ord)))
      WHERE jsonb_typeof(workout_data->'exercises') = 'array'
        AND workout_data->'exercises' @> jsonb_build_array(jsonb_build_object('name', $1::text))`,
    [from, to]
  );
  return rowCount;
}
