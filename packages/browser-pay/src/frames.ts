/** The part of a Playwright Page the helper uses. */
export interface FramedPage {
  frames(): FrameLike[];
}

export interface FrameLike {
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
  const deadline = Date.now() + (query.timeoutMs ?? 10_000);
  do {
    for (const frame of page.frames()) {
      try {
        const matches = frame.getByRole(query.role, { name: query.name });
        const count = await matches.count();
        for (let index = 0; index < count; index++) {
          const locator = matches.nth(index);
          if (await locator.isVisible()) return locator;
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
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(200, remaining)),
    );
  } while (Date.now() <= deadline);
  throw new ElementNotFoundError(query.role, query.name);
}
