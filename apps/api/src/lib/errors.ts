import type { ZodType } from "zod";

export class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code?: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, code?: string) => new HttpError(400, msg, code);
export const unauthorized = (msg = "Please sign in.") => new HttpError(401, msg, "unauthorized");
export const forbidden = (msg = "You don't have permission to do that.", code = "forbidden") =>
  new HttpError(403, msg, code);
export const notFound = (msg = "Not found.") => new HttpError(404, msg, "not_found");
export const conflict = (msg: string, code?: string) => new HttpError(409, msg, code);
/** 402 Payment Required: the action is allowed, but not on the org's current plan. */
export const planLimit = (msg: string) => new HttpError(402, msg, "plan_limit");

/** Validate untrusted input with zod; failures become a 400 with the first readable issue. */
export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join(".");
    throw new HttpError(400, field ? `${field}: ${issue?.message}` : (issue?.message ?? "Invalid request"), "validation");
  }
  return result.data;
}
