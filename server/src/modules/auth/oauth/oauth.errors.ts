import {HttpException, HttpStatus} from "@nestjs/common";

export type OAuthErrorCode =
    | "invalid_request"
    | "invalid_client"
    | "invalid_grant"
    | "unauthorized_client"
    | "unsupported_grant_type"
    | "invalid_scope"
    | "invalid_target"
    | "access_denied"
    | "invalid_redirect_uri"
    | "invalid_client_metadata"
    | "temporarily_unavailable";

/** Error answered with the RFC 6749 §5.2 body (`error`, `error_description`). */
export class OAuthException extends HttpException {
    constructor(
        readonly error: OAuthErrorCode,
        readonly description: string,
        status: HttpStatus = HttpStatus.BAD_REQUEST,
    ) {
        super({error, error_description: description}, status);
    }
}
