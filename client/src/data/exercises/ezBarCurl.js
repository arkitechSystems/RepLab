const ezBarCurl = {
  slug: 'ez-bar-curl',
  name: 'EZ Bar Curl',
  category: 'Biceps',
  type: 'Isolation',
  difficulty: 'Beginner',
  equipment: 'EZ Bar',

  description:
    'The EZ bar curl is a standing biceps curl done with the angled EZ bar. The bends in the bar turn your wrists in slightly, which is easier on the wrists and elbows than a straight barbell while still letting you load the biceps heavy. It is a go-to mass builder for the front of the arm.',

  primaryMuscles: ['Biceps'],
  secondaryMuscles: ['Brachialis', 'Brachioradialis', 'Forearms'],

  musclesWorked: [
    { name: 'Biceps',          role: 'primary',   percentage: 65, color: '#ef4444' },
    { name: 'Brachialis',      role: 'secondary', percentage: 20, color: '#f59e0b' },
    { name: 'Brachioradialis', role: 'secondary', percentage: 10, color: '#f59e0b' },
    { name: 'Forearms',        role: 'tertiary',  percentage: 5,  color: '#6b7280' },
  ],

  instructions: [
    'Hold an EZ bar with an underhand grip on the inner or outer angled sections, about shoulder-width apart.',
    'Stand tall with your feet hip-width apart and the bar hanging at arm\'s length against your thighs.',
    'Pin your elbows at your sides and brace your core.',
    'Curl the bar up toward your shoulders by bending only at the elbows.',
    'Squeeze your biceps at the top without letting your elbows drift forward.',
    'Lower the bar slowly until your arms are fully straight, then repeat.',
  ],

  formTips: [
    'Keep your elbows at your sides. If they drift forward, your shoulders take over.',
    'No swinging. If you have to lean back to lift it, the weight is too heavy.',
    'Lower slowly (about 2–3 seconds). The way down builds as much as the way up.',
    'Straighten your arms fully at the bottom of every rep for the full stretch.',
    'A narrower grip hits the outer (long) head more; a wider grip hits the inner (short) head more.',
  ],

  // null = use the exercise's video from the database (RepLab CDN video, id 152).
  videoId: null,
};

export default ezBarCurl;
