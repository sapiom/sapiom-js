/** The part of a Playwright Page the helper uses. */
export interface FramedPage {
  frames(): FrameLike[];
}

export interface FrameLike {
  parentFrame(): FrameLike | null;
  frameElement(): Promise<ElementLike>;
  getByRole(
    role: string,
    options: { name: string | RegExp; exact?: boolean },
  ): LocatorLike;
}

interface Point {
  x: number;
  y: number;
}

interface HitRoot {
  host?: HitElement;
  elementFromPoint(x: number, y: number): HitElement | null;
}

interface HitElement {
  getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  getRootNode(): HitRoot;
  ownerDocument: HitRoot;
  clientLeft: number;
  clientTop: number;
  offsetWidth?: number;
  offsetHeight?: number;
  contains(element: HitElement): boolean;
}

interface ElementLike {
  isVisible(): Promise<boolean>;
  evaluate(
    read: (element: unknown, point: Point | null) => Point | null,
    point: Point | null,
  ): Promise<Point | null>;
}

export interface LocatorLike extends ElementLike {
  first(): LocatorLike;
  nth(index: number): LocatorLike;
  count(): Promise<number>;
}

function hitPoint(node: unknown, child: Point | null): Point | null {
  const element = node as HitElement;
  const box = element.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  let x = box.left + box.width / 2;
  let y = box.top + box.height / 2;
  if (child) {
    if (!element.offsetWidth || !element.offsetHeight) return null;
    x =
      box.left +
      ((element.clientLeft + child.x) * box.width) / element.offsetWidth;
    y =
      box.top +
      ((element.clientTop + child.y) * box.height) / element.offsetHeight;
  }
  let target = element;
  let root = target.getRootNode();
  while (root.host) {
    const hit = root.elementFromPoint(x, y);
    if (!hit || !target.contains(hit)) return null;
    target = root.host;
    root = target.getRootNode();
  }
  const hit = element.ownerDocument.elementFromPoint(x, y);
  return hit && target.contains(hit) ? { x, y } : null;
}

export class ElementNotFoundError extends Error {
  constructor(role: string, name: string | RegExp) {
    super(`${role} ${String(name)}`);
    this.name = "ElementNotFoundError";
  }
}

export async function findInFrames(
  page: FramedPage,
  query: { role: string; name: string | RegExp; timeoutMs?: number },
): Promise<LocatorLike> {
  const deadline = performance.now() + (query.timeoutMs ?? 10_000);
  const timeout = () => new ElementNotFoundError(query.role, query.name);
  async function probe<T>(read: () => Promise<T>): Promise<T> {
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw timeout();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        read(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(timeout()), remaining);
        }),
      ]);
      if (performance.now() >= deadline) throw timeout();
      return result;
    } finally {
      clearTimeout(timer);
    }
  }
  do {
    for (const frame of page.frames()) {
      try {
        const matches = frame.getByRole(query.role, { name: query.name });
        const count = await probe(() => matches.count());
        for (let index = 0; index < count; index++) {
          const locator = matches.nth(index);
          if (!(await probe(() => locator.isVisible()))) continue;
          const owners: ElementLike[] = [];
          let visible = true;
          let ancestor = frame;
          while (visible && ancestor.parentFrame()) {
            const owner = await probe(() => ancestor.frameElement());
            visible = await probe(() => owner.isVisible());
            owners.push(owner);
            ancestor = ancestor.parentFrame()!;
          }
          if (!visible) continue;
          let point = await probe(() => locator.evaluate(hitPoint, null));
          for (const owner of owners) {
            if (!point) break;
            const child = point;
            point = await probe(() => owner.evaluate(hitPoint, child));
          }
          if (point && performance.now() < deadline) return locator;
        }
      } catch (error) {
        // A frame may disappear between enumeration and the visibility check.
        if (
          !(error instanceof Error) ||
          !/detach|closed|destroyed/i.test(error.message)
        ) {
          throw error;
        }
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) break;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(200, remaining)),
    );
  } while (performance.now() < deadline);
  throw timeout();
}
