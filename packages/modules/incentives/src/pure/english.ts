import { formatBps, formatMilli } from './money';
import type { Step } from './types';

/*
 * The working and the rule in English sentences, for the statement document (a template merges text,
 * the screens use their own translation keys for the same codes). Parameters are formatted by the
 * ending of their name: `…Paise` as rupees, `…Bps` as a percent, `…Milli` as a plain number.
 */

const GROUPED = new Intl.NumberFormat('en-IN');
const DAY = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});

export function rupeesText(paise: bigint): string {
  const whole = paise / 100n;
  const rest = paise % 100n;
  const grouped = GROUPED.format(whole);
  return rest === 0n ? `₹${grouped}` : `₹${grouped}.${rest.toString().padStart(2, '0')}`;
}

const dateText = (iso: string): string =>
  /^\d{4}-\d{2}-\d{2}$/.test(iso) ? DAY.format(new Date(`${iso}T00:00:00Z`)) : iso;

function format(key: string, value: string): string {
  if (value === '') return '';
  if (key.endsWith('Paise')) return rupeesText(BigInt(value));
  if (key.endsWith('Bps')) return `${formatBps(BigInt(value))}%`;
  if (key.endsWith('Milli')) return formatMilli(BigInt(value));
  if (/(^|[a-z])On$|^on$|^until$|^anchor$/.test(key)) return dateText(value);
  return value;
}

const SENTENCES: Record<string, (p: Record<string, string>) => string> = {
  'measure.actual': (p) => `${p.measure}: ${p.valueMilli}`,
  'target.none': () => 'No target is set, so nothing is payable.',
  'target.target': (p) => `Target for the cycle: ${p.targetMilli}.`,
  'target.attainment': (p) => `Attainment: ${p.attainmentBps}.`,
  'target.payout': (p) => `Payout rate ${p.payoutBps} of the base amount ${p.basePaise}.`,
  'slab.all': (p) =>
    `${p.unitsMilli} units at ${p.ratePaise} each (the slab the total falls in) = ${p.amountPaise}.`,
  'slab.part': (p) =>
    `Units ${p.fromMilli} to ${p.toMilli} (${p.unitsMilli}) at ${p.ratePaise} each = ${p.amountPaise}.`,
  'deal.mine': (p) => `Deal ${p.ref} (${p.on}): your share ${p.shareBps} = ${p.amountPaise}.`,
  'milestone.mine': (p) => `Milestone ${p.ref} (${p.on}): as ${p.role}, ${p.amountPaise}.`,
  'referral.done': (p) =>
    `Referral ${p.ref}: the joiner completed ${p.days} days (needed ${p.requiredDays}) = ${p.amountPaise}.`,
  'referral.notYet': (p) =>
    `Referral ${p.ref}: ${p.days} days completed, ${p.requiredDays} needed. Not payable yet.`,
  'retention.stayed': (p) => `Still employed on ${p.until}: the retention amount is payable.`,
  'retention.left': (p) => `Not employed on ${p.until}: nothing is payable.`,
  'event.notEligible': (p) => `${p.ref} (${p.on}): not eligible on that day, so not counted.`,
  late: (p) => `${p.ref} (${p.on}) arrived after its cycle was paid.`,
  'late.for': (p) => `Adjustment for cycle ${p.serial}, paid earlier.`,
  'late.adjust': (p) => `Now worked out at ${p.newPaise}; paid before ${p.paidPaise}.`,
  'factor.byDay': (p) => `Eligible ${p.eligibleDays} of ${p.days} days in the cycle.`,
  'factor.cutoff': (p) =>
    `Eligibility judged on ${p.on}: ${p.eligible === 'yes' ? 'eligible, paid in full' : 'not eligible, nothing payable'}.`,
  'cap.cycle': (p) => `Held to the cap for one cycle: ${p.capPaise}.`,
  'cap.year': (p) =>
    `Held to what is left of the yearly cap (the ${p.year === 'fy' ? 'financial' : 'calendar'} year): ${p.remainingPaise}.`,
  clawback: (p) =>
    `Retention paid for ${p.awardedOn} is taken back: left on ${p.leftOn}, ${p.amountPaise}.`,
  result: (p) => `Amount: ${p.amountPaise}.`,
};

