import { describe, expect, it } from "vitest";
import {
  CALL_TOKENS,
  estimateLaunch,
  formatCost,
  imageCost,
  imageModeCost,
  namingCost,
  refusalCost,
  refusalsCost,
  textCallCost,
  visionCost,
} from "../src/config/pricing.js";

describe("pricing", () => {
  it("prices a Claude call from the model's list rates", () => {
    expect(textCallCost("claude-sonnet-5", { input: 1_000_000, output: 0 })).toBe(2);
    expect(textCallCost("claude-opus-5", { input: 0, output: 1_000_000 })).toBe(25);
    expect(namingCost("claude-sonnet-5")).toBeCloseTo(
      (CALL_TOKENS.naming.input * 2 + CALL_TOKENS.naming.output * 10) / 1_000_000,
      6,
    );
    // The judgement is part of the naming call, so a refusal costs exactly that call.
    expect(refusalCost("claude-sonnet-5")).toBe(namingCost("claude-sonnet-5"));
    expect(refusalsCost(["claude-sonnet-5", "claude-haiku-4-5"])).toBeCloseTo(
      (namingCost("claude-sonnet-5") as number) + (namingCost("claude-haiku-4-5") as number),
      9,
    );
    expect(refusalsCost([])).toBe(0);
    expect(refusalsCost(["claude-sonnet-5", "claude-unknown"])).toBeNull();
    expect(visionCost("claude-haiku-4-5")).toBeCloseTo(
      (CALL_TOKENS.vision.input * 1 + CALL_TOKENS.vision.output * 5) / 1_000_000,
      6,
    );
    expect(namingCost("claude-unknown")).toBeNull();
    expect(imageCost("gpt-image-1")).toBe(0.042);
    expect(imageCost("dall-e-9")).toBeNull();
  });

  it("describes what each image mode spends, typically and at worst", () => {
    expect(imageModeCost("reuse", "skip", "gpt-image-1")).toMatchObject({ typical: { usd: 0 }, worst: { usd: 0 } });
    expect(imageModeCost("reuse", "fallback", "gpt-image-1")).toMatchObject({
      typical: { usd: 0 },
      worst: { usd: 0.042 },
    });
    expect(imageModeCost("generate", "skip", "gpt-image-1")).toMatchObject({
      typical: { usd: 0.042 },
      worst: { usd: 0.042 },
    });
    expect(imageModeCost("cached", "skip", "gpt-image-1")).toMatchObject({
      typical: { usd: 0 },
      worst: { usd: 0.042 },
    });
    expect(imageModeCost("tweet", "skip", "gpt-image-1").typical.usd).toBe(0);
    expect(imageModeCost("generate", "skip", "mystery").typical.usd).toBeNull();
  });

  it("estimates a launch under the gmgn-only override: naming only, misses skipped", () => {
    const e = estimateLaunch(
      { claudeModel: "claude-sonnet-5", imageModel: "gpt-image-1", imageSource: "reuse", reuseMissPolicy: "skip" },
      { modes: ["generate", "cached"], memeRules: 1, maxPerHour: 15, maxPerDay: 200 },
    );
    const naming = namingCost("claude-sonnet-5") as number;
    const vision = visionCost("claude-sonnet-5") as number;
    expect(e.perLaunch.low).toBeCloseTo(naming, 6);
    expect(e.perLaunch.high).toBeCloseTo(naming + vision, 6);
    expect(e.perDayMax).toBeCloseTo((naming + vision) * 200, 6);
    expect(e.perHourMax).toBeCloseTo((naming + vision) * 15, 6);
    expect(e.unknown).toEqual([]);
    expect(e.image?.worst.why).toContain("skips");
  });

  it("ranges over the rules' own modes when the source is per rule", () => {
    const e = estimateLaunch(
      { claudeModel: "claude-opus-5", imageModel: "gpt-image-1", imageSource: "rules", reuseMissPolicy: "skip" },
      { modes: ["cached", "generate", "reuse"], memeRules: 0 },
    );
    const naming = namingCost("claude-opus-5") as number;
    expect(e.image).toBeNull();
    expect(e.perLaunch.low).toBeCloseTo(naming, 6);
    expect(e.perLaunch.high).toBeCloseTo(naming + (visionCost("claude-opus-5") as number) + 0.042, 6);
    expect(e.perDayMax).toBeNull();
  });

  it("reports models it cannot price instead of guessing", () => {
    const e = estimateLaunch(
      { claudeModel: "claude-next", imageModel: "gpt-image-9", imageSource: "generate", reuseMissPolicy: "skip" },
      null,
    );
    expect(e.naming).toBeNull();
    expect(e.perLaunch).toEqual({ low: null, high: null });
    expect(e.unknown).toEqual(["claude-next", "gpt-image-9"]);
    const reuse = estimateLaunch(
      { claudeModel: "claude-sonnet-5", imageModel: "gpt-image-9", imageSource: "reuse", reuseMissPolicy: "skip" },
      null,
    );
    // The image model is never used under reuse + skip, so its price does not matter.
    expect(reuse.unknown).toEqual([]);
    expect(reuse.perLaunch.high).not.toBeNull();
  });

  it("formats costs at a readable precision", () => {
    expect(formatCost(null)).toBe("n/a");
    expect(formatCost(0)).toBe("$0");
    expect(formatCost(0.0053)).toBe("$0.005");
    expect(formatCost(0.042)).toBe("$0.042");
    expect(formatCost(1.2)).toBe("$1.20");
  });
});
