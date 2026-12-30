// Offensive-word filter for anything other people can see in the Community
// (App Store guideline 1.2). Uses the `obscenity` library's English list, which
// also catches look-alikes ("sh1t") and leaves words like "snatch" alone.
//
// Where it applies: usernames chosen at signup, and the Community feed (posts
// whose exercise or program name is offensive are shown only to their owner; an
// offensive username shows as "Lifter #123"). Names a user keeps to themselves
// are never blocked. Anything it misses can still be reported.
import {
  DataSet, RegExpMatcher, englishDataset, englishRecommendedTransformers, parseRawPattern,
} from 'obscenity';

// Ordinary gym talk ("Ass to Grass Squat").
const ALLOWED_IN_GYM = new Set(['ass', 'arse']);
const EXTRA_WORDS = ['nazi', 'hitler'];
const REAL_SURNAMES = ['dickson', 'dickinson', 'dickerson', 'dickens', 'dickey', 'dickman'];

const data = new DataSet().addAll(englishDataset)
  .removePhrasesIf((phrase) => ALLOWED_IN_GYM.has(phrase.metadata?.originalWord));
for (const word of EXTRA_WORDS) {
  data.addPhrase((p) => p.setMetadata({ originalWord: word }).addPattern(parseRawPattern(word)));
}
data.addPhrase((p) => REAL_SURNAMES.reduce((q, name) => q.addWhitelistedTerm(name), p.setMetadata({ originalWord: 'surnames' })));

const matcher = new RegExpMatcher({ ...data.build(), ...englishRecommendedTransformers });

// "f u c k" / "f.u.c.k" → "fuck"
const joinSpacedLetters = (text) => text.replace(/\b\w(?:[\s._*-]+\w\b){2,}/g, (m) => m.replace(/[\s._*-]+/g, ''));

export function isOffensive(text) {
  const s = String(text ?? '').trim();
  return !!s && (matcher.hasMatch(s) || matcher.hasMatch(joinSpacedLetters(s)));
}

// The public name shown in the Community: never an email or legal name.
export function communityName(user, fallback = 'Lifter') {
  if (user?.username && !isOffensive(user.username)) return user.username;
  return user?.account_id ? `Lifter #${user.account_id}` : fallback;
}
