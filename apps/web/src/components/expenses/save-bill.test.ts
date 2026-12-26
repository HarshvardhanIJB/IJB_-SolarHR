import { describe, expect, it, vi } from 'vitest';
import { saveBillAndFile } from './save-bill';

const steps = () => ({
  add: vi.fn(async () => ({ id: 'line-1' })),
  update: vi.fn(async (id: string) => ({ id })),
});

describe('saving a bill and its file', () => {
  it('edits the saved line on the next try when the file did not go up', async () => {
    const { add, update } = steps();
    const attach = vi.fn<(billId: string) => Promise<void>>();
    attach.mockRejectedValueOnce(new Error('the upload failed'));

    const first = await saveBillAndFile({ editingId: null, add, update, attach });
    expect(first.saved.id).toBe('line-1');
    expect(first.attachError).not.toBeNull();

    // The form now holds the saved line, as its first result says.
    const second = await saveBillAndFile({ editingId: first.saved.id, add, update, attach });
    expect(second.attachError).toBeNull();
    expect(add).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('line-1');
    expect(attach).toHaveBeenLastCalledWith('line-1');
  });

  it('attaches nothing when the line itself is refused', async () => {
    const attach = vi.fn(async () => undefined);
    await expect(
      saveBillAndFile({
        editingId: null,
        add: async () => {
          throw new Error('refused');
        },
        update: steps().update,
        attach,
      }),
    ).rejects.toThrow('refused');
    expect(attach).not.toHaveBeenCalled();
  });
});
