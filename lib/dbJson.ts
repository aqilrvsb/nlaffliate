/**
 * JSON text for a Postgres json / jsonb parameter. TikTok captions and names cut to a length can end in half an
 * emoji (a lone surrogate); JSON.stringify writes that as "\ud83d" and Postgres then refuses the WHOLE batch
 * ("invalid input syntax for type json"). A NUL character is refused too. Both are dropped; everything else is kept.
 */
const BAD = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|\u0000/g;

export const dbJson = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (typeof x === "string" ? x.replace(BAD, "") : x));
