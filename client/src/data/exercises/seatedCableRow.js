const seatedCableRow = {
  slug: 'seated-cable-row',
  name: 'Seated Cable Row',
  category: 'Back',
  type: 'Compound',
  difficulty: 'Beginner',
  equipment: 'Cable Machine',

  description:
    'The seated cable row is a horizontal pull done at a low cable station, usually with a close-grip V-handle. The cable keeps tension on your back through the whole rep, and the seated position takes your lower back out of the lift, so you can focus on pulling with your lats and mid-back. It builds back thickness and helps balance out all the pressing in a program.',

  primaryMuscles: ['Lats', 'Mid Back'],
  secondaryMuscles: ['Rear Delts', 'Biceps', 'Lower Traps'],

  musclesWorked: [
    { name: 'Lats',                  role: 'primary',   percentage: 40, color: '#ef4444' },
    { name: 'Mid Back (Rhomboids / Traps)', role: 'primary', percentage: 30, color: '#ef4444' },
    { name: 'Rear Delts',            role: 'secondary', percentage: 15, color: '#f59e0b' },
    { name: 'Biceps / Forearms',     role: 'tertiary',  percentage: 15, color: '#6b7280' },
  ],

  instructions: [
    'Attach a close-grip V-handle to the low cable and sit facing the machine with your feet on the platform.',
    'Bend your knees slightly and grab the handle with your palms facing each other.',
    'Sit up tall with your chest up and arms straight, feeling a stretch across your back.',
    'Pull the handle to your lower stomach, driving your elbows back close to your sides.',
    'Squeeze your shoulder blades together at the end of the pull and pause for a second.',
    'Let your arms straighten slowly and allow your shoulder blades to stretch forward, then repeat.',
  ],

  formTips: [
    'Keep your torso nearly still. A small lean forward on the stretch is fine; rocking back to pull the weight is not.',
    'Think "elbows back," not "hands back." It keeps the work in your back instead of your arms.',
    'Keep your shoulders down, away from your ears, as you pull.',
    'Let your shoulder blades move: reach forward at the stretch, squeeze together at the finish.',
    'Pull to your belly button, not your chest. That lines the pull up with your lats.',
  ],

  // null = use the exercise's video from the database (RepLab CDN video, id 138).
  videoId: null,
};

export default seatedCableRow;
