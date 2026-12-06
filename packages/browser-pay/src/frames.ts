/** The part of a Playwright Page the helper uses. */
export interface FramedPage {
  frames(): FrameLike[];
}

interface CDPSessionLike {
  send(method: string, params?: object): Promise<unknown>;
  detach(): Promise<void>;
}

export interface FrameLike {
  parentFrame(): FrameLike | null;
  frameElement(): Promise<ElementLike>;
  page?(): {
    context(): unknown;
  };
  getByRole(
    role: string,
    options: { name: string | RegExp; exact?: boolean },
  ): LocatorLike;
}

interface ElementLike {
  isVisible(): Promise<boolean>;
  evaluate(
    read: (element: unknown) => NodePath | null,
  ): Promise<NodePath | null>;
}

export interface LocatorLike extends ElementLike {
  first(): LocatorLike;
  nth(index: number): LocatorLike;
  count(): Promise<number>;
}

interface Point {
  x: number;
  y: number;
}

interface NativeFrame {
  session: CDPSessionLike;
  documentId: string;
  sessionDpr: number;
  scale: number;
  owner?: {
    node: NativeNode;
    width: number;
    height: number;
  };
}

interface NativeNode {
  frame: NativeFrame;
  objectId: string;
}

interface RemoteResult {
  result: { objectId?: string; value?: unknown };
  exceptionDetails?: unknown;
}

type NodePath = (number | "shadow")[];

interface PathNode {
  nodeType: number;
  childNodes: ArrayLike<PathNode>;
  parentNode: PathNode | null;
  parentElement: PathNode | null;
  assignedSlot?: PathNode | null;
  host?: PathNode;
  getRootNode(): PathNode;
  matches(selector: string): boolean;
  getAttribute(name: string): string | null;
}

// No nested function bindings in this Playwright-serialized program.
function nodePath(value: unknown): NodePath | null {
  const element = value as PathNode;
  if (element.matches(":disabled")) return null;
  for (
    let current: PathNode | undefined | null = element;
    current;
    current =
      current.assignedSlot ||
      current.parentElement ||
      current.getRootNode().host
  ) {
    if (current.getAttribute("aria-disabled")?.toLowerCase() === "true")
      return null;
  }
  const path: NodePath = [];
  for (let current = element; current.nodeType !== 9; ) {
    if (current.parentNode) {
      const parent = current.parentNode;
      path.unshift(Array.prototype.indexOf.call(parent.childNodes, current));
      current = parent;
    } else if (current.host) {
      path.unshift("shadow");
      current = current.host;
    } else return null;
  }
  return path;
}

// CDP literal programs cannot acquire helpers under tsx keepNames.
const receivesClick = `function(hit) {
  const dom = {
    parent(node) {
      return node.assignedSlot || node.parentElement || node.getRootNode().host;
    },
    disabled(node) {
      if (node.matches(':disabled')) return true;
      for (let current = node; current; current = this.parent(current)) {
        if (current.getAttribute('aria-disabled')?.toLowerCase() === 'true') return true;
      }
      return false;
    }
  };
  if (this.matches('iframe,frame,object,embed,audio[controls],video[controls]')) return false;
  if (!hit || dom.disabled(this) || dom.disabled(hit)) return false;
  if (hit === this) return true;
  const widgets = new Set([
    'button', 'checkbox', 'combobox', 'grid', 'gridcell', 'link', 'listbox',
    'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
    'meter', 'option', 'progressbar', 'radio', 'radiogroup', 'scrollbar', 'searchbox',
    'separator', 'slider', 'spinbutton', 'switch', 'tab', 'tablist',
    'columnheader', 'row', 'rowheader', 'toolbar',
    'textbox', 'tree', 'treegrid', 'treeitem'
  ]);
  for (let current = hit; current; current = dom.parent(current)) {
    if (current.matches('iframe,frame,object,embed,button,input,select,textarea,a[href],area[href],:any-link,audio[controls],video[controls],summary,[contenteditable]:not([contenteditable="false"])') ||
        (current.matches('label') && current.control) ||
        (current.localName === 'a' && current.hasAttribute('xlink:href')) ||
        (current.getAttribute('role') || '').toLowerCase().split(/\\s+/).some(role => widgets.has(role))) return current === this;
    if (current === this) return false;
  }
  return false;
}`;

