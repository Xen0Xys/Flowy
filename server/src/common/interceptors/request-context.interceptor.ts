import {CallHandler, ExecutionContext, Injectable, NestInterceptor} from "@nestjs/common";
import {Observable} from "rxjs";
import {AuditSource} from "../../../prisma/generated/enums";
import {actorLabel, RequestContext, RequestContextStore} from "../context/request-context";
import type {AuthenticatedRequest} from "../guards/jwt-auth.guard";

type ContextInit = Partial<RequestContextStore> & Pick<RequestContextStore, "source">;

/**
 * Opens the request context read by the audit trail. `next.handle()` is called inside it so the
 * handler, which Nest binds to the async scope of that call, inherits it.
 */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
    intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
        const init = this.fromHttp(context);
        if (!init) return next.handle();
        return RequestContext.run(init, () => next.handle());
    }

    private fromHttp(context: ExecutionContext): ContextInit | null {
        if (context.getType() !== "http") return null;
        const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
        const userAgent = request.headers?.["user-agent"];
        return {
            source: AuditSource.WEB,
            actorUserId: request.user?.id,
            actorLabel: request.user ? actorLabel(request.user) : undefined,
            ip: request.ip,
            userAgent: typeof userAgent === "string" ? userAgent.slice(0, 512) : undefined,
        };
    }
}
