const barbellShrug = {
  slug: 'barbell-shrug',
  name: 'Barbell Shrug',
  category: 'Traps',
  type: 'Isolation',
  difficulty: 'Beginner',
  equipment: 'Barbell',

  description:
    'The barbell shrug is the classic upper-trap builder. Holding a barbell at arm\'s length, you lift your shoulders straight up toward your ears and lower them under control. Because the movement is short and the traps are strong, you can load it heavy, which makes it one of the most direct ways to add size to the upper back and neck.',

  primaryMuscles: ['Upper Traps'],
  secondaryMuscles: ['Levator Scapulae', 'Forearms / Grip', 'Rhomboids'],

  musclesWorked: [
    { name: 'Upper Traps',      role: 'primary',   percentage: 70, color: '#ef4444' },
    { name: 'Levator Scapulae', role: 'secondary', percentage: 15, color: '#f59e0b' },
    { name: 'Forearms / Grip',  role: 'tertiary',  percentage: 10, color: '#6b7280' },
    { name: 'Rhomboids',        role: 'tertiary',  percentage: 5,  color: '#6b7280' },
  ],

  instructions: [
    'Set a barbell in a rack at about mid-thigh height.',
    'Grip it overhand, hands just outside your thighs, and stand up with it so it hangs at arm\'s length.',
    'Stand tall with your feet hip-width apart, chest up and core braced.',
    'Keeping your arms straight, lift your shoulders straight up toward your ears as high as you can.',
    'Squeeze your traps hard at the top for a one-second pause.',
    'Lower your shoulders slowly until you feel a full stretch in your traps, then repeat.',
  ],

  formTips: [
    'Move straight up and down. Rolling your shoulders forward or back adds nothing and strains the joint.',
    'Keep your arms straight. Bending the elbows turns it into an upright row.',
    'Pause at the top and lower slowly. The squeeze and the stretch do more than the weight.',
    'Keep your head neutral, looking forward. Don\'t jut your chin forward as you lift.',
    'Use lifting straps if your grip gives out before your traps do.',
  ],

  // null = use the exercise's video from the database (RepLab CDN video, id 338).
  videoId: null,
};

export default barbellShrug;