// Four native corners preserve perspective in both coordinate directions.
function mapPoint(
  point: Point,
  width: number,
  height: number,
  quad: number[],
  inverse = false,
): Point | null {
  if (
    ![point.x, point.y, width, height].every(Number.isFinite) ||
    width <= 0 ||
    height <= 0
  )
    return null;
  const [x0, y0, x1, y1, x2, y2, x3, y3] = quad;
  const dx1 = x1 - x2,
    dx2 = x3 - x2,
    dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2,
    dy2 = y3 - y2,
    dy3 = y0 - y1 + y2 - y3;
  const determinant = dx1 * dy2 - dx2 * dy1;
  if (!determinant) return null;
  const g = (dx3 * dy2 - dx2 * dy3) / determinant;
  const h = (dx1 * dy3 - dx3 * dy1) / determinant;
  const a = x1 - x0 + g * x1,
    b = x3 - x0 + h * x3;
  const c = y1 - y0 + g * y1,
    d = y3 - y0 + h * y3;
  let x: number, y: number;
  if (inverse) {
    const ax = a - g * point.x,
      bx = b - h * point.x;
    const cy = c - g * point.y,
      dy = d - h * point.y;
    const divisor = ax * dy - bx * cy;
    x = (((point.x - x0) * dy - bx * (point.y - y0)) / divisor) * width;
    y = ((ax * (point.y - y0) - (point.x - x0) * cy) / divisor) * height;
  } else {
    const u = point.x / width,
      v = point.y / height;
    const divisor = g * u + h * v + 1;
    x = (a * u + b * v + x0) / divisor;
    y = (c * u + d * v + y0) / divisor;
  }
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

class CDPUnavailable extends Error {}

async function send<T>(
  session: CDPSessionLike,
  method: string,
  params?: object,
): Promise<T> {
  try {
    return (await session.send(method, params)) as T;
  } catch (error) {
    if (
      error instanceof Error &&
      /wasn't found|not supported|not implemented|unknown method/i.test(
        error.message,
      )
    )
      throw new CDPUnavailable();
    throw error;
  }
}

export class ElementNotFoundError extends Error {
  constructor(role: string, name: string | RegExp) {
    super(`${role} ${String(name)}`);
    this.name = "ElementNotFoundError";
  }
}

