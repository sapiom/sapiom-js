import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium, type Browser, type Page } from "playwright";
import { ElementNotFoundError, findInFrames, type FrameLike } from "./index";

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

  test("finds buttons, radios and iframe controls from source under tsx", async () => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        "--input-type=module",
        "--eval",
        `
          import assert from "node:assert/strict";
          import { chromium } from "playwright";
          import { findInFrames } from "./src/index.ts";
          const browser = await chromium.launch({
            executablePath: process.env.SERIALIZATION_CHROME_PATH,
            headless: true,
          });
          try {
            const page = await browser.newPage();
            await page.setContent('<button id="button">Continue</button>' +
              '<label><input id="radio" type="radio"> Pay in euros</label>' +
              '<iframe style="padding:12px;transform:rotate(10deg)"></iframe>');
            await page.frames()[1].setContent('<button id="iframe">In frame</button>');
            const ids = [];
            for (const [role, name] of [
              ["button", "Continue"], ["radio", "Pay in euros"], ["button", "In frame"],
            ]) {
              const found = await findInFrames(page, { role, name, timeoutMs: 1500 });
              ids.push(await found.getAttribute("id"));
            }
            assert.deepEqual(ids, ["button", "radio", "iframe"]);
            console.log(JSON.stringify(ids));
          } finally {
            await browser.close();
          }
        `,
      ],
      {
        cwd: resolve(__dirname, ".."),
        env: { ...process.env, SERIALIZATION_CHROME_PATH: executablePath },
        timeout: 15_000,
      },
    );
    expect(JSON.parse(stdout)).toEqual(["button", "radio", "iframe"]);
  }, 20_000);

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

  test.each([
    "pointer-events:none",
    "clip-path:inset(100%)",
    "position:absolute;clip:rect(0,0,0,0)",
  ])("skips ancestor excluded from centre hit test (%s)", async (style) => {
    await page.setContent(
      `<iframe style="${style}"></iframe><iframe></iframe>`,
    );
    await page.frames()[1].setContent("<iframe></iframe>");
    await page.frames()[3].setContent('<button id="blocked">Continue</button>');
    await page.frames()[2].setContent('<button id="usable">Continue</button>');
    const frames = page.frames();
    const found = await findInFrames(
      { frames: () => [frames[0], frames[1], frames[3], frames[2]] },
      { role: "button", name: "Continue", timeoutMs: 1000 },
    );
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("usable");
  });

  test.each(["candidate", "inner owner", "outer owner"])(
    "skips covered %s without dispatching events",
    async (covered) => {
      await page.setContent(
        '<iframe style="border:6px solid;transform:scale(0.9);transform-origin:top left"></iframe>',
      );
      const outer = page.frames()[1];
      await outer.setContent('<iframe style="border:4px solid"></iframe>');
      const inner = page.frames()[2];
      await inner.setContent(
        '<button id="blocked"><span>Continue</span></button>',
      );
      const coveredFrame =
        covered === "candidate"
          ? inner
          : covered === "inner owner"
            ? outer
            : page.mainFrame();
      await coveredFrame.evaluate(
        `document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:white;z-index:999"></div>')`,
      );
      const fallback = await browser.newPage();
      try {
        await fallback.setContent('<button id="usable">Continue</button>');
        const frames = [...page.frames(), fallback.mainFrame()];
        for (const frame of frames) {
          await frame.evaluate(`{
            window.events = [];
            for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
              document.addEventListener(type, () => window.events.push(type), true);
            }
          }`);
        }
        const found = await findInFrames(
          { frames: () => frames },
          { role: "button", name: "Continue", timeoutMs: 1000 },
        );
        expect(
          await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
        ).toBe("usable");
        expect(
          await (found as ReturnType<Page["getByRole"]>).evaluate(
            (element) => element.ownerDocument.URL,
          ),
        ).toBe("about:blank");
        for (const frame of frames) {
          expect(await frame.evaluate("window.events")).toEqual([]);
        }
      } finally {
        await fallback.close();
      }
    },
  );

  test("skips pointer-blocked and clipped candidates in DOM order", async () => {
    await page.setContent(
      '<button style="pointer-events:none">Continue</button><button style="clip-path:inset(100%)">Continue</button><button id="usable"><span>Continue</span></button>',
    );
    const found = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1000,
    });
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("usable");
  });

  test.each([1, 0.8])(
    "hit-tests the mapped child point, not owner centre (scale=%s)",
    async (scale) => {
      const x = 40 + (10 + 70) * scale;
      const y = 40 + (10 + 40) * scale;
      await page.setContent(
        `<iframe style="position:absolute;left:40px;top:40px;width:300px;height:150px;border:10px solid;transform:scale(${scale});transform-origin:top left"></iframe><div style="position:absolute;left:${x - 8}px;top:${y - 8}px;width:16px;height:16px;background:white;z-index:999"></div><iframe style="position:absolute;left:400px;top:0"></iframe>`,
      );
      await page
        .frames()[1]
        .setContent(
          '<button id="blocked" style="position:absolute;left:20px;top:20px;width:100px;height:40px;padding:0;border:0">Continue</button>',
        );
      await page
        .frames()[2]
        .setContent('<button id="usable">Continue</button>');
      const found = await findInFrames(page, {
        role: "button",
        name: "Continue",
        timeoutMs: 1000,
      });
      expect(
        await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
      ).toBe("usable");
    },
  );

  test("maps centre through bordered and scaled iframe owners", async () => {
    await page.setContent(
      '<iframe style="border:10px solid;transform:scale(0.8);transform-origin:top left;margin:30px"></iframe>',
    );
    await page
      .frames()[1]
      .setContent(
        '<iframe style="border:6px solid;transform:scale(0.9);transform-origin:top left"></iframe>',
      );
    await page
      .frames()[2]
      .setContent('<button id="nested"><span>Continue</span></button>');
    const found = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1000,
    });
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("nested");
  });

  test.each([
    ["padding", "none", "padding:20px", ""],
    ["rotation", "rotate(30deg)", "", ""],
    ["reflection", "scale(-1,1)", "", ""],
    [
      "fractional border and padding",
      "rotate(-23deg) scale(-0.8,1.2)",
      "border:3.5px solid;padding:11.25px 19.5px;box-sizing:border-box;transform-origin:73% 21%",
      "",
    ],
    [
      "transformed wrapper",
      "rotate(-17deg)",
      "padding:7px 13px;border:5px solid",
      "transform:rotate(31deg) scale(-0.9,0.8);transform-origin:20px 30px",
    ],
    ["inline wrapper", "none", "", "display:inline;transform:rotate(30deg)"],
    [
      "contents wrapper",
      "none",
      "",
      "display:contents;transform:rotate(30deg)",
    ],
    [
      "individual transforms",
      "none",
      "rotate:25deg;scale:-1 0.8;padding:9px",
      "",
    ],
  ])(
    "maps %s centre to Chrome native quad without events",
    async (_label, transform, extraStyle, wrapperStyle) => {
      await page.setViewportSize({ width: 1200, height: 900 });
      await page.setContent(
        `<div style="position:absolute;left:600px;top:350px"><span style="display:block;${wrapperStyle}"><iframe id="bad" style="width:300px;height:150px;border:0;transform:${transform};transform-origin:0 0;${extraStyle}"></iframe></span></div><iframe id="good" style="position:absolute;left:0;top:0;width:180px;height:100px;border:0"></iframe>`,
      );
      await page
        .frames()[1]
        .setContent(
          '<button id="blocked" style="position:absolute;left:20px;top:20px;width:100px;height:40px;padding:0;border:0">Continue</button>',
        );
      await page
        .frames()[2]
        .setContent('<button id="usable">Continue</button>');
      await page.frames()[1].locator("button").boundingBox();
      const cdp = await page.context().newCDPSession(page);
      try {
        const { result } = await cdp.send("Runtime.evaluate", {
          expression:
            'document.querySelector("#bad").contentDocument.querySelector("#blocked")',
        });
        const { quads } = await cdp.send("DOM.getContentQuads", {
          objectId: result.objectId!,
        });
        await cdp.send("Runtime.releaseObject", { objectId: result.objectId! });
        const quad = quads[0];
        const x = (quad[0] + quad[2] + quad[4] + quad[6]) / 4;
        const y = (quad[1] + quad[3] + quad[5] + quad[7]) / 4;
        await page.evaluate(`{
          const cover = document.createElement("div");
          cover.id = "cover";
          cover.style.cssText = "position:absolute;left:${x - 10}px;top:${y - 10}px;width:20px;height:20px;background:white;z-index:999";
          document.body.append(cover);
          window.points = [];
          const hit = document.elementFromPoint.bind(document);
          document.elementFromPoint = (x, y) => {
            window.points.push({x, y});
            return hit(x, y);
          };
        }`);
        expect(
          await page.evaluate(`document.elementFromPoint(${x}, ${y}).id`),
        ).toBe("cover");
        await page.evaluate("window.points = []");
        for (const frame of page.frames()) {
          await frame.evaluate(`{
            window.events = [];
            for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
              document.addEventListener(type, () => window.events.push(type), true);
            }
          }`);
        }
        const found = await findInFrames(page, {
          role: "button",
          name: "Continue",
          timeoutMs: 1500,
        });
        expect(
          await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
        ).toBe("usable");
        const [point] =
          await page.evaluate<{ x: number; y: number }[]>("window.points");
        expect(point.x).toBeCloseTo(x, 1);
        expect(point.y).toBeCloseTo(y, 1);
        await page.locator("#cover").evaluate((element) => element.remove());
        const uncovered = await findInFrames(page, {
          role: "button",
          name: "Continue",
          timeoutMs: 1500,
        });
        expect(
          await (uncovered as ReturnType<Page["getByRole"]>).getAttribute("id"),
        ).toBe("blocked");
        for (const frame of page.frames()) {
          expect(await frame.evaluate("window.events")).toEqual([]);
          expect(await frame.evaluate("scrollX + scrollY")).toBe(0);
        }
      } finally {
        await cdp.detach();
      }
    },
  );

  test.each([
    ["native disabled", '<button disabled id="blocked">Continue</button>'],
    [
      "disabled fieldset",
      '<fieldset disabled><button id="blocked">Continue</button></fieldset>',
    ],
    [
      "second legend",
      '<fieldset disabled><legend>First</legend><legend><button id="blocked">Continue</button></legend></fieldset>',
    ],
    [
      "nested fieldset",
      '<fieldset disabled><fieldset><button id="blocked">Continue</button></fieldset></fieldset>',
    ],
    [
      "aria-disabled candidate",
      '<button aria-disabled="true" id="blocked">Continue</button>',
    ],
    [
      "aria-disabled ancestor",
      '<div aria-disabled="true"><button id="blocked">Continue</button></div>',
    ],
    [
      "aria-disabled inherited through false",
      '<div aria-disabled="true"><button aria-disabled="false" id="blocked">Continue</button></div>',
    ],
    [
      "aria-disabled shadow ancestor",
      '<div aria-disabled="true"><template shadowrootmode="open"><button id="blocked">Continue</button></template></div>',
    ],
  ])("skips %s without events", async (_label, markup) => {
    await page.setContent(`${markup}<button id="usable">Continue</button>`);
    await page.evaluate(`{
      window.events = [];
      for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
        document.addEventListener(type, () => window.events.push(type), true);
      }
    }`);
    const found = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1000,
    });
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("usable");
    expect(await page.evaluate("window.events")).toEqual([]);
    expect(await page.evaluate("scrollX + scrollY")).toBe(0);
  });

  test.each([
    [
      "first legend",
      '<fieldset disabled><legend><button id="enabled">Continue</button></legend><button>Continue</button></fieldset>',
    ],
    [
      "aria-disabled false",
      '<div aria-disabled="false"><button id="enabled">Continue</button></div>',
    ],
  ])("retains enabled %s in DOM order", async (_label, markup) => {
    await page.setContent(`${markup}<button id="usable">Continue</button>`);
    const found = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1000,
    });
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("enabled");
  });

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
  test.each([
    "count",
    "isVisible",
    "frameElement",
    "ownerVisibility",
    "candidateHitTest",
    "ownerHitTest",
  ])("bounds a stalled %s probe", async (stage) => {
    const stalled = () => new Promise<never>(() => {});
    const root: FrameLike = {
      parentFrame: () => null,
      frameElement: stalled,
      getByRole: () => {
        throw new Error("Root is not enumerated");
      },
    };
    const frame = {
      parentFrame: () =>
        stage === "frameElement" ||
        stage === "ownerVisibility" ||
        stage === "ownerHitTest"
          ? root
          : null,
      frameElement:
        stage === "frameElement"
          ? stalled
          : async () => ({
              isVisible:
                stage === "ownerVisibility" ? stalled : async () => true,
              evaluate: stalled,
            }),
      getByRole: () => ({
        first() {
          return this;
        },
        nth() {
          return this;
        },
        evaluate:
          stage === "candidateHitTest" ? stalled : async () => ({ x: 1, y: 1 }),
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
  });
});
