/** Chyba určená pro uživatele/API – nese HTTP status a strojově čitelný kód. */
export class AppError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly code = "bad_request",
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what: string) => new AppError(`${what} nebylo nalezeno.`, 404, "not_found");
export const conflict = (message: string, code = "conflict") => new AppError(message, 409, code);
