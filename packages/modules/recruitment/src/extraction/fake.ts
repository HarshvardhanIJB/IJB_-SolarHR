import type { ResumeExtractor, ResumeInput } from './extractor';

/*
 * A resume extractor for tests and demos: returns a fixed answer, never touches the network.
 * The sample answer describes an invented person.
 */

export const sampleExtraction = {
  education: {
    value: [
      {
        institution: 'Demo Institute of Technology',
        degree: 'B.E.',
        fieldOfStudy: 'Electrical Engineering',
        year: '2016',
      },
    ],
    confidence: 0.93,
    snippet: 'B.E. Electrical Engineering, Demo Institute of Technology, 2016',
  },
  experience: {
    value: [
      { employer: 'Sunrise Demo Energy', title: 'Site Engineer', from: '2016-07', to: '2020-03' },
      {
        employer: 'Helios Demo Projects',
        title: 'Senior Engineer',
        from: '2020-04',
        to: 'present',
      },
    ],
    confidence: 0.9,
    snippet: 'Senior Engineer, Helios Demo Projects, Apr 2020 to present',
  },
  totalYears: { value: 8.5, confidence: 0.8, snippet: '8+ years of experience' },
  solarExperience: {
    value: {
      has: true,
      years: 8,
      projectKinds: ['rooftop', 'ground-mount'],
      evidence: 'Commissioned 40 MW of rooftop and ground-mount plants.',
    },
    confidence: 0.88,
    snippet: 'Commissioned 40 MW of rooftop and ground-mount plants',
  },
  skills: {
    value: ['AutoCAD', 'PVsyst', 'Commissioning'],
    confidence: 0.85,
    snippet: 'AutoCAD, PVsyst',
  },
  certifications: {
    value: ['Demo PV Installer Level 2'],
    confidence: 0.7,
    snippet: 'PV Installer Level 2',
  },
  location: { value: 'Pune', confidence: 0.75, snippet: 'Pune, Maharashtra' },
};

export interface FakeExtractor extends ResumeExtractor {
  /** Resumes it was asked to read (file names only). */
  readonly calls: string[];
}

export function createFakeResumeExtractor(
  answer: unknown | ((input: ResumeInput) => unknown) = sampleExtraction,
  options: { model?: string; fail?: string } = {},
): FakeExtractor {
  const calls: string[] = [];
  return {
    model: options.model ?? 'fake-extractor',
    calls,
    async extract(input) {
      calls.push(input.fileName);
      if (options.fail) throw new Error(options.fail);
      return typeof answer === 'function' ? (answer as (i: ResumeInput) => unknown)(input) : answer;
    },
  };
}
