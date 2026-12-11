// Criteria text from docs/rubric.md. Weights are deliberately absent: judges never see them.

export const INTRO =
  'Score the idea and its potential, not how finished it is. This is a prototype: what matters is whether it could plausibly be developed into what CHI needs by May.';

export const CRITERIA = [
  {
    key: 'ux',
    label: 'User Experience',
    desc: 'How clear and useful the experience could be for an attendee at a busy conference. Judge the design intent, not the polish.',
    a1: 'The core idea is hard to grasp, and it is not clear how it would help attendees.',
    a3: 'The main idea and flow are clear; rough edges and gaps could reasonably be fixed by May.',
    a5: 'A compelling, easy-to-grasp experience that fits real conference moments (on a phone, between sessions), even where much of it is mocked up.',
  },
  {
    key: 'novelty',
    label: 'Novelty & Creativity',
    desc: 'How original the idea or approach is, compared with the official programme app and existing tools.',
    a1: 'Mainly repeats what the official app or common event tools already do.',
    a3: 'A fresh angle on a familiar need, or a known idea applied well to CHI.',
    a5: 'A genuinely new way to experience the conference that you have not seen before.',
  },
  {
    key: 'access',
    label: 'Inclusion & Accessibility',
    desc: 'Who it could serve: keyboard and screen-reader users, low vision, motion and sensory needs, language, and attendees with different experience of CHI. Judge the intent and the plan as well as what is built.',
    a1: 'Inclusion and accessibility are not considered, and the design would be hard to make accessible.',
    a3: 'Considers access and some groups of attendees; there are gaps, but a plausible way to close them.',
    a5: 'Inclusion shapes the design, with a credible plan to serve attendees who are often overlooked, such as remote, first-time, disabled or non-native-speaker attendees.',
  },
  {
    key: 'relevance',
    label: 'Relevance to CHI Use Cases',
    desc: 'How well it meets real needs at CHI: parallel sessions, meeting people, first-time attendees, hybrid participation, finding your way around the venue.',
    a1: 'A generic event app with little connection to how CHI works.',
    a3: 'Addresses a real CHI need for some attendees.',
    a5: 'Tackles an important CHI problem convincingly and could make a visible difference in Pittsburgh.',
  },
  {
    key: 'tech',
    label: 'Technical Execution',
    desc: 'Whether the approach is sound and could plausibly be developed into a reliable app by May, judged from the demo and the automated summary.',
    a1: 'The approach looks unworkable at conference scale, and it is unclear how it could be fixed.',
    a3: 'A workable approach; gaps and mocked-up parts could plausibly be built out by May.',
    a5: 'A strong, well-chosen approach with a clear, realistic path to a reliable app at full conference scale.',
  },
] as const;

export const RECOMMENDATIONS = [
  ['accept', 'Accept'],
  ['borderline', 'Borderline'],
  ['decline', 'Decline'],
] as const;

export const READINESS = [
  { key: 'buildable', label: 'Could the parts not built yet be finished in time for CHI 2027 in May?', options: [['yes', 'Yes'], ['with_work', 'With work'], ['unlikely', 'Unlikely']] },
  { key: 'support', label: 'Do you see problems running or supporting it during the conference?', options: [['none', 'None I can see'], ['minor', 'Minor'], ['serious', 'Serious']] },
  { key: 'data', label: "Is what it does, or plans to do, with attendees' personal data appropriate?", options: [['yes', 'Yes'], ['concerns', 'Some concerns'], ['no', 'No']] },
] as const;

export const AWARDS = [
  ['ux', 'Best user experience'],
  ['innovative', 'Most innovative'],
  ['inclusion', 'Best for inclusion and accessibility'],
] as const;

export const CONFLICT_LIST = [
  'your current or recent student, supervisor or line manager',
  'at your institution, or a recent co-author or close collaborator',
  'a family member or close friend',
  'anyone else whose entry you could not judge fairly',
];
