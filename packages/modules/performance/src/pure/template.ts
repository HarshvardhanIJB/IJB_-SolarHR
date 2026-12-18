import type { RatingStep, TemplateQuestion } from './ratings';

/*
 * The starter template a new cycle gets (an invented demo wording; a company edits it, per grade, in
 * the cycle's set-up). The questions and the scale are data on the template row, never constants a
 * review reads.
 */
export const DEFAULT_RATING_SCALE: RatingStep[] = [
  {
    value: 1,
    label: 'Needs improvement',
    description: 'Did not meet most expectations of the role.',
  },
  { value: 2, label: 'Partly meets', description: 'Met some expectations, with clear gaps.' },
  { value: 3, label: 'Meets', description: 'Met the expectations of the role.' },
  { value: 4, label: 'Exceeds', description: 'Often went beyond the expectations of the role.' },
  { value: 5, label: 'Outstanding', description: 'Consistently far beyond the expectations.' },
];

export const DEFAULT_QUESTIONS: TemplateQuestion[] = [
  {
    key: 'self_achievements',
    section: 'self',
    prompt: 'What are you most proud of this year?',
    kind: 'text',
    required: true,
  },
  {
    key: 'self_growth',
    section: 'self',
    prompt: 'Where do you want to grow next?',
    kind: 'text',
    required: false,
  },
  {
    key: 'manager_summary',
    section: 'manager',
    prompt: 'Summarise the person’s year against their goals.',
    kind: 'text',
    required: true,
  },
  {
    key: 'manager_rating',
    section: 'manager',
    prompt: 'Overall rating',
    kind: 'rating',
    required: true,
  },
  {
    key: 'peer_strengths',
    section: 'peer',
    prompt: 'What does this person do especially well?',
    kind: 'text',
    required: true,
  },
  {
    key: 'peer_suggestions',
    section: 'peer',
    prompt: 'What could they do differently?',
    kind: 'text',
    required: false,
  },
];
