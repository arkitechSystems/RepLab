const hackSquat = {
  slug: 'hack-squat',
  name: 'Hack Squat',
  category: 'Quads',
  type: 'Compound',
  difficulty: 'Beginner',
  equipment: 'Machine',

  description:
    'The hack squat is a machine squat where you lean back against an angled pad and push a sled along fixed rails. The machine holds your torso in place and guides the path, so you can drive your knees forward and push hard into deep knee bend without worrying about balance. That makes it one of the best quad builders there is, and a safer way than the barbell squat to train close to failure.',

  primaryMuscles: ['Quadriceps'],
  secondaryMuscles: ['Glutes', 'Adductors', 'Hamstrings'],

  musclesWorked: [
    { name: 'Quadriceps', role: 'primary',   percentage: 60, color: '#ef4444' },
    { name: 'Glutes',     role: 'secondary', percentage: 22, color: '#f59e0b' },
    { name: 'Adductors',  role: 'secondary', percentage: 10, color: '#f59e0b' },
    { name: 'Hamstrings / Calves', role: 'tertiary', percentage: 8, color: '#6b7280' },
  ],

  instructions: [
    'Step into the machine and set your back flat against the pad, with your shoulders snug under the shoulder pads.',
    'Place your feet about shoulder-width apart in the middle of the platform, toes turned out slightly.',
    'Stand up to lift the sled off the rack, then release the safety handles.',
    'Brace your core and lower yourself by bending your knees, letting them travel forward over your toes.',
    'Go down as deep as you can while your lower back stays flat on the pad, ideally until your thighs are at or below parallel.',
    'Drive through your whole foot to push the sled back up, stopping just short of locking your knees.',
    'After your last rep, re-engage the safety handles before stepping out.',
  ],

  formTips: [
    'Keep your back and hips pressed into the pad the whole time. If your hips peel off at the bottom, that is your depth limit.',
    'A lower foot position works the quads harder. A higher one shifts more work to the glutes and hamstrings.',
    'Let your knees travel forward. That is what this machine is built for, and it is what loads the quads.',
    'Control the way down (about 2–3 seconds), then drive up hard.',
    'Push the knees out in line with your toes. Do not let them cave inward.',
  ],

  commonMistakes: [
    { mistake: 'Cutting the depth short', fix: 'Lower the weight and use the full range. Partial reps miss most of the quad growth.' },
    { mistake: 'Heels lifting off the platform', fix: 'Move your feet slightly higher, or work on ankle mobility. Keep your whole foot planted.' },
    { mistake: 'Lower back rounding off the pad at the bottom', fix: 'Stop just above the point where your hips start to tuck, and brace harder.' },
    { mistake: 'Slamming into locked knees at the top', fix: 'Stop just short of lockout to keep tension on the quads and protect your knees.' },
  ],

  // null = use the exercise's video from the database (RepLab CDN video, id 182).
  videoId: null,
};

export default hackSquat;
