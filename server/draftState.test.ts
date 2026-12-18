import { describe, expect, it } from "vitest";
import { initialDraft, isDirty, markDraftSaved, syncDraft } from "../client/src/hooks/useDraft";

const saved = { price: "10.00", label: "" };

describe("syncDraft", () => {
  it("adopts refetched server data while the form is clean", () => {
    const state = syncDraft(initialDraft(1, saved), 1, { price: "12.00", label: "" });
    expect(state.draft).toEqual({ price: "12.00", label: "" });
    expect(isDirty(state)).toBe(false);
  });

  it("keeps unsaved edits when a refetch brings new data for the same record", () => {
    const edited = { ...initialDraft(1, saved), draft: { price: "9.50", label: "-5%" } };
    const state = syncDraft(edited, 1, { price: "10.00", label: "" , extra: undefined } as typeof saved);
    expect(state).toBe(edited);
    const changedOnServer = syncDraft(edited, 1, { price: "11.00", label: "" });
    expect(changedOnServer.draft).toEqual({ price: "9.50", label: "-5%" });
    expect(isDirty(changedOnServer)).toBe(true);
  });

  it("replaces the draft when another record is opened", () => {
    const edited = { ...initialDraft(1, saved), draft: { price: "9.50", label: "-5%" } };
    expect(syncDraft(edited, 2, { price: "3.00", label: "" }).draft).toEqual({ price: "3.00", label: "" });
  });

  it("after a save, shows the saved values until the refetch and then the server's version", () => {
    const edited = { ...initialDraft(1, saved), draft: { price: "9.5", label: "-5%" } };
    const afterSave = markDraftSaved(edited);
    expect(isDirty(afterSave)).toBe(false);
    expect(syncDraft(afterSave, 1, saved)).toBe(afterSave);
    expect(syncDraft(afterSave, 1, { price: "9.50", label: "-5%" }).draft).toEqual({ price: "9.50", label: "-5%" });
  });
});
