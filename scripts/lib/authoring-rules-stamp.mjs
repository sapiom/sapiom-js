/**
 * Pure rewriting for `scripts/authoring-rules-stamp.mjs`: move every stamp the
 * repo ships to a new release/digest pair (SAP-3181, SAP-3647). Kept free of I/O so the
 * regexes can be unit-tested; the CLI wrapper walks the files.
 */

/** `<!-- sapiom-authoring-rules release=X digest=Y -->` in Markdown. */
export const MARKDOWN_STAMP =
  /<!--\s*sapiom-authoring-rules\s+release=\S+\s+digest=[0-9a-f]{12}\s*-->/g;

/** `AUTHORING_RULES_RELEASE = "…"` / `AUTHORING_RULES_DIGEST = "…"` in agent-core. */
export const CONSTANT_STAMP =
  /(export const AUTHORING_RULES_(RELEASE|DIGEST) =\s*)"[^"]*"/g;

/** The prose form the skill carries beside its stamp: "written against release X". */
export const PROSE_STAMP =
  /(written against release\s+)(?:\d+\.\d+|\d{4}-\d{2}-\d{2}(?:\.\d+)?)\b/g;

export function renderMarkdownStamp({ release, digest }) {
  return `<!-- sapiom-authoring-rules release=${release} digest=${digest} -->`;
}

/**
 * Rewrite one file's contents for the new stamp. Returns the new text, or the
 * input unchanged when the file carries nothing to move.
 */
export function restamp(source, { release, digest }) {
  return source
    .replace(MARKDOWN_STAMP, renderMarkdownStamp({ release, digest }))
    .replace(PROSE_STAMP, `$1${release}`)
    .replace(
      CONSTANT_STAMP,
      (_m, head, which) => `${head}"${which === "RELEASE" ? release : digest}"`,
    );
}

export function isDigest(value) {
  return /^[0-9a-f]{12}$/.test(value);
}
