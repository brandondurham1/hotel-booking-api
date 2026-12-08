/** An error with an HTTP status; the error handler sends its message to the client. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
