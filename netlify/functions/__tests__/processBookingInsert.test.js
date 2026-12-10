import { describe, it, expect } from 'vitest';
import { missingWorkItemColumn, formatDbError } from '../_shared/processBooking.js';

describe('work item insert errors', () => {
  it('names a column the live database has not added yet', () => {
    expect(missingWorkItemColumn({
      message: "Could not find the 'estimate_state' column of 'work_items' in the schema cache",
    })).toBe('estimate_state');
    expect(missingWorkItemColumn({
      message: 'column "extraction_result" of relation "work_items" does not exist',
    })).toBe('extraction_result');
    expect(missingWorkItemColumn({ message: 'null value in column "customer_name"' })).toBeNull();
  });

  it('keeps the database details on the error', () => {
    expect(formatDbError({
      message: 'insert failed',
      details: 'Failing row',
      code: 'PGRST204',
    })).toBe('insert failed | Failing row | PGRST204');
  });
});
