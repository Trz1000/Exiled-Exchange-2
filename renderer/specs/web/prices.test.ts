import { __testExports, NinjaSchema } from "@/web/background/Prices";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setupTests } from "@specs/vitest.setup";
import { init } from "@/assets/data";

describe("useTradeApi", () => {
  beforeEach(async () => {
    setupTests();
    await init("en");
    vi.clearAllMocks();
  });

  it("parseXchg", () => {
    const blob =
      '{"core":{"rates":{"exalted":2312,"chaos":76.2},"primary":"divine","secondary":"chaos"},"itemOverviews":[{"type":"Currency","lines":[{"name":"Orb of Alchemy","detailsId":"orb-of-alchemy","id":"alch","primaryValue":0.00003575,"volumePrimaryValue":0.4008,"maxVolumeCurrency":"exalted",';
    const expected = {
      rates: {
        exalted: 2312,
        chaos: 76.2,
      },
      primary: "divine",
      secondary: "chaos",
    };
    const result = __testExports.parseXchg(blob);

    expect(result).toEqual(expected);
  });

  it("splitJsonBlob", () => {
    const blobSchema: NinjaSchema = {
      schemaVersion: 1,
      map: [
        {
          ns: "ITEM",
          cx: true,
          url: "my-url",
          type: "Currency",
        },
      ],
    };
    const blob =
      'chaos"},"itemOverviews":[{"type":"Currency","lines":[{"name":"Orb of Alchemy","detailsId":"orb-of-alchemy","id":"alch","primaryValue":0.00003575,"volumePrimaryValue":0.4008,"maxVolumeCurrency":"exalted","maxVolumeRate":12.05,"sparkline":{"totalChange":-40.89,"data":[-9.56,-69.14,-70.07,-20.05,-14.13,18.75,-40.89]}},{"name":"Exalted Orb","detailsId":"exalted-orb","id":"exalted","primaryValue":0.0004308,"volumePrimaryValue":449.7,"maxVolumeCurrency":"divine","maxVolumeRate":2321,"sparkline":{"totalChange":-20.32,"data":[-5.22,-15.82,-13.6,-15.2,-15.99,-21.78,-20.32]}}]}]';

    const result = __testExports.splitJsonBlob(blob, blobSchema);
    expect(result).toHaveLength(1);
  });

  it("smartCurrencyValue uses Divine -> Chaos -> Exalted ladder", () => {
    const rates = { chaos: 25, exalted: 350 };

    // >= 1.05 div stays in div
    expect(__testExports.smartCurrencyValue(3.2, rates)).toEqual({
      min: 3.2,
      max: 3.2,
      currency: "div",
    });

    // 0.95..1.05 div snaps cleanly to 1 div
    expect(__testExports.smartCurrencyValue(0.98, rates)).toEqual({
      min: 1,
      max: 1,
      currency: "div",
    });

    // Mid-value (< 1 div, >= 1 c) displays in Chaos, never hundreds of Exalts
    const mid = __testExports.smartCurrencyValue(0.56, rates);
    expect(mid.currency).toBe("chaos");
    expect(mid.min).toBeCloseTo(14, 5);

    // Small value (< 1 c) falls back to Exalted
    const small = __testExports.smartCurrencyValue(0.02, rates);
    expect(small.currency).toBe("exalted");
    expect(small.min).toBeCloseTo(7, 5);
  });

  it("parseOverviewSlice parses both mid-array and final slices", () => {
    const midSlice =
      '{"type":"Currency","lines":[{"name":"Chaos Orb","primaryValue":0.04,"detailsId":"chaos-orb"}]},';
    const lastSlice =
      '{"type":"Verisium","lines":[{"name":"Celestial Alloy","primaryValue":0.56,"detailsId":"celestial-alloy"}]}]}';

    expect(__testExports.parseOverviewSlice(midSlice)?.lines?.[0].name).toBe(
      "Chaos Orb",
    );
    expect(__testExports.parseOverviewSlice(lastSlice)?.lines?.[0].name).toBe(
      "Celestial Alloy",
    );
  });
});
