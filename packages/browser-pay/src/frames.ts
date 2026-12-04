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

interface HitMatrix {
  is2D: boolean;
  a: number;
  b: number;
  c: number;
  d: number;
  multiply(other: HitMatrix): HitMatrix;
  rotate(angle: number): HitMatrix;
  scale(x: number, y: number): HitMatrix;
  inverse(): HitMatrix;
  transformPoint(point: Point): Point;
}

interface HitDocument extends HitRoot {
  defaultView: {
    getComputedStyle(element: HitElement): Record<string, string>;
    DOMMatrix: new (transform?: string | number[]) => HitMatrix;
  } | null;
}

interface HitElement {
  getBoundingClientRect(): {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  getRootNode(): HitRoot;
  ownerDocument: HitDocument;
  namespaceURI: string | null;
  parentElement: HitElement | null;
  assignedSlot?: HitElement | null;
  matches(selector: string): boolean;
  getAttribute(name: string): string | null;
  getBoxQuads?(options: { box: "content" }): {
    p1: Point;
    p2: Point;
    p3: Point;
    p4: Point;
  }[];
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
  // Methods keep serialized page code free of keepNames bundler helpers.
  const dom = {
    parent(current: HitElement) {
      return (
        current.assignedSlot ??
        current.parentElement ??
        current.getRootNode().host ??
        null
      );
    },
    pixels(value: string) {
      return Number.parseFloat(value) || 0;
    },
  };
  if (element.matches(":disabled")) return null;
  for (
    let current: HitElement | null = element;
    current;
    current = dom.parent(current)
  ) {
    if (current.getAttribute("aria-disabled")?.toLowerCase() === "true")
      return null;
  }
  const box = element.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  let x = box.left + box.width / 2;
  let y = box.top + box.height / 2;
  if (child) {
    const view = element.ownerDocument.defaultView;
    if (!view) return null;
    const style = view.getComputedStyle(element);
    const left =
      dom.pixels(style.borderLeftWidth) + dom.pixels(style.paddingLeft);
    const top = dom.pixels(style.borderTopWidth) + dom.pixels(style.paddingTop);
    const horizontal =
      left +
      dom.pixels(style.paddingRight) +
      dom.pixels(style.borderRightWidth);
    const vertical =
      top +
      dom.pixels(style.paddingBottom) +
      dom.pixels(style.borderBottomWidth);
    const width =
      dom.pixels(style.width) -
      (style.boxSizing === "border-box" ? horizontal : 0);
    const height =
      dom.pixels(style.height) -
      (style.boxSizing === "border-box" ? vertical : 0);
    if (width <= 0 || height <= 0) return null;
    const quad = element.getBoxQuads?.({ box: "content" })[0];
    let mapped: Point;
    if (quad) {
      if (
        Math.abs(quad.p3.x - quad.p2.x - quad.p4.x + quad.p1.x) > 0.01 ||
        Math.abs(quad.p3.y - quad.p2.y - quad.p4.y + quad.p1.y) > 0.01
      )
        return null;
      mapped = new view.DOMMatrix([
        (quad.p2.x - quad.p1.x) / width,
        (quad.p2.y - quad.p1.y) / width,
        (quad.p4.x - quad.p1.x) / height,
        (quad.p4.y - quad.p1.y) / height,
        quad.p1.x,
        quad.p1.y,
      ]).transformPoint(child);
    } else {
      let matrix = new view.DOMMatrix();
      for (
        let current: HitElement | null = element;
        current;
        current = dom.parent(current)
      ) {
        const computed = view.getComputedStyle(current);
        let transform = new view.DOMMatrix();
        // Non-replaced inline ancestors expose transforms that layout ignores.
        const transformable =
          current === element ||
          computed.display !== "inline" ||
          current.namespaceURI !== "http://www.w3.org/1999/xhtml";
        if (transformable) {
          if (computed.perspective !== "none") return null;
          if (computed.rotate !== "none") {
            const rotation = computed.rotate.split(/\s+/);
            if (rotation.length > 1 && rotation.slice(0, -1).join(" ") !== "z")
              return null;
            const angle = rotation[rotation.length - 1];
            const degrees =
              dom.pixels(angle) *
              (angle.endsWith("grad")
                ? 0.9
                : angle.endsWith("rad")
                  ? 180 / Math.PI
                  : angle.endsWith("turn")
                    ? 360
                    : 1);
            transform = transform.rotate(degrees);
          }
          if (computed.scale !== "none") {
            const scales = computed.scale.split(/\s+/).map(Number);
            if (scales.length > 2) return null;
            transform = transform.scale(scales[0], scales[1] ?? scales[0]);
          }
          transform = transform.multiply(
            new view.DOMMatrix(computed.transform),
          );
          if (!transform.is2D) return null;
        }
        const zoom = Number.parseFloat(computed.zoom);
        if (Number.isFinite(zoom))
          transform = new view.DOMMatrix()
            .scale(zoom, zoom)
            .multiply(transform);
        matrix = transform.multiply(matrix);
      }
      const inverse = matrix.inverse();
      if (![inverse.a, inverse.b, inverse.c, inverse.d].every(Number.isFinite))
        return null;
      const corners = [
        { x: 0, y: 0 },
        { x: width + horizontal, y: 0 },
        { x: 0, y: height + vertical },
        { x: width + horizontal, y: height + vertical },
      ].map((point) => matrix.transformPoint(point));
      // Native bounds account for layout, scroll, and transform-origin translation.
      mapped = matrix.transformPoint({ x: left + child.x, y: top + child.y });
      mapped.x += box.left - Math.min(...corners.map((point) => point.x));
      mapped.y += box.top - Math.min(...corners.map((point) => point.y));
    }
    x = mapped.x;
    y = mapped.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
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
