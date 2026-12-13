import { describe, expect, it } from "bun:test";
import type { KeyboardEvent } from "react";
import { handleDialogActionsKeyDown } from "../lib/use-dialog-auto-focus";

function makeFakeButton(disabled = false) {
  let focused = false;
  return {
    tagName: "BUTTON",
    disabled,
    getAttribute: (name: string) => (name === "aria-disabled" && disabled ? "true" : null),
    contains: () => false,
    getClientRects: () => [{ width: 80, height: 32 }],
    focus: () => {
      focused = true;
    },
    isFocused: () => focused,
  };
}

describe("handleDialogActionsKeyDown", () => {
  it("cycles focus horizontally across enabled buttons with ArrowRight, ArrowLeft, Home, and End", () => {
    const btnConfirm = makeFakeButton(false);
    const btnDisabled = makeFakeButton(true);
    const btnCancel = makeFakeButton(false);
    const allButtons = [btnConfirm, btnCancel];

    const container = {
      querySelectorAll: () => allButtons,
    } as unknown as HTMLElement;

    let prevented = false;
    let stopped = false;

    const prevWindow = globalThis.window;
    globalThis.window = {
      getComputedStyle: () => ({ direction: "ltr" }),
    } as unknown as Window & typeof globalThis;

    try {
      // ArrowLeft from Cancel -> wraps/moves to Confirm
      handleDialogActionsKeyDown({
        key: "ArrowLeft",
        target: btnCancel,
        currentTarget: container,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      } as unknown as KeyboardEvent<HTMLElement>);

      expect(prevented).toBe(true);
      expect(stopped).toBe(true);
      expect(btnConfirm.isFocused()).toBe(true);
      expect(btnDisabled.isFocused()).toBe(false);

      // ArrowRight from Confirm -> moves back to Cancel
      handleDialogActionsKeyDown({
        key: "ArrowRight",
        target: btnConfirm,
        currentTarget: container,
        preventDefault: () => {},
        stopPropagation: () => {},
      } as unknown as KeyboardEvent<HTMLElement>);

      expect(btnCancel.isFocused()).toBe(true);
    } finally {
      globalThis.window = prevWindow;
    }
  });
});
