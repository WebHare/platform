import { Money } from "@webhare/std";

/// Target for the testInvoke tests in test_tests.ts
export const testInvokeApi = {
  echo: (...args: unknown[]) => ({
    args,
    date: new Date("2026-11-29T12:34:56.789Z"),
    money: new Money("12.50")
  })
};