/**
 * Returns a visible, enabled candidate whose centre hit, by Chrome's own geometry
 * and hit test through every frame, including OOPIFs, lands on the candidate or a
 * non-interactive, non-embedded descendant.
 * Does not run or inspect page script, so script that cancels or stops events is
 * out of scope, as is anything inside a closed shadow root, which page script
 * cannot see, and roles or disabled state a custom element sets only through
 * ElementInternals, which are not attributes. Requires Chrome CDP access. Never clicks, scrolls, focuses, or
 * dispatches input. Searches in DOM/frame order within one deadline.
 */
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

  const sessions = new Set<CDPSessionLike>();
  let finished = false;
  async function attach(frame: FrameLike): Promise<CDPSessionLike> {
    if (!frame.page) throw new CDPUnavailable();
    let session: CDPSessionLike;
    try {
      const context = frame.page().context() as {
        newCDPSession?: (frame: FrameLike) => Promise<CDPSessionLike>;
      };
      if (!context.newCDPSession) throw new CDPUnavailable();
      session = await context.newCDPSession(frame);
    } catch {
      throw new CDPUnavailable();
    }
    sessions.add(session);
    if (finished) await session.detach();
    return session;
  }
  async function call(
    frame: NativeFrame,
    objectId: string,
    functionDeclaration: string,
    args: object[] = [],
    returnByValue = false,
  ): Promise<RemoteResult["result"]> {
    const result = await probe(() =>
      send<RemoteResult>(frame.session, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration,
        arguments: args,
        returnByValue,
        awaitPromise: true,
      }),
    );
    if (result.exceptionDetails)
      throw new Error("Frame discovery page probe failed");
    return result.result;
  }
  async function resolveNode(session: CDPSessionLike, backendNodeId: number) {
    const result = await probe(() =>
      send<{ object: { objectId: string } }>(session, "DOM.resolveNode", {
        backendNodeId,
      }),
    );
    return result.object.objectId;
  }
  async function node(
    frame: NativeFrame,
    element: ElementLike,
  ): Promise<NativeNode | null> {
    const path = await probe(() => element.evaluate(nodePath));
    if (
      !Array.isArray(path) ||
      !path.every(
        (step) => step === "shadow" || (Number.isInteger(step) && step >= 0),
      )
    )
      return null;
    const result = await call(
      frame,
      frame.documentId,
      `function(path) {
      let node = this;
      for (const step of path) {
        node = step === 'shadow' ? node.shadowRoot : node.childNodes[step];
        if (!node) return null;
      }
      return node;
    }`,
      [{ value: path }],
    );
    if (!result.objectId) return null;
    return { frame, objectId: result.objectId };
  }
  const frames = new Map<FrameLike, Promise<NativeFrame | null>>();
  function nativeFrame(frame: FrameLike): Promise<NativeFrame | null> {
    let pending = frames.get(frame);
    if (!pending) {
      pending = readFrame(frame);
      frames.set(frame, pending);
    }
    return pending;
  }
  async function readFrame(frame: FrameLike): Promise<NativeFrame | null> {
    const parent = frame.parentFrame();
    if (parent) {
      const parentNative = await nativeFrame(parent);
      if (!parentNative) return null;
      const owner = await probe(() => frame.frameElement());
      const ownerNode = await node(parentNative, owner);
      if (!ownerNode) return null;
      const { node: description } = await probe(() =>
        send<{
          node: {
            contentDocument?: { backendNodeId: number };
          };
        }>(parentNative.session, "DOM.describeNode", {
          objectId: ownerNode.objectId,
          depth: 1,
          pierce: true,
        }),
      );
      // Viewport APIs round fractional sizes; observe Chrome's actual content rect.
      const size = await call(
        parentNative,
        ownerNode.objectId,
        `function(timeout) {
        return new Promise(resolve => {
          const observer = new ResizeObserver(entries => {
            const box = entries[0].contentRect;
            clearTimeout(timer);
            observer.disconnect();
            resolve([box.width, box.height]);
          });
          const timer = setTimeout(() => { observer.disconnect(); resolve(null); }, timeout);
          observer.observe(this);
        });
      }`,
        [{ value: Math.max(0, deadline - performance.now()) }],
        true,
      );
      if (
        !Array.isArray(size.value) ||
        size.value.length !== 2 ||
        !size.value.every((value) => Number.isFinite(value) && value > 0)
      )
        return null;
      const [width, height] = size.value as number[];
      const ownerGeometry = { node: ownerNode, width, height };
      if (description.contentDocument) {
        const child: NativeFrame = {
          session: parentNative.session,
          documentId: await resolveNode(
            parentNative.session,
            description.contentDocument.backendNodeId,
          ),
          sessionDpr: parentNative.sessionDpr,
          scale: 1,
          owner: ownerGeometry,
        };
        child.scale = (await pixelRatio(child)) / child.sessionDpr;
        return child;
      }
      const remote = await rootFrame(frame);
      remote.owner = ownerGeometry;
      return remote;
    }
    return rootFrame(frame);
  }
  async function rootFrame(frame: FrameLike): Promise<NativeFrame> {
    const session = await probe(() => attach(frame));
    const { root: document } = await probe(() =>
      send<{ root: { backendNodeId: number } }>(session, "DOM.getDocument"),
    );
    const documentId = await resolveNode(session, document.backendNodeId);
    const root: NativeFrame = { session, documentId, sessionDpr: 1, scale: 1 };
    root.sessionDpr = await pixelRatio(root);
    return root;
  }
  async function pixelRatio(frame: NativeFrame): Promise<number> {
    const ratio = await call(
      frame,
      frame.documentId,
      "function() { return this.defaultView.devicePixelRatio; }",
    );
    if (
      typeof ratio.value !== "number" ||
      !Number.isFinite(ratio.value) ||
      ratio.value <= 0
    )
      throw new CDPUnavailable();
    return ratio.value;
  }
  async function quad(
    target: NativeNode,
    box: "border" | "content",
  ): Promise<number[] | null> {
    try {
      const { model } = await probe(() =>
        send<{ model: { border: number[]; content: number[] } }>(
          target.frame.session,
          "DOM.getBoxModel",
          { objectId: target.objectId },
        ),
      );
      // Chrome normalizes same-process child quads by that document's zoom.
      // Native pixel ratios convert them into the session root's CSS pixels.
      const points = model[box].map(
        (coordinate) => coordinate * target.frame.scale,
      );
      return points.length === 8 && points.every(Number.isFinite)
        ? points
        : null;
    } catch (error) {
      if (
        error instanceof Error &&
        /could not compute box model|could not find node/i.test(error.message)
      )
        return null;
      throw error;
    }
  }
  async function hit(
    target: NativeNode,
    point: Point,
    delivery: boolean,
  ): Promise<boolean> {
    let local = point;
    const owner = target.frame.owner;
    if (owner && target.frame.session === owner.node.frame.session) {
      const content = await quad(owner.node, "content");
      const mapped =
        content && mapPoint(point, owner.width, owner.height, content, true);
      if (!mapped) return false;
      local = mapped;
    }
    const found = await call(
      target.frame,
      target.frame.documentId,
      `function(x, y) {
        let hit = this.elementFromPoint(x, y);
        while (hit && hit.shadowRoot) {
          const inner = hit.shadowRoot.elementFromPoint(x, y);
          if (!inner || inner === hit) break;
          hit = inner;
        }
        return hit;
      }`,
      [{ value: local.x }, { value: local.y }],
    );
    if (!found.objectId) return false;
    const delivered = await call(
      target.frame,
      target.objectId,
      delivery ? receivesClick : "function(hit) { return this === hit; }",
      [{ objectId: found.objectId }],
    );
    return delivered.value === true;
  }
  try {
    do {
      frames.clear();
      for (const frame of page.frames()) {
        try {
          const matches = frame.getByRole(query.role, { name: query.name });
          const count = await probe(() => matches.count());
          for (let index = 0; index < count; index++) {
            const locator = matches.nth(index);
            if (!(await probe(() => locator.isVisible()))) continue;
            let visible = true;
            for (
              let ancestor = frame;
              visible && ancestor.parentFrame();
              ancestor = ancestor.parentFrame()!
            ) {
              const owner = await probe(() => ancestor.frameElement());
              visible = await probe(() => owner.isVisible());
            }
            if (!visible) continue;
            const geometry = await nativeFrame(frame);
            if (!geometry) continue;
            const candidate = await node(geometry, locator);
            if (!candidate) continue;
            let target: NativeNode = candidate;
            const points = await quad(target, "border");
            if (!points) continue;
            let point = {
              x: (points[0] + points[2] + points[4] + points[6]) / 4,
              y: (points[1] + points[3] + points[5] + points[7]) / 4,
            };
            if (!(await hit(target, point, true))) continue;
            let usable = true;
            while (target.frame.owner) {
              const owner: NonNullable<NativeFrame["owner"]> =
                target.frame.owner;
              if (target.frame.session !== owner.node.frame.session) {
                const content = await quad(owner.node, "content");
                const mapped =
                  content &&
                  mapPoint(point, owner.width, owner.height, content);
                if (!mapped) {
                  usable = false;
                  break;
                }
                point = mapped;
              }
              target = owner.node;
              if (!(await hit(target, point, false))) {
                usable = false;
                break;
              }
            }
            if (usable && performance.now() < deadline) return locator;
          }
        } catch (error) {
          if (error instanceof CDPUnavailable) continue;
          // A frame may disappear between enumeration and its native hit test.
          if (
            !(error instanceof Error) ||
            !/detach|closed|destroyed/i.test(error.message)
          )
            throw error;
        }
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(200, remaining)),
      );
    } while (performance.now() < deadline);
    throw timeout();
  } finally {
    finished = true;
    // Session teardown must not extend the discovery deadline.
    void Promise.allSettled([...sessions].map((session) => session.detach()));
  }
}