/** One step as an English sentence. */
export function stepText(step: Step): string {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(step.params)) params[key] = format(key, value);
  const sentence = SENTENCES[step.code];
  return sentence ? sentence(params) : step.code;
}

const RULE_KIND: Record<string, string> = {
  target: 'target-based',
  slab: 'slab',
  deal: 'per deal',
  milestone: 'project milestone',
  referral: 'referral',
  retention: 'retention',
};

/** The rule version in words, as sentences. */
export function ruleText(steps: readonly Step[]): string[] {
  const out: string[] = [];
  for (const step of steps) {
    const p: Record<string, string> = {};
    for (const [key, value] of Object.entries(step.params)) p[key] = format(key, value);
    switch (step.code) {
      case 'rule.kind':
        out.push(`A ${RULE_KIND[step.params.kind ?? ''] ?? ''} incentive.`);
        break;
      case 'rule.measure':
        out.push(`Measured by: ${p.measure}.`);
        break;
      case 'rule.eligibility':
        out.push(
          `For departments ${p.departments}, grades ${p.grades}, designations ${p.designations}; named people ${p.people}.`,
        );
        break;
      case 'rule.notice':
        out.push(`People on notice ${p.allowed === 'yes' ? 'are' : 'are not'} eligible.`);
        break;
      case 'rule.cycle':
        out.push(`Cycle: ${p.unit}.`);
        break;
      case 'rule.target':
        out.push(
          `Base amount ${p.basePaise}; target ${step.params.targetMilli === '0' ? 'taken from each person’s own target' : p.targetMilli}.`,
        );
        break;
      case 'rule.threshold':
        out.push(`Attainment up to ${p.upToBps}: ${p.payoutBps} of the base.`);
        break;
      case 'rule.thresholdLast':
        out.push(`Above that: ${p.payoutBps} of the base.`);
        break;
      case 'rule.slabMode':
        out.push(
          p.mode === 'all_units'
            ? 'A slab applies to all units.'
            : 'A slab applies only to the units within it.',
        );
        break;
      case 'rule.slabRow':
        out.push(`Up to ${p.upToMilli} units: ${p.ratePaise} a unit.`);
        break;
      case 'rule.slabLast':
        out.push(`Beyond that: ${p.ratePaise} a unit.`);
        break;
      case 'rule.deal':
        out.push(
          p.basis === 'fixed'
            ? `A fixed ${p.amountPaise} a deal, shared by the deal's shares.`
            : `${p.shareBps} of the deal value, shared by the deal's shares.`,
        );
        break;
      case 'rule.milestone':
        out.push(`${p.amountPaise} when a milestone is recorded, split by role.`);
        break;
      case 'rule.role':
        out.push(`Role ${p.role}: ${p.shareBps}.`);
        break;
      case 'rule.referral':
        out.push(`${p.amountPaise} when the referred joiner completes ${p.days} days.`);
        break;
      case 'rule.retention':
        out.push(
          `${p.amountPaise} for staying until ${p.until}; taken back if the person leaves within ${p.clawbackDays} days.`,
        );
        break;
      case 'rule.caps':
        out.push(
          `At most ${p.cyclePaise === '' || step.params.cyclePaise === '0' ? 'no cap' : p.cyclePaise} a cycle and ${step.params.yearPaise === '0' ? 'no cap' : p.yearPaise} a year.`,
        );
        break;
      case 'rule.part':
        out.push(
          `A person who joined, left or moved seat in the cycle: ${p.mode === 'by_day' ? 'by the day' : `judged on day ${p.cutoffDay}`}; a cycle cut short: ${p.shortCycle === 'prorate' ? 'prorated' : 'in full'}.`,
        );
        break;
      case 'rule.rounding':
        out.push(`Fractions of a paisa round ${p.mode}.`);
        break;
      case 'rule.component':
        out.push(`Paid through payroll as ${p.component}.`);
        break;
      default:
        break;
    }
  }
  return out;
}
