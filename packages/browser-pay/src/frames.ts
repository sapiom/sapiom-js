/** The part of a Playwright Page the helper uses. */
export interface FramedPage {
  frames(): FrameLike[];
}

export interface FrameLike {
  parentFrame(): FrameLike | null;
  frameElement(): Promise<{ isVisible(): Promise<boolean> }>;
  getByRole(
    role: string,
    options: { name: string | RegExp; exact?: boolean },
  ): LocatorLike;
}

export interface LocatorLike {
  first(): LocatorLike;
  nth(index: number): LocatorLike;
  isVisible(): Promise<boolean>;
  count(): Promise<number>;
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
          let visible = true;
          let ancestor = frame;
          while (visible && ancestor.parentFrame()) {
            const owner = await probe(() => ancestor.frameElement());
            visible = await probe(() => owner.isVisible());
            ancestor = ancestor.parentFrame()!;
          }
          if (visible && performance.now() < deadline) return locator;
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
