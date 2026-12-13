const seatedUnderhandCableRow = {
  slug: 'seated-underhand-cable-row',
  name: 'Seated Underhand Cable Row',
  category: 'Back',
  type: 'Compound',
  difficulty: 'Beginner',
  equipment: 'Cable Machine',

  description:
    'The seated underhand cable row is a seated cable row done with a straight bar and your palms facing up. The underhand grip keeps your elbows tucked close to your body, which puts more of the work on your lower lats and brings in more biceps than an overhand or neutral grip. It is a great way to build the lower lats and add back thickness.',

  primaryMuscles: ['Lats'],
  secondaryMuscles: ['Mid Back', 'Biceps', 'Rear Delts'],

  musclesWorked: [
    { name: 'Lats',                  role: 'primary',   percentage: 45, color: '#ef4444' },
    { name: 'Mid Back (Rhomboids / Traps)', role: 'secondary', percentage: 25, color: '#f59e0b' },
    { name: 'Biceps',                role: 'secondary', percentage: 20, color: '#f59e0b' },
    { name: 'Rear Delts / Forearms', role: 'tertiary',  percentage: 10, color: '#6b7280' },
  ],

  instructions: [
    'Attach a straight bar to the low cable and sit facing the machine with your feet on the platform.',
    'Grab the bar with an underhand grip (palms up), hands about shoulder-width apart.',
    'Sit up tall with your chest up and arms straight, feeling a stretch through your lats.',
    'Pull the bar to your lower stomach, keeping your elbows tucked in close to your sides.',
    'Squeeze your lats and shoulder blades at the end of the pull and pause for a second.',
    'Let your arms straighten slowly back to the full stretch, then repeat.',
  ],

  formTips: [
    'Keep your elbows tight to your sides. That is what shifts the work to the lower lats.',
    'Drive with your elbows, not your hands, so your biceps don\'t take over the pull.',
    'Keep your torso still. Don\'t rock back to move the weight.',
    'Keep your wrists straight and your grip relaxed. Squeezing the bar hard pulls the biceps in more.',
    'Pull to your belly button and keep your shoulders down away from your ears.',
  ],

  // null = use the exercise's video from the database (RepLab CDN video, id 701).
  videoId: null,
};

export default seatedUnderhandCableRow;
