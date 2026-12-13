const wideGripPullUps = {
  slug: 'wide-grip-pull-ups',
  name: 'Wide Grip Pull-Ups',
  category: 'Back',
  type: 'Compound',
  difficulty: 'Intermediate',
  equipment: 'Pull-Up Bar',

  description:
    'The wide grip pull-up is a bodyweight pull where you hang from a bar with your hands wider than your shoulders and pull your chest up to it. The wide grip puts the focus on your lats, especially the upper and outer part that gives the back its width. It is one of the best exercises for building a wide back and real upper-body pulling strength.',

  primaryMuscles: ['Lats'],
  secondaryMuscles: ['Mid Back', 'Rear Delts', 'Biceps', 'Core'],

  musclesWorked: [
    { name: 'Lats',                  role: 'primary',   percentage: 55, color: '#ef4444' },
    { name: 'Mid Back (Rhomboids / Traps)', role: 'secondary', percentage: 20, color: '#f59e0b' },
    { name: 'Biceps / Forearms',     role: 'secondary', percentage: 15, color: '#f59e0b' },
    { name: 'Rear Delts / Core',     role: 'tertiary',  percentage: 10, color: '#6b7280' },
  ],

  instructions: [
    'Grab the bar with an overhand grip (palms facing away), hands about one and a half times shoulder-width apart.',
    'Hang with your arms straight, then pull your shoulders down and slightly back to set them.',
    'Brace your core and keep your legs still, either straight or crossed behind you.',
    'Pull yourself up by driving your elbows down and out toward your sides.',
    'Keep pulling until your chin clears the bar and your upper chest gets close to it.',
    'Lower yourself under control until your arms are fully straight, then repeat.',
  ],

  formTips: [
    'Start each rep by pulling your shoulders down, away from your ears, before you bend your elbows.',
    'Think "elbows to your back pockets." It keeps the pull in your lats.',
    'No kipping or swinging. Keep your body still and let your back do the work.',
    'Lower slowly (about 2–3 seconds) and straighten your arms fully at the bottom.',
    'If you can\'t do 5 good reps yet, use an assisted machine or a resistance band to build up.',
  ],

  // null = use the exercise's video from the database (RepLab CDN video, id 411).
  videoId: null,
};

export default wideGripPullUps;
