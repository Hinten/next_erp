import { describe, expect, it } from 'vitest';
import {
  DELETE_MARK,
  draftEditorRow,
  hasSavedDeletion,
  stripDraftRowFlags,
  stripMarkedForDeletion,
} from './markForDeletion';

describe('stripMarkedForDeletion', () => {
  it('drops items flagged for deletion', () => {
    const input = [{ id: 'a' }, { id: 'b', [DELETE_MARK]: true }, { id: 'c' }];
    expect(stripMarkedForDeletion(input)).toEqual([{ id: 'a' }, { id: 'c' }]);
  });

  it('strips the transient marker from surviving items (deep-equality has no marker key)', () => {
    const input = [{ id: 'a', [DELETE_MARK]: false }];
    expect(stripMarkedForDeletion(input)).toEqual([{ id: 'a' }]);
  });

  it('returns non-array values untouched', () => {
    expect(stripMarkedForDeletion(null)).toBeNull();
    expect(stripMarkedForDeletion('x')).toBe('x');
  });
});

it('detects a pending saved removal while allowing removal of a draft in the same nested field', () => {
  const draft = draftEditorRow({ id: 'draft', [DELETE_MARK]: true });
  const saved = { id: 'stored', [DELETE_MARK]: true };
  expect(hasSavedDeletion({ tabs: { photos: [draft] } })).toBe(false);
  expect(hasSavedDeletion({ tabs: { photos: [draft, saved] } })).toBe(true);
  expect(hasSavedDeletion({ tabs: { photos: [draft, { ...saved, [DELETE_MARK]: false }] } })).toBe(
    false,
  );
});

it('drops the draft marker at the save boundary so the surviving row becomes a saved row', () => {
  const draft = draftEditorRow({ id: 'draft' });
  expect(stripDraftRowFlags({ rows: [draft] })).toEqual({ rows: [{ id: 'draft' }] });
});
