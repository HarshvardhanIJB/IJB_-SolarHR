import { describe, expect, it } from 'vitest';
import { attendanceCounts } from './day-counts';

describe('statutory muster day columns', () => {
  it('adds each day to its column, a half day to two, and works out no paid days', () => {
    const counts = attendanceCounts(
      ['present', 'work_from_home', 'holiday', 'weekly_off', 'on_leave', 'half_day', 'absent'].map(
        (status) => ({ status }),
      ),
    );
    expect(counts).toEqual({ present: 2.5, absent: 1.5, leave: 1, holiday: 1, weekly_off: 1 });
  });
});
