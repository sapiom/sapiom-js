import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { ElementNotFoundError, findInFrames } from "./index";

const executablePath = [
  process.env.CHROME_PATH,
  chromium.executablePath(),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((candidate): candidate is string =>
  Boolean(candidate && existsSync(candidate)),
);

(executablePath ? describe : describe.skip)("findInFrames in Chromium", () => {
  let browser: Browser;
  let page: Page;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, headless: true });
  });
  afterAll(async () => {
    await browser?.close();
  });
  beforeEach(async () => {
    page = await browser.newPage();
  });
  afterEach(async () => {
    await page?.close();
  });

  test("finds a button two frames deep without clicking", async () => {
    await page.setContent("<iframe></iframe>");
    await page.frames()[1].setContent("<iframe></iframe>");
    await page
      .frames()[2]
      .setContent(
        '<button onclick="this.remove()">Use this payment method</button>',
      );
    const found = await findInFrames(page, {
      role: "button",
      name: "Use this payment method",
    });
    expect(await found.isVisible()).toBe(true);
    expect(await found.count()).toBe(1);
  });

  test("skips invisible matches and finds a later visible frame", async () => {
    await page.setContent("<button hidden>Continue</button><iframe></iframe>");
    await page.frames()[1].setContent("<button>Continue</button>");
    expect(
      await (
        await findInFrames(page, { role: "button", name: /continue/i })
      ).isVisible(),
    ).toBe(true);
  });

  test.each([false, true])(
    "finds later visible DOM match before later frames (%s)",
    async (withFrame) => {
      await page.setContent(
        '<button aria-label="Continue" style="position:absolute;width:0;height:0;padding:0;border:0;overflow:hidden"></button><button id="visible">Continue</button>' +
          (withFrame
            ? '<iframe srcdoc="<button>Continue</button>"></iframe>'
            : ""),
      );
      const matches = page.getByRole("button", { name: "Continue" });
      expect(await matches.count()).toBe(2);
      expect(await matches.nth(0).isVisible()).toBe(false);
      const found = await findInFrames(page, {
        role: "button",
        name: "Continue",
        timeoutMs: 100,
      });
      expect(await found.isVisible()).toBe(true);
      expect(await matches.nth(1).evaluate((element) => element.id)).toBe(
        "visible",
      );
      expect(found).toBeDefined();
      expect(await (found as typeof matches).getAttribute("id")).toBe(
        "visible",
      );
    },
  );

  test("polls for newly added frames", async () => {
    const pending = findInFrames(page, {
      role: "button",
      name: "Later",
      timeoutMs: 2000,
    });
    await page.setContent('<iframe srcdoc="<button>Later</button>"></iframe>');
    expect(await (await pending).isVisible()).toBe(true);
  });

  test.each(["display:none", "visibility:hidden"])(
    "skips hidden ancestor iframe (%s)",
    async (style) => {
      await page.setContent(
        `<iframe style="${style}"></iframe><iframe></iframe>`,
      );
      await page.frames()[1].setContent("<iframe></iframe>");
      await page
        .frames()[3]
        .setContent('<button id="hidden">Continue</button>');
      await page
        .frames()[2]
        .setContent('<button id="visible">Continue</button>');
      const frames = page.frames();
      const found = await findInFrames(
        { frames: () => [frames[0], frames[1], frames[3], frames[2]] },
        { role: "button", name: "Continue", timeoutMs: 1000 },
      );
      expect(
        await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
      ).toBe("visible");
    },
  );

  test("enforces deadline while scanning matches", async () => {
    await page.setContent(
      '<button aria-label="Continue" style="width:0;height:0;padding:0;border:0;overflow:hidden"></button>'.repeat(
        1000,
      ) + "<button>Continue</button>",
    );
    await expect(
      findInFrames(page, {
        role: "button",
        name: "Continue",
        timeoutMs: 20,
      }),
    ).rejects.toBeInstanceOf(ElementNotFoundError);
  });

  test("times out with only role and name in the error", async () => {
    await page.setContent("<p>private checkout text</p>");
    await expect(
      findInFrames(page, { role: "button", name: "Missing", timeoutMs: 20 }),
    ).rejects.toBeInstanceOf(ElementNotFoundError);
    await expect(
      findInFrames(page, { role: "button", name: /Missing/i, timeoutMs: 0 }),
    ).rejects.toThrow("button /Missing/i");
  });
});

describe("findInFrames probe deadlines", () => {
  test.each(["count", "isVisible", "frameElement", "ownerVisibility"])(
    "bounds a stalled %s probe",
    async (stage) => {
      const stalled = () => new Promise<never>(() => {});
      const frame = {
        parentFrame: () =>
          stage === "frameElement" || stage === "ownerVisibility"
            ? frame
            : null,
        frameElement:
          stage === "frameElement"
            ? stalled
            : async () => ({ isVisible: stalled }),
        getByRole: () => ({
          first() {
            return this;
          },
          nth() {
            return this;
          },
          count: stage === "count" ? stalled : async () => 1,
          isVisible: stage === "isVisible" ? stalled : async () => true,
        }),
      };
      await expect(
        findInFrames(
          { frames: () => [frame] },
          {
            role: "button",
            name: "Stalled",
            timeoutMs: 20,
          },
        ),
      ).rejects.toBeInstanceOf(ElementNotFoundError);
    },
  );
});
