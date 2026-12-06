import { existsSync } from "node:fs";
import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { createServer } from "node:http";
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
  // A cold Chrome launch on CI runners can take longer than Jest's 5 s default.
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath, headless: true });
  }, 60_000);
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
          import * as frames from "./src/frames.ts";
          const findInFrames = frames.findInFrames ?? frames.default.findInFrames;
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
        timeoutMs: 1500,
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

  test("hit-tests fractional candidate centre inside its frame without rounding or events", async () => {
    await page.setContent(
      '<iframe style="position:absolute;left:400px;top:200px;width:300px;height:150px;border:0"></iframe>',
    );
    const child = page.frames()[1];
    await child.setContent(
      '<button id="blocked" style="position:absolute;left:20px;top:20px;width:101px;height:40px;padding:0;border:0">Continue</button><div id="cover" style="position:absolute;left:70.4px;top:34px;width:0.25px;height:12px;background:white;z-index:999"></div><button id="usable" style="position:absolute;left:170px;top:20px;width:100px;height:40px;padding:0;border:0">Continue</button>',
    );
    expect(await child.evaluate("document.elementFromPoint(70.5,40).id")).toBe(
      "cover",
    );
    expect(await child.evaluate("document.elementFromPoint(71,40).id")).toBe(
      "blocked",
    );
    for (const frame of page.frames()) {
      await frame.evaluate(`{
        window.events = [];
        for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
          document.addEventListener(type, () => window.events.push(type), true);
        }
      }`);
    }
    const covered = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1500,
    });
    expect(
      await (covered as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("usable");
    await child.locator("#cover").evaluate((element) => element.remove());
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
  });

  test("uses native centre through CSS zoom without events or scrolling", async () => {
    await page.setContent(
      '<iframe id="bad" style="position:absolute;left:400px;top:200px;width:300px;height:150px;border:0;zoom:1.25"></iframe><iframe style="position:absolute;left:0;top:0;width:180px;height:100px;border:0"></iframe><div id="cover" style="position:absolute;left:581.5px;top:294px;width:12px;height:12px;background:white;z-index:999"></div>',
    );
    await page
      .frames()[1]
      .setContent(
        '<button id="blocked" style="position:absolute;left:20px;top:20px;width:100px;height:40px;padding:0;border:0">Continue</button>',
      );
    await page.frames()[2].setContent('<button id="usable">Continue</button>');
    expect(await page.evaluate("document.elementFromPoint(587.5,300).id")).toBe(
      "cover",
    );
    await page.evaluate(`{
      window.points = [];
      const hit = document.elementFromPoint.bind(document);
      document.elementFromPoint = (x, y) => {
        window.points.push({x, y});
        return hit(x, y);
      };
    }`);
    for (const frame of page.frames()) {
      await frame.evaluate(`{
        window.events = [];
        for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
          document.addEventListener(type, () => window.events.push(type), true);
        }
      }`);
    }
    const covered = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1500,
    });
    expect(
      await (covered as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("usable");
    const firstOwnerProbe = await page.evaluate<{ x: number; y: number }>(
      "window.points[0]",
    );
    expect(firstOwnerProbe.x).toBeCloseTo(587.5, 1);
    expect(firstOwnerProbe.y).toBeCloseTo(300, 1);
    await page.locator("#cover").evaluate((element) => element.remove());
    expect(await page.evaluate("document.elementFromPoint(587.5,300).id")).toBe(
      "bad",
    );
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
  });

  test("uses Chrome's SVG viewBox centre through every frame without events", async () => {
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.setContent(
      '<svg style="position:absolute;left:400px;top:200px" width="600" height="400" viewBox="0 0 300 200"><foreignObject width="300" height="200"><iframe id="bad" style="width:250px;height:150px;border:0"></iframe></foreignObject></svg><iframe id="good" style="position:absolute;left:0;top:0;width:180px;height:100px;border:0"></iframe>',
    );
    await page
      .frames()[1]
      .setContent(
        '<button id="blocked" style="position:absolute;left:20px;top:20px;width:100px;height:40px;padding:0;border:0">Continue</button>',
      );
    await page.frames()[2].setContent('<button id="usable">Continue</button>');
    const cdp = await page.context().newCDPSession(page);
    try {
      const { result } = await cdp.send("Runtime.evaluate", {
        expression:
          'document.querySelector("#bad").contentDocument.querySelector("#blocked")',
      });
      const { model } = await cdp.send("DOM.getBoxModel", {
        objectId: result.objectId!,
      });
      await cdp.send("Runtime.releaseObject", { objectId: result.objectId! });
      const quad = model.border;
      const centre = {
        x: (quad[0] + quad[2] + quad[4] + quad[6]) / 4,
        y: (quad[1] + quad[3] + quad[5] + quad[7]) / 4,
      };
      expect(centre).toEqual({ x: 540, y: 280 });
      await page.evaluate(`{
        document.body.insertAdjacentHTML("beforeend", '<div id="cover" style="position:absolute;left:534px;top:274px;width:12px;height:12px;background:white;z-index:999"></div>');
        window.points = [];
        const hit = document.elementFromPoint.bind(document);
        document.elementFromPoint = (x, y) => {
          window.points.push({x, y});
          return hit(x, y);
        };
      }`);
      for (const frame of page.frames()) {
        await frame.evaluate(`{
          window.events = [];
          for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
            document.addEventListener(type, () => window.events.push(type), true);
          }
        }`);
      }
      const covered = await findInFrames(page, {
        role: "button",
        name: "Continue",
        timeoutMs: 1500,
      });
      expect(
        await (covered as ReturnType<Page["getByRole"]>).getAttribute("id"),
      ).toBe("usable");
      expect(await page.evaluate("window.points[0]")).toEqual(centre);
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
  });

  test.each([
    [
      "disabled input",
      '<input disabled style="width:100%;height:100%;box-sizing:border-box">',
    ],
    [
      "disabled button",
      '<button disabled style="width:100%;height:100%">Child</button>',
    ],
    ["iframe", '<iframe style="width:100%;height:100%;border:0"></iframe>'],
    [
      "object",
      '<object style="display:block;width:100%;height:100%"></object>',
    ],
    [
      "embed",
      '<embed src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22200%22%20height=%2260%22%3E%3Crect%20width=%22200%22%20height=%2260%22%20fill=%22gray%22/%3E%3C/svg%3E" type="image/svg+xml" style="display:block;width:100%;height:100%">',
    ],
    [
      "enabled input",
      '<input style="width:100%;height:100%;box-sizing:border-box">',
    ],
    [
      "link",
      '<a href="#child" style="display:block;width:100%;height:100%">Child</a>',
    ],
    [
      "label control",
      '<label for="child" style="display:block;width:100%;height:100%">Child</label>',
    ],
    ["ARIA widget", '<div role="slider" style="width:100%;height:100%"></div>'],
    [
      "SVG xlink link",
      '<svg width="200" height="60" style="display:block"><a xlink:href="#child"><rect width="200" height="60" fill="gray"></rect></a></svg>',
    ],
    [
      "area link",
      '<img usemap="#m" width="200" height="60" style="display:block" src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22200%22%20height=%2260%22%3E%3Crect%20width=%22200%22%20height=%2260%22%20fill=%22gray%22/%3E%3C/svg%3E"><map name="m"><area shape="rect" coords="0,0,200,60" href="#child"></map>',
    ],
    [
      "video controls",
      '<video controls style="display:block;width:100%;height:100%"></video>',
    ],
    [
      "audio controls",
      '<audio controls style="display:block;width:100%;height:100%"></audio>',
    ],
    [
      "details summary",
      '<details open style="width:100%;height:100%"><summary style="display:block;width:100%;height:100%">Child</summary></details>',
    ],
    [
      "contenteditable",
      '<div contenteditable="true" style="width:100%;height:100%"></div>',
    ],
  ])(
    "rejects centre hit delivered to descendant %s without events",
    async (label, markup) => {
      const tag = label === "disabled input" ? "button" : "div";
      await page.setContent(
        `<${tag} id="blocked" role="button" aria-label="Continue" style="width:200px;height:60px;padding:0;border:0">${markup}</${tag}><input id="child" hidden><button id="usable">Continue</button>`,
      );
      if (label === "embed") {
        expect(
          await page.locator("#blocked").evaluate((element) => {
            const box = element.getBoundingClientRect();
            return element.ownerDocument.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2,
            )?.tagName;
          }),
        ).toBe("EMBED");
      }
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
      for (const frame of page.frames()) {
        expect(await frame.evaluate("window.events")).toEqual([]);
        expect(await frame.evaluate("scrollX + scrollY")).toBe(0);
      }
    },
  );

  test.each([
    [
      "iframe",
      '<iframe id="blocked" role="button" aria-label="Continue" style="width:200px;height:60px;border:0" srcdoc="<button>Child</button>"></iframe>',
    ],
    [
      "object",
      '<object id="blocked" role="button" aria-label="Continue" style="display:block;width:200px;height:60px" type="text/html" data="about:blank"></object>',
    ],
    [
      "embed",
      '<embed id="blocked" role="button" aria-label="Continue" src="data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22%20width=%22200%22%20height=%2260%22%3E%3Crect%20width=%22200%22%20height=%2260%22%20fill=%22gray%22/%3E%3C/svg%3E" type="image/svg+xml" style="display:block;width:200px;height:60px">',
    ],
    [
      "video",
      '<video id="blocked" controls role="button" aria-label="Continue" style="display:block;width:200px;height:60px"></video>',
    ],
    [
      "audio",
      '<audio id="blocked" controls role="button" aria-label="Continue" style="display:block;width:200px;height:60px"></audio>',
    ],
  ])(
    "rejects matching embedded candidate %s without events or scrolling",
    async (tag, markup) => {
      await page.setContent(`${markup}<button id="usable">Continue</button>`);
      expect(await page.getByRole("button", { name: "Continue" }).count()).toBe(
        2,
      );
      expect(
        await page.locator("#blocked").evaluate((element) => {
          const box = element.getBoundingClientRect();
          return element.ownerDocument.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          )?.tagName;
        }),
      ).toBe(tag.toUpperCase());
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
      for (const frame of page.frames()) {
        expect(await frame.evaluate("window.events")).toEqual([]);
        expect(await frame.evaluate("[scrollX, scrollY]")).toEqual([0, 0]);
      }
    },
  );

  test("returns outer button when decorative descendant stops propagation", async () => {
    await page.setContent(
      '<button id="blocked" aria-label="Continue" style="width:200px;height:60px;padding:0;border:0"><span id="decorative" style="display:block;width:100%;height:100%">Continue</span></button><button id="usable">Continue</button>',
    );
    await page.evaluate(`{
      window.events = [];
      window.candidateClicks = [];
      window.descendantClicks = [];
      document.getElementById("decorative").addEventListener("click", event => {
        window.descendantClicks.push(event.target.id);
        event.stopPropagation();
      });
      document.getElementById("blocked").addEventListener("click", () => window.candidateClicks.push("blocked"));
      for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
        document.addEventListener(type, () => window.events.push(type), true);
      }
    }`);
    const found = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1500,
    });
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("blocked");
    expect(await page.evaluate("window.events")).toEqual([]);
    expect(await page.evaluate("[scrollX, scrollY]")).toEqual([0, 0]);
    const box = await page.locator("#blocked").boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
    expect(await page.evaluate("window.descendantClicks")).toEqual([
      "decorative",
    ]);
    expect(await page.evaluate("window.candidateClicks")).toEqual([]);
  });

  test("accepts decorative descendant hit delivered to candidate without events", async () => {
    await page.setContent(
      '<button id="usable" style="width:200px;height:60px;padding:0;border:0"><span style="display:block;width:100%;height:100%"><span>Continue</span></span></button>',
    );
    await page.evaluate(`{
      window.events = [];
      for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
        document.addEventListener(type, () => window.events.push(type), true);
      }
    }`);
    const found = await findInFrames(page, {
      role: "button",
      name: "Continue",
      timeoutMs: 1500,
    });
    expect(
      await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
    ).toBe("usable");
    expect(await page.evaluate("window.events")).toEqual([]);
    expect(await page.evaluate("scrollX + scrollY")).toBe(0);
  });

  test.each([
    "untransformed",
    "scale and rotation",
    "SVG viewport",
    "perspective",
    "fractional owner",
    "zoom",
  ])(
    "checks covered and uncovered OOPIF centres in each CDP session without events (%s)",
    async (geometry) => {
      const ownerStyle = `${geometry === "fractional owner" ? "width:299.5px;height:149.5px" : "width:300px;height:150px"};border:0;transform-origin:0 0;${geometry === "zoom" ? "zoom:1.25" : ""}`;
      const ownerMarkup =
        geometry === "SVG viewport"
          ? `<svg style="position:absolute;left:400px;top:200px" width="600" height="300" viewBox="0 0 300 150"><foreignObject width="300" height="150"><iframe id="owner" style="${ownerStyle}"></iframe></foreignObject></svg>`
          : `<iframe id="owner" style="position:absolute;left:400px;top:200px;${ownerStyle};${geometry === "scale and rotation" ? "transform:rotate(19deg) scale(0.8,1.1)" : geometry === "perspective" ? "transform:perspective(450px) rotateY(35deg) rotateX(20deg)" : ""}"></iframe>`;
      const server = createServer((request, response) => {
        response.setHeader("Content-Type", "text/html");
        response.end(
          request.url === "/child"
            ? `<button id="cross-origin" style="position:absolute;left:${geometry === "untransformed" ? 20 : 100}px;top:${geometry === "untransformed" ? 20 : 55}px;width:100px;height:40px;padding:0;border:0">Continue</button>`
            : ownerMarkup +
                (geometry === "fractional owner"
                  ? ownerMarkup.replace('id="owner"', 'id="oracle"')
                  : ""),
        );
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing fixture port");
      const isolated = await chromium.launch({
        executablePath,
        headless: true,
        args: ["--site-per-process"],
      });
      try {
        const fixture = await isolated.newPage({
          viewport: { width: 1200, height: 900 },
        });
        await fixture.goto(`http://127.0.0.1:${address.port}/`);
        const navigated = fixture.waitForEvent("framenavigated", {
          predicate: (frame) => frame.url().endsWith("/child"),
        });
        await fixture
          .locator("#owner")
          .evaluate(
            (element, url) => element.setAttribute("src", url),
            `http://localhost:${address.port}/child`,
          );
        const child = await navigated;
        await child.locator("#cross-origin").waitFor();
        const session = await fixture.context().newCDPSession(child);
        try {
          const { targetInfo } = await session.send("Target.getTargetInfo");
          expect(targetInfo.type).toBe("iframe");
        } finally {
          await session.detach();
        }
        let centre = { x: 470, y: 240 };
        if (geometry === "fractional owner") {
          const oracleOwner = await fixture.locator("#oracle").elementHandle();
          const oracleFrame = await oracleOwner!.contentFrame();
          await oracleFrame!.setContent(
            '<button id="cross-origin" style="position:absolute;left:100px;top:55px;width:100px;height:40px;padding:0;border:0">Continue</button>',
          );
          const parentSession = await fixture.context().newCDPSession(fixture);
          try {
            const { result } = await parentSession.send("Runtime.evaluate", {
              expression:
                'document.querySelector("#oracle").contentDocument.querySelector("#cross-origin")',
            });
            const { model } = await parentSession.send("DOM.getBoxModel", {
              objectId: result.objectId!,
            });
            await parentSession.send("Runtime.releaseObject", {
              objectId: result.objectId!,
            });
            const q = model.border;
            centre = {
              x: (q[0] + q[2] + q[4] + q[6]) / 4,
              y: (q[1] + q[3] + q[5] + q[7]) / 4,
            };
          } finally {
            await parentSession.detach();
          }
          await fixture
            .locator("#oracle")
            .evaluate((element) => element.remove());
        } else if (geometry === "zoom") {
          centre = await fixture.locator("#owner").evaluate((element) => {
            const bounds = element.getBoundingClientRect();
            return {
              x: bounds.left + bounds.width / 2,
              y: bounds.top + bounds.height / 2,
            };
          });
        } else if (geometry !== "untransformed") {
          const parentSession = await fixture.context().newCDPSession(fixture);
          try {
            const { result } = await parentSession.send("Runtime.evaluate", {
              expression: 'document.querySelector("#owner")',
            });
            const { model } = await parentSession.send("DOM.getBoxModel", {
              objectId: result.objectId!,
            });
            await parentSession.send("Runtime.releaseObject", {
              objectId: result.objectId!,
            });
            const q = model.content;
            const diagonalX = q[4] - q[0];
            const diagonalY = q[5] - q[1];
            const otherX = q[6] - q[2];
            const otherY = q[7] - q[3];
            const fraction =
              ((q[2] - q[0]) * otherY - (q[3] - q[1]) * otherX) /
              (diagonalX * otherY - diagonalY * otherX);
            centre = {
              x: q[0] + fraction * diagonalX,
              y: q[1] + fraction * diagonalY,
            };
          } finally {
            await parentSession.detach();
          }
        }
        await fixture.evaluate(`{
        document.body.insertAdjacentHTML("beforeend", '<div id="cover" style="position:absolute;left:${centre.x - 6}px;top:${centre.y - 6}px;width:12px;height:12px;background:white;z-index:999"></div>');
        window.points = [];
        const hit = document.elementFromPoint.bind(document);
        document.elementFromPoint = (x, y) => {
          window.points.push({x, y});
          return hit(x, y);
        };
      }`);
        for (const frame of fixture.frames()) {
          await frame.evaluate(`{
          window.events = [];
          for (const type of ["click", "mousedown", "pointerdown", "mousemove", "pointermove", "scroll", "focus"]) {
            document.addEventListener(type, () => window.events.push(type), true);
          }
        }`);
        }
        await expect(
          findInFrames(fixture, {
            role: "button",
            name: "Continue",
            timeoutMs: 250,
          }),
        ).rejects.toBeInstanceOf(ElementNotFoundError);
        const firstOwnerProbe = await fixture.evaluate<{
          x: number;
          y: number;
        }>("window.points[0]");
        expect(firstOwnerProbe.x).toBeCloseTo(centre.x, 1);
        expect(firstOwnerProbe.y).toBeCloseTo(centre.y, 1);
        await fixture.locator("#cover").evaluate((element) => element.remove());
        const found = await findInFrames(fixture, {
          role: "button",
          name: "Continue",
          timeoutMs: 1500,
        });
        expect(
          await (found as ReturnType<Page["getByRole"]>).getAttribute("id"),
        ).toBe("cross-origin");
        for (const frame of fixture.frames()) {
          expect(await frame.evaluate("window.events")).toEqual([]);
          expect(await frame.evaluate("scrollX + scrollY")).toBe(0);
        }
      } finally {
        await isolated.close();
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve())),
        );
      }
    },
    20_000,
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
  function fixture(stage?: string) {
    let entered = false;
    const stalled = () => {
      entered = true;
      return new Promise<never>(() => {});
    };
    const session = {
      async send(method: string, params?: { functionDeclaration?: string }) {
        if (
          stage === method ||
          (stage === "nativeHitTest" &&
            params?.functionDeclaration?.includes("elementFromPoint"))
        )
          return stalled();
        if (stage === "unsupportedCDP") {
          entered = true;
          throw new Error("Protocol method DOM.getDocument wasn't found");
        }
        switch (method) {
          case "DOM.getDocument":
            return { root: { backendNodeId: 1 } };
          case "DOM.resolveNode":
            return { object: { objectId: "document" } };
          case "Runtime.callFunctionOn":
            if (params?.functionDeclaration?.includes("devicePixelRatio"))
              return { result: { value: 1 } };
            if (params?.functionDeclaration?.includes("ResizeObserver"))
              return { result: { value: [300, 150] } };
            return params?.functionDeclaration?.includes(
              "for (const step of path)",
            )
              ? { result: { objectId: "candidate" } }
              : params?.functionDeclaration?.includes("elementFromPoint")
                ? { result: { objectId: "hit" } }
                : { result: { value: true } };
          case "DOM.describeNode":
            return { node: { backendNodeId: 2 } };
          case "DOM.getBoxModel":
            return {
              model: {
                border: [0, 0, 10, 0, 10, 10, 0, 10],
                content: [0, 0, 10, 0, 10, 10, 0, 10],
              },
            };
          default:
            throw new Error(`Unexpected CDP command ${method}`);
        }
      },
      detach: async () => undefined,
    };
    const context =
      stage === "missingCDP"
        ? {}
        : {
            newCDPSession:
              stage === "newCDPSession" ? stalled : async () => session,
          };
    const owner = {
      isVisible: stage === "ownerVisibility" ? stalled : async () => true,
      evaluate: stage === "ownerHitTest" ? stalled : async () => [],
    };
    const locator = {
      first() {
        return this;
      },
      nth() {
        return this;
      },
      evaluate: stage === "candidateHitTest" ? stalled : async () => [],
      count: stage === "count" ? stalled : async () => 1,
      isVisible: stage === "isVisible" ? stalled : async () => true,
    };
    const root: FrameLike = {
      parentFrame: () => null,
      page: () => ({ context: () => context }),
      frameElement: async () => owner,
      getByRole: () => {
        throw new Error("Root is not enumerated");
      },
    };
    const frame: FrameLike = {
      parentFrame: () =>
        ["frameElement", "ownerVisibility", "ownerHitTest"].includes(
          stage ?? "",
        )
          ? root
          : null,
      page: () => ({ context: () => context }),
      frameElement: stage === "frameElement" ? stalled : async () => owner,
      getByRole: () => locator,
    };
    return { page: { frames: () => [frame] }, locator, entered: () => entered };
  }

  test("returns candidate when CDP confirms centre delivery", async () => {
    const ready = fixture();
    expect(
      await findInFrames(ready.page, {
        role: "button",
        name: "Ready",
        timeoutMs: 100,
      }),
    ).toBe(ready.locator);
  });

  test.each([
    "count",
    "isVisible",
    "frameElement",
    "ownerVisibility",
    "candidateHitTest",
    "ownerHitTest",
    "newCDPSession",
    "DOM.getDocument",
    "DOM.getBoxModel",
    "nativeHitTest",
  ])("bounds a stalled %s probe", async (stage) => {
    const pending = fixture(stage);
    await expect(
      findInFrames(pending.page, {
        role: "button",
        name: "Stalled",
        timeoutMs: 20,
      }),
    ).rejects.toBeInstanceOf(ElementNotFoundError);
    expect(pending.entered()).toBe(true);
  });

  test.each(["missingCDP", "unsupportedCDP"])(
    "fails closed for %s",
    async (stage) => {
      const unavailable = fixture(stage);
      await expect(
        findInFrames(unavailable.page, {
          role: "button",
          name: "Unavailable",
          timeoutMs: 20,
        }),
      ).rejects.toBeInstanceOf(ElementNotFoundError);
      if (stage === "unsupportedCDP") expect(unavailable.entered()).toBe(true);
    },
  );
});
